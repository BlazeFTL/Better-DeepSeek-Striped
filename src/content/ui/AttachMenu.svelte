<script>
  import { onMount } from "svelte";
  import { pickFolderAndConcatenate } from "../files/folder-reader.js";
  import { fetchGitHubRepo, parseGitHubUrl } from "../files/github-reader.js";
  import {
    DEFAULT_GITHUB_COMMIT_COUNT,
    fetchGitHubCommits,
    normalizeGitHubCommitCount,
  } from "../files/github-commits.js";
  import { fetchAndConvertWebPage } from "../files/web-reader.js";
  import { openNativeFilePicker } from "../files/native-file-input.js";
  import {
    buildFolderFileFromNative,
    isNativeFilePickerAvailable,
    nativePickFiles,
    PICK_ERRORS,
    pickedEntryToFile,
  } from "../../platform/android-file-picker.js";
  import appState from "../state.js";
  import { t } from "../../lib/i18n.svelte.js";
  import { getFlag, detectModelType } from "../../lib/remote-config.svelte.js";
  import { needsCarousel } from "../../lib/composer-layout.js";
  import { findActiveFileInput } from "../attach-mount.js";

  // The native input[type="file"] reference passed from scanner
  let { nativeInput } = $props();

  // Live-resolved native input. DeepSeek can replace its composer's file
  // input node after the first successful upload (device layout re-renders);
  // the original prop reference then points at a detached node. Every use
  // site re-resolves through this instead of reading `nativeInput` directly.
  let inputEl = $state(nativeInput);

  function resolveNativeInput() {
    if (inputEl?.isConnected) return inputEl;
    const fresh = findActiveFileInput();
    if (fresh) inputEl = fresh;
    return fresh;
  }

  let isOpen = $state(false);
  let menuRef;
  let dropdownStyle = $state("");

  // GitHub dialog state
  let showGithubDialog = $state(false);
  let githubUrl = $state("");
  let githubStatus = $state("");
  let githubLoading = $state(false);
  let githubError = $state("");
  let includeCommits = $state(false);
  let commitCountInput = $state("");

  // Web Import dialog state
  let showWebDialog = $state(false);
  let webUrl = $state("");
  let webStatus = $state("");
  let webLoading = $state(false);
  let webError = $state("");

  let dialogRef;
  let dropdownRef;

  const BDS_TARGET = process.env.BDS_TARGET || "chrome";
  const isAndroidTarget = BDS_TARGET === "android";

  // Folder upload uses window.showDirectoryPicker, unavailable in Android
  // WebView. The native bridge re-enables it when pickFiles exists.
  const supportsFolderUpload = !isAndroidTarget || isNativeFilePickerAvailable();

  let currentModelType = $state("instant");

  const shouldShowAttach = true;
  const shouldShowPlus = true;
  const shouldShowUploadFile = true;
  const shouldShowUploadFolder = true;
  const shouldShowGithub = true;
  const shouldShowWeb = true;

  // #210: DeepSeek styles its own composer buttons with `!important` rules whose
  // selectors outrank a scoped component class (e.g. `.row button:not(:last-child)`
  // is 0,2,1 against our 0,2,0), so no stylesheet declaration of ours can win —
  // the buttons collapsed to ~12px and the fixed-size icons overlapped. Inline
  // `!important` sits above every stylesheet, so the layout is pinned here and
  // the CSS block stays as the pre-mount fallback.
  const PINNED_BUTTONS = [
    [".bds-plus-btn", "32px"],
  ];
  // The carousel: at a 299px viewport the bar is 174px and already needs ~126px
  // for the native chips plus ~40px for send, so our 134px group cannot sit next
  // to them — the chips were squeezed to 0 and painted over our buttons. Instead
  // of stacking a second row (rejected) or squeezing anything, the whole bottom
  // line becomes one horizontally scrollable strip: chips, our buttons, and the
  // send button pinned to the right edge.
  const CAROUSEL_HOST = [
    ["overflow-x", "auto"],
    ["overflow-y", "hidden"],
    ["flex-wrap", "nowrap"],
    ["scrollbar-width", "none"],
    ["overscroll-behavior-x", "contain"],
    ["-webkit-overflow-scrolling", "touch"],
  ];
  const CAROUSEL_SEND = ["position", "sticky", "right", "0", "z-index", "2"];

  let carouselActive = false;

  function composerNodes() {
    const el = menuRef;
    // The mount point is `display: contents`, so the wrapper's grandparent is
    // the native actions row and its parent is the bar holding chips + actions.
    const bar = el?.parentElement?.parentElement;
    const host = bar?.parentElement;
    return { el, bar, host, chips: bar?.previousElementSibling, send: bar?.lastElementChild };
  }

  function findSurfaceColor(host) {
    for (let node = host; node && node !== document.body; node = node.parentElement) {
      const bg = getComputedStyle(node).backgroundColor;
      if (bg && bg !== "transparent" && bg !== "rgba(0, 0, 0, 0)") return bg;
    }
    return "";
  }

  function measureComposer() {
    const { el, bar, host, chips, send } = composerNodes();
    if (!el || !bar || !host || !host.clientWidth) return;
    const sendW = send?.getBoundingClientRect().width || 0;
    // The chips row is `flex: 1 1 auto` and collapses to 0 under pressure, so
    // its box says nothing about what it needs — measure its children instead.
    let chipsW = 0;
    if (chips && chips.children.length) {
      const first = chips.firstElementChild.getBoundingClientRect();
      const last = chips.lastElementChild.getBoundingClientRect();
      chipsW = Math.max(0, last.right - first.left);
    }
    const next = needsCarousel({
      groupWidth: el.scrollWidth,
      sendWidth: sendW,
      chipsWidth: chipsW,
      hostWidth: host.clientWidth,
    });
    if (next !== carouselActive) setCarousel(next);
  }

  function setCarousel(on) {
    const { el, host, chips, send } = composerNodes();
    if (!el || !host) return;
    carouselActive = on;
    if (on) {
      for (const [prop, value] of CAROUSEL_HOST) {
        host.style.setProperty(prop, value, "important");
      }
      // Stop the native chips from absorbing the shrink; they keep their size
      // and simply scroll out of view instead of collapsing onto our buttons.
      chips?.style.setProperty("flex", "0 0 auto", "important");
      if (send) {
        send.style.setProperty("position", "sticky", "important");
        send.style.setProperty("right", "0", "important");
        send.style.setProperty("z-index", "2", "important");
        const surface = findSurfaceColor(host);
        if (surface) send.style.setProperty("background", surface, "important");
      }
    } else {
      for (const [prop] of CAROUSEL_HOST) host.style.removeProperty(prop);
      chips?.style.removeProperty("flex");
      for (const prop of CAROUSEL_SEND) send?.style.removeProperty(prop);
      send?.style.removeProperty("background");
    }
    pinComposerLayout();
  }

  function pinComposerLayout() {
    const el = menuRef;
    if (!el) return;
    el.style.setProperty("display", "inline-flex", "important");
    // In carousel mode the strip must keep its natural width and let the host
    // scroll; otherwise it shrinks inside the bar and scrolls internally.
    el.style.setProperty("flex", carouselActive ? "0 0 auto" : "0 1 auto", "important");
    el.style.setProperty("min-width", "0", "important");
    el.style.setProperty("max-width", "100%", "important");
    el.style.setProperty("overflow-x", carouselActive ? "visible" : "auto", "important");
    el.style.setProperty("overflow-y", carouselActive ? "visible" : "hidden", "important");
    for (const [selector, size] of PINNED_BUTTONS) {
      const btn = el.querySelector(selector);
      if (!btn) continue;
      btn.style.setProperty("flex", "0 0 auto", "important");
      btn.style.setProperty("width", size, "important");
      btn.style.setProperty("height", size, "important");
      btn.style.setProperty("box-sizing", "border-box", "important");
      btn.style.setProperty("display", "flex", "important");
      btn.style.setProperty("align-items", "center", "important");
      btn.style.setProperty("justify-content", "center", "important");
    }
  }

  function applyComposerLayout() {
    pinComposerLayout();
    measureComposer();
  }

  $effect(() => {
    // ResizeObserver covers the row narrowing; it misses a button being hidden
    // when the wrapper keeps the same box, so re-measure on the visible set too.
    applyComposerLayout();
  });
  let modelObserver = $state(null);

  function recheckModelType() {
    const next = detectModelType();
    if (next && next !== currentModelType) {
      currentModelType = next;
    }
  }

  function startModelWatcher() {
    // Observe document.body rather than the switcher node itself: DeepSeek
    // can replace the whole switcher element (composer re-render, picker
    // roundtrip), which would silently detach an observer scoped to it and
    // freeze detection. A body-wide observer survives node replacement.
    let rafId = 0;
    const scheduleRecheck = () => {
      if (rafId) return;
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        recheckModelType();
      });
    };
    const obs = new MutationObserver(scheduleRecheck);
    obs.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["aria-checked"],
    });
    modelObserver = obs;
  }

  function hasGithubToken() {
    return Boolean(String(appState.settings.githubToken || "").trim());
  }

  function toggleMenu(e) {
    e.stopPropagation();
    if (!isOpen) {
      updatePosition();
      isOpen = true;
    } else {
      isOpen = false;
    }
  }

  function updatePosition() {
    if (!menuRef) return;
    const rect = menuRef.getBoundingClientRect();
    const viewportWidth = window.innerWidth || document.documentElement.clientWidth || 0;
    const viewportHeight = window.innerHeight || document.documentElement.clientHeight || 0;
    const menuWidth = 176;
    const menuHeight = estimateDropdownHeight();
    const left = clamp(rect.right - menuWidth, 8, viewportWidth - menuWidth - 8);
    const top = clamp(rect.top - menuHeight - 8, 8, viewportHeight - menuHeight - 8);
    dropdownStyle = `top: ${top}px; left: ${left}px; min-width: ${menuWidth}px;`;
  }

  function portal(node) {
    document.body.appendChild(node);
    return {
      destroy() {
        if (node.parentNode) {
          node.parentNode.removeChild(node);
        }
      },
    };
  }

  function estimateDropdownHeight() {
    let itemCount = 0;
    if (shouldShowUploadFile) itemCount += 1;
    if (shouldShowUploadFolder && supportsFolderUpload) itemCount += 1;
    if (shouldShowGithub) itemCount += 1;
    if (shouldShowWeb) itemCount += 1;
    const dividerHeight = shouldShowGithub || shouldShowWeb ? 9 : 0;
    return 12 + itemCount * 36 + dividerHeight;
  }

  function clamp(value, min, max) {
    if (max < min) return min;
    return Math.min(Math.max(value, min), max);
  }

  function closeMenu() {
    isOpen = false;
  }
  onMount(() => {
    document.addEventListener("click", handleClickOutside);
    document.addEventListener("keydown", handleEscape);

    currentModelType = detectModelType() || "instant";
    startModelWatcher();

    // The composer row is DeepSeek's, so the only way to notice it running out
    // of width is to watch the boxes we do not own.
    const scrollObserver =
      typeof ResizeObserver === "function" ? new ResizeObserver(applyComposerLayout) : null;
    if (menuRef) scrollObserver?.observe(menuRef);
    const host = composerNodes().host;
    if (host) scrollObserver?.observe(host);

    return () => {
      document.removeEventListener("click", handleClickOutside);
      document.removeEventListener("keydown", handleEscape);
      if (modelObserver) modelObserver.disconnect();
      scrollObserver?.disconnect();
      // The carousel lives on host elements, so hand them back untouched.
      if (carouselActive) setCarousel(false);
    };
  });

  function handleClickOutside(e) {
    // The dropdown is portaled to <body>, so it is NOT a descendant of menuRef.
    const inMenu =
      (menuRef && menuRef.contains(e.target)) ||
      (dropdownRef && dropdownRef.contains(e.target));
    const inDialog = dialogRef && dialogRef.contains(e.target);
    if (!inMenu && !inDialog) closeMenu();
  }

  function handleEscape(e) {
    if (e.key === "Escape") {
      if (showGithubDialog && !githubLoading) showGithubDialog = false;
      if (showWebDialog && !webLoading) showWebDialog = false;
      closeMenu();
    }
  }

  function pickErrorMessage(err, fallbackKey) {
    const message = err?.message || "";
    if (message === PICK_ERRORS.TIMEOUT || message === PICK_ERRORS.STALLED) {
      return t("attachMenu.pickTimeout");
    }
    return message || t(fallbackKey);
  }

  function showNativePickSkips(skipped, attachedCount, emptyKey) {
    if (!appState.ui) return;
    if (skipped.some((item) => item.reason === "image-requires-vision")) {
      appState.ui.showToast(t("attachMenu.imagesRequireVision"));
      return;
    }
    if (attachedCount > 0 && skipped.length > 0) {
      appState.ui.showToast(t("attachMenu.someFilesSkipped", {
        skipped: skipped.length,
        total: skipped.length + attachedCount,
      }));
      return;
    }
    if (attachedCount === 0) {
      appState.ui.showToast(t(emptyKey));
    }
  }

  async function handleUploadFile() {
    closeMenu();
    if (isAndroidTarget && isNativeFilePickerAvailable()) {
      try {
        const imagesAllowed = getFlag("features.fileUpload.imagesEnabled") ?? true;
        const wantImages = imagesAllowed && currentModelType !== "textOnly";
        const result = await nativePickFiles(wantImages ? "files+images" : "files");
        if (result.cancelled) return;
        const files = result.files || [];
        const skipped = result.skipped || [];
        if (files.length > 0) {
          for (const file of files) {
            injectFile(pickedEntryToFile(file));
          }
        }
        showNativePickSkips(skipped, files.length, "attachMenu.noFilesPicked");
      } catch (err) {
        if (appState.ui) {
          appState.ui.showToast(pickErrorMessage(err, "attachMenu.filePickFailed"));
        }
      }
      return;
    }

    const target = resolveNativeInput();
    if (target) {
      // Native picker behavior is selected via a file-flow strategy. Android's
      // "Upload File" path prefers the single-file strategy so WebView asks the
      // platform chooser for one file even though DeepSeek's DOM input is `multiple`.
      openNativeFilePicker(target, { preferSingle: isAndroidTarget });
    } else {
      checkExpertModeWarning();
    }
  }

  async function handleUploadFolder() {
    closeMenu();

    if (isAndroidTarget) {
      if (isNativeFilePickerAvailable()) {
        try {
          const wantImages = currentModelType === "vision";
          const result = await nativePickFiles(wantImages ? "folder+images" : "folder");
          if (result.cancelled) return;
          const files = result.files || [];
          const skipped = result.skipped || [];
          const images = files.filter((file) => file.encoding === "base64");
          if (files.length > 0) {
            const fakeFile = buildFolderFileFromNative(
              files,
              result.folderName,
            );
            if (fakeFile) injectFile(fakeFile);
            for (const image of images) {
              injectFile(pickedEntryToFile(image));
            }
          }
          showNativePickSkips(skipped, files.length, "attachMenu.folderNoTextFiles");
        } catch (err) {
          if (appState.ui) {
            appState.ui.showToast(pickErrorMessage(err, "attachMenu.folderPickFailed"));
          }
        }
      } else if (appState.ui) {
        appState.ui.showToast(t('attachMenu.folderRequiresNewer'));
      }
      return;
    }

    try {
      const result = await pickFolderAndConcatenate({
        includeImages: currentModelType === "vision",
      });
      if (result?.workspaceFile) {
        injectFile(result.workspaceFile);
      }
      for (const imageFile of result?.imageFiles || []) {
        injectFile(imageFile);
      }
      if (result?.skippedImages > 0 && appState.ui) {
        appState.ui.showToast(t("attachMenu.someFilesSkipped", {
          skipped: result.skippedImages,
          total: result.skippedImages + (result.imageFiles?.length || 0),
        }));
      }
    } catch (err) {
      if (err?.name === "AbortError") {
        return;
      }

      console.error("[AttachMenu] Folder upload failed:", err);
      if (appState.ui) {
        appState.ui.showToast(t('attachMenu.folderUploadFailed', { msg: err?.message || '' }));
      }
    }
  }

  function handleGithubImport() {
    closeMenu();
    githubUrl = "";
    githubStatus = "";
    githubError = "";
    githubLoading = false;
    includeCommits = false;
    commitCountInput = "";
    showGithubDialog = true;
  }

  function handleCommitCountInput(event) {
    commitCountInput = event.currentTarget.value;
  }

  async function submitGithubUrl() {
    if (!githubUrl.trim() || githubLoading) return;

    const parsed = parseGitHubUrl(githubUrl);
    if (!parsed) {
      githubError = t('attachMenu.invalidGithubUrl');
      return;
    }

    githubError = "";
    githubLoading = true;

    try {
      const token = String(appState.settings.githubToken || "").trim();
      const sourceFile = await fetchGitHubRepo(
        githubUrl,
        (status) => {
          githubStatus = status;
        },
        { token },
      );

      if (sourceFile) {
        injectFile(sourceFile);
      }

      if (includeCommits && sourceFile) {
        try {
          const resolvedBranch =
            sourceFile.bdsGitHub?.branch || parsed.branch || "main";
          const requestedCommitCount = normalizeGitHubCommitCount(
            commitCountInput,
            DEFAULT_GITHUB_COMMIT_COUNT,
          );
          const commitFile = await fetchGitHubCommits(
            githubUrl,
            requestedCommitCount,
            (status) => {
              githubStatus = status;
            },
            {
              token,
              branch: resolvedBranch,
            },
          );

          if (commitFile) {
            injectFile(commitFile);
          }
        } catch (error) {
          if (appState.ui) {
            appState.ui.showToast(
              t('attachMenu.commitsFailed', { msg: error?.message || '' }),
            );
          }
        }
      }

      if (sourceFile) {
        showGithubDialog = false;
      }
    } catch (err) {
      githubError = t('attachMenu.repoFailed', { msg: err.message || '' });
    } finally {
      githubLoading = false;
    }
  }

  function handleWebImport() {
    closeMenu();
    webUrl = "";
    webStatus = "";
    webError = "";
    webLoading = false;
    showWebDialog = true;
  }

  async function submitWebUrl() {
    if (!webUrl.trim() || webLoading) return;

    try {
      new URL(webUrl); // Basic validation
    } catch {
      webError = t('attachMenu.invalidWebUrl');
      return;
    }

    webError = "";
    webLoading = true;

    try {
      const file = await fetchAndConvertWebPage(webUrl, (status) => {
        webStatus = status;
      });

      if (file) {
        showWebDialog = false;
        injectFile(file);
      }
    } catch (err) {
      webError = t('attachMenu.webFetchFailed', { msg: err.message || '' });
    } finally {
      webLoading = false;
    }
  }

  function checkExpertModeWarning() {
    if (currentModelType === "expert" || currentModelType === "deepthink") {
      if (appState.ui) {
        appState.ui.showToast(t('attachMenu.expertModeWarning'));
      }
    }
  }

  async function injectFile(file) {
    checkExpertModeWarning();
    const target = resolveNativeInput();
    if (!target) {
      if (appState.ui) appState.ui.showToast(t('attachMenu.filePickFailed'));
      return;
    }
    const dt = new DataTransfer();
    if (target.files) {
      for (let i = 0; i < target.files.length; i++) {
        dt.items.add(target.files[i]);
      }
    }
    dt.items.add(file);
    target.files = dt.files;
    target.dispatchEvent(new Event("change", { bubbles: true }));
  }
  function handleDialogKeydown(e, type) {
    if (e.key === "Enter") {
      if (type === "github" && !githubLoading) submitGithubUrl();
      if (type === "web" && !webLoading) submitWebUrl();
    }
  }
</script>

{#if shouldShowAttach}
<div class="bds-attach-wrapper" bind:this={menuRef}>
  {#if shouldShowPlus}
  <button type="button" class="bds-plus-btn" onclick={toggleMenu} title={t('attachMenu.buttonTitle')}>
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      <line x1="12" y1="5" x2="12" y2="19"></line>
      <line x1="5" y1="12" x2="19" y2="12"></line>
    </svg>
  </button>
  {/if}




  {#if isOpen}
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <div
      class="bds-attach-dropdown"
      style={dropdownStyle}
      use:portal
      bind:this={dropdownRef}
      onclick={(event) => event.stopPropagation()}
    >
      {#if shouldShowUploadFile}
      <button type="button" class="bds-attach-item" onclick={handleUploadFile}>
        <svg
          xmlns="http://www.w3.org/2000/svg"
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
          class="bds-item-icon"
          ><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"
          ></path><polyline points="14 2 14 8 20 8"></polyline><line
            x1="12"
            y1="18"
            x2="12"
            y2="12"
          ></line><line x1="9" y1="15" x2="15" y2="15"></line></svg
        >
        {t('attachMenu.uploadFile')}
      </button>
      {/if}
      {#if shouldShowUploadFolder && supportsFolderUpload}
        <button type="button" class="bds-attach-item" onclick={handleUploadFolder}>
          <svg
            xmlns="http://www.w3.org/2000/svg"
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            class="bds-item-icon"
            ><path
              d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"
            ></path><line x1="12" y1="11" x2="12" y2="17"></line><line
              x1="9"
              y1="14"
              x2="15"
              y2="14"
            ></line></svg
          >
          {t('attachMenu.uploadFolder')}
        </button>
      {/if}
      {#if shouldShowGithub || shouldShowWeb}
        <div class="bds-attach-divider"></div>
      {/if}      {#if shouldShowGithub}
      <button type="button" class="bds-attach-item" onclick={handleGithubImport}>
        <svg
          xmlns="http://www.w3.org/2000/svg"
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="currentColor"
          class="bds-item-icon"
          ><path
            d="M12 0c-6.626 0-12 5.373-12 12 0 5.302 3.438 9.8 8.207 11.387.599.111.793-.261.793-.577v-2.234c-3.338.726-4.033-1.416-4.033-1.416-.546-1.387-1.333-1.756-1.333-1.756-1.089-.745.083-.729.083-.729 1.205.084 1.839 1.237 1.839 1.237 1.07 1.834 2.807 1.304 3.492.997.107-.775.418-1.305.762-1.604-2.665-.305-5.467-1.334-5.467-5.931 0-1.311.469-2.381 1.236-3.221-.124-.303-.535-1.524.117-3.176 0 0 1.008-.322 3.301 1.23.957-.266 1.983-.399 3.003-.404 1.02.005 2.047.138 3.006.404 2.291-1.552 3.297-1.23 3.297-1.23.653 1.653.242 2.874.118 3.176.77.84 1.235 1.911 1.235 3.221 0 4.609-2.807 5.624-5.479 5.921.43.372.823 1.102.823 2.222v3.293c0 .319.192.694.801.576 4.765-1.589 8.199-6.086 8.199-11.386 0-6.627-5.373-12-12-12z"
          ></path></svg
        >
        <span class="bds-attach-item-label">
          <span>{t('attachMenu.githubRepo')}</span>
          {#if hasGithubToken()}
            <span
              class="bds-github-auth-icon"
              aria-label={t('attachMenu.githubAuthLabel')}
              title={t('attachMenu.githubAuthLabel')}
            >
              <svg
                xmlns="http://www.w3.org/2000/svg"
                width="11"
                height="11"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2.15"
                stroke-linecap="round"
                stroke-linejoin="round"
              >
                <rect x="5" y="11" width="14" height="10" rx="2"></rect>
                <path d="M8 11V8a4 4 0 0 1 8 0v3"></path>
              </svg>
            </span>
          {/if}
        </span>
      </button>
      {/if}
      {#if shouldShowWeb}
      <button type="button" class="bds-attach-item" onclick={handleWebImport}>
        <svg
          xmlns="http://www.w3.org/2000/svg"
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
          class="bds-item-icon"
          ><circle cx="12" cy="12" r="10"></circle><line
            x1="2"
            y1="12"
            x2="22"
            y2="12"
          ></line><path
            d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"
          ></path></svg
        >
        {t('attachMenu.fetchWebPage')}
      </button>
      {/if}

    </div>
  {/if}
</div>
{/if}


{#if showGithubDialog}
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <div
    class="bds-github-overlay"
    use:portal
    onclick={(event) => {
      if (event.target !== event.currentTarget) return;
      if (!githubLoading) showGithubDialog = false;
    }}
  >
    <div
      class="bds-github-dialog"
      bind:this={dialogRef}
      onclick={(event) => event.stopPropagation()}
      onkeydown={(event) => event.stopPropagation()}
    >
      <div class="bds-github-header">
        <svg
          xmlns="http://www.w3.org/2000/svg"
          width="20"
          height="20"
          viewBox="0 0 24 24"
          fill="currentColor"
          class="bds-github-logo"
          ><path
            d="M12 0c-6.626 0-12 5.373-12 12 0 5.302 3.438 9.8 8.207 11.387.599.111.793-.261.793-.577v-2.234c-3.338.726-4.033-1.416-4.033-1.416-.546-1.387-1.333-1.756-1.333-1.756-1.089-.745.083-.729.083-.729 1.205.084 1.839 1.237 1.839 1.237 1.07 1.834 2.807 1.304 3.492.997.107-.775.418-1.305.762-1.604-2.665-.305-5.467-1.334-5.467-5.931 0-1.311.469-2.381 1.236-3.221-.124-.303-.535-1.524.117-3.176 0 0 1.008-.322 3.301 1.23.957-.266 1.983-.399 3.003-.404 1.02.005 2.047.138 3.006.404 2.291-1.552 3.297-1.23 3.297-1.23.653 1.653.242 2.874.118 3.176.77.84 1.235 1.911 1.235 3.221 0 4.609-2.807 5.624-5.479 5.921.43.372.823 1.102.823 2.222v3.293c0 .319.192.694.801.576 4.765-1.589 8.199-6.086 8.199-11.386 0-6.627-5.373-12-12-12z"
          ></path></svg
        >
        <span>{t('attachMenu.githubImportTitle')}</span>
        {#if hasGithubToken()}
          <span class="bds-github-auth-pill">
            <svg
              xmlns="http://www.w3.org/2000/svg"
              width="11"
              height="11"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2.15"
              stroke-linecap="round"
              stroke-linejoin="round"
            >
              <rect x="5" y="11" width="14" height="10" rx="2"></rect>
              <path d="M8 11V8a4 4 0 0 1 8 0v3"></path>
            </svg>
            {t('attachMenu.authenticated')}
          </span>
        {/if}
        {#if !githubLoading}
          <button
            type="button"
            class="bds-github-close"
            onclick={() => (showGithubDialog = false)}>&times;</button
          >
        {/if}
      </div>

      <div class="bds-github-body">
        <input
          class="bds-github-input"
          type="text"
          placeholder={t('attachMenu.githubPlaceholder')}
          bind:value={githubUrl}
          onkeydown={(e) => handleDialogKeydown(e, "github")}
          disabled={githubLoading}
          autofocus
        />

        <label class="bds-github-checkbox">
          <input
            type="checkbox"
            bind:checked={includeCommits}
            disabled={githubLoading}
          />
          <span>{t('attachMenu.includeCommits')}</span>
        </label>

        {#if includeCommits}
          <label class="bds-github-number">
            <span>{t('attachMenu.commitsLabel')}</span>
            <input
              class="bds-github-number-input"
              type="number"
              step="1"
              inputmode="numeric"
              value={commitCountInput}
              placeholder={String(DEFAULT_GITHUB_COMMIT_COUNT)}
              oninput={handleCommitCountInput}
              onkeydown={(e) => handleDialogKeydown(e, "github")}
              disabled={githubLoading}
            />
          </label>
        {/if}

        {#if githubError}
          <div class="bds-github-error">{githubError}</div>
        {/if}

        {#if githubStatus && githubLoading}
          <div class="bds-github-status">
            <div class="bds-spinner"></div>
            <span>{githubStatus}</span>
          </div>
        {/if}
      </div>

      <div class="bds-github-footer">
        <button
          type="button"
          class="bds-github-btn bds-github-btn-cancel"
          onclick={() => {
            if (!githubLoading) showGithubDialog = false;
          }}
          disabled={githubLoading}
        >
          {t('attachMenu.close')}
        </button>
        <button
          type="button"
          class="bds-github-btn bds-github-btn-import"
          onclick={submitGithubUrl}
          disabled={githubLoading || !githubUrl.trim()}
        >
          {githubLoading ? t('attachMenu.fetching') : t('attachMenu.fetch')}
        </button>
      </div>
    </div>
  </div>
{/if}

{#if showWebDialog}
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <div
    class="bds-github-overlay"
    use:portal
    onclick={(event) => {
      if (event.target !== event.currentTarget) return;
      if (!webLoading) showWebDialog = false;
    }}
  >
    <div
      class="bds-github-dialog"
      bind:this={dialogRef}
      onclick={(event) => event.stopPropagation()}
      onkeydown={(event) => event.stopPropagation()}
    >
      <div class="bds-github-header">
        <svg
          xmlns="http://www.w3.org/2000/svg"
          width="20"
          height="20"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
          ><circle cx="12" cy="12" r="10"></circle><line
            x1="2"
            y1="12"
            x2="22"
            y2="12"
          ></line><path
            d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"
          ></path></svg
        >
        <span>{t('attachMenu.webImportTitle')}</span>
        {#if !webLoading}
          <button
            type="button"
            class="bds-github-close"
            onclick={() => (showWebDialog = false)}>&times;</button
          >
        {/if}
      </div>

      <div class="bds-github-body">
        <input
          class="bds-github-input"
          type="text"
          placeholder={t('attachMenu.webPlaceholder')}
          bind:value={webUrl}
          onkeydown={(e) => handleDialogKeydown(e, "web")}
          disabled={webLoading}
          autofocus
        />

        {#if webError}
          <div class="bds-github-error">{webError}</div>
        {/if}

        {#if webStatus && webLoading}
          <div class="bds-github-status">
            <div class="bds-spinner"></div>
            <span>{webStatus}</span>
          </div>
        {/if}
      </div>

      <div class="bds-github-footer">
        <button
          type="button"
          class="bds-github-btn bds-github-btn-cancel"
          onclick={() => {
            if (!webLoading) showWebDialog = false;
          }}
          disabled={webLoading}
        >
          {t('attachMenu.close')}
        </button>
        <button
          type="button"
          class="bds-github-btn bds-github-btn-import"
          onclick={submitWebUrl}
          disabled={webLoading || !webUrl.trim()}
        >
          {webLoading ? t('attachMenu.fetching') : t('attachMenu.fetch')}
        </button>
      </div>
    </div>
  </div>
{/if}

<style>
  /* The composer row is DeepSeek's, not ours (#210). Two host behaviours had to
     be beaten here:

     1. Its button rules are `!important` and more specific than a scoped class
        (`.row button:not(:last-child)` is 0,2,1 against our 0,2,0), so a plain
        declaration loses and the buttons collapse to ~12px, icons overlapping.
        Hence `!important` — and the same values are pinned inline by
        `pinComposerLayout()` because inline `!important` is the only level the
        host cannot outrank.
     2. When the bar runs out of width the group must never compress. It keeps
        its 32px buttons and either scrolls on its own (wide bars) or lets the
        whole bottom line become a carousel (see `needsCarousel`). */
  .bds-attach-wrapper {
    position: relative;
    display: inline-flex !important;
    align-items: center;
    /* flex-start, not center: a centred overflow would put the first buttons
       out of reach on the scroll container's start edge. */
    justify-content: flex-start;
    margin-right: 6px;
    flex: 0 1 auto !important;
    min-width: 0 !important;
    max-width: 100%;
    overflow-x: auto !important;
    overflow-y: hidden !important;
    overscroll-behavior-x: contain;
    scrollbar-width: none;
    -webkit-overflow-scrolling: touch;
    /* Room for the recording ring and the hover scale; the negative block
       margin cancels the added height so the row geometry is unchanged. */
    padding: 2px;
    margin-block: -2px;
  }

  .bds-attach-wrapper::-webkit-scrollbar {
    display: none;
  }

  .bds-plus-btn {
    background: transparent;
    border: none;
    color: var(--bds-accent);
    width: 32px;
    height: 32px;
    border-radius: 50%;
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    /* Never shrink: the icon is a fixed 20px SVG, so a compressed box makes it
       overlap the neighbouring button instead of scaling down. `!important`
       because the host's `:not()`-based button rules outrank this class. */
    flex: 0 0 auto !important;
    transition:
      background-color var(--bds-transition, 0.18s ease),
      transform 0.1s ease;
  }

  .bds-plus-btn:hover {
    background-color: var(--bds-accent-glow);
  }

  .bds-plus-btn:active {
    transform: scale(0.95);
  }

  .bds-attach-dropdown {
    position: fixed;
    background: var(--bds-bg-panel);
    border: 1px solid var(--bds-border);
    border-radius: var(--bds-radius, 14px);
    box-shadow: var(--bds-shadow);
    padding: 6px;
    display: flex;
    flex-direction: column;
    min-width: 160px;
    z-index: 999999;
  }

  .bds-attach-item {
    background: none;
    border: none;
    color: var(--bds-text-primary);
    padding: 10px 12px;
    text-align: left;
    border-radius: 8px;
    cursor: pointer;
    font-size: 13px;
    display: flex;
    align-items: center;
    gap: 10px;
    transition: background-color var(--bds-transition, 0.18s ease);
    white-space: nowrap;
  }

  .bds-attach-item:hover {
    background: var(--bds-bg-hover);
  }

  .bds-item-icon {
    opacity: 0.8;
    flex-shrink: 0;
  }

  .bds-attach-item-label {
    display: inline-flex;
    align-items: center;
    gap: 8px;
  }

  .bds-github-auth-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 18px;
    height: 18px;
    border-radius: 999px;
    color: var(--bds-accent);
    background: var(--bds-accent-glow);
    border: 1px solid var(--bds-border);
    flex-shrink: 0;
  }

  .bds-attach-divider {
    height: 1px;
    background: var(--bds-border);
    margin: 4px 6px;
  }

  /* ─── GitHub Dialog ─── */

  .bds-github-overlay {
    position: fixed;
    inset: 0;
    z-index: 9999999;
    background: rgba(0, 0, 0, 0.55);
    display: flex;
    align-items: center;
    justify-content: center;
    backdrop-filter: blur(2px);
  }

  .bds-github-dialog {
    background: var(--bds-bg-panel);
    border: 1px solid var(--bds-border);
    border-radius: var(--bds-radius, 14px);
    width: 440px;
    max-width: 90vw;
    box-shadow: var(--bds-shadow);
    overflow: hidden;
  }

  .bds-github-header {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 14px 16px;
    border-bottom: 1px solid var(--bds-border);
    font-size: 15px;
    font-weight: 600;
    color: var(--bds-text-primary);
  }

  .bds-github-logo {
    opacity: 0.9;
  }

  .bds-github-close {
    margin-left: auto;
    background: none;
    border: none;
    color: var(--bds-text-tertiary);
    font-size: 20px;
    cursor: pointer;
    padding: 0 4px;
    line-height: 1;
  }

  .bds-github-close:hover {
    color: var(--bds-text-primary);
  }

  .bds-github-auth-pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 4px 9px;
    border-radius: 999px;
    border: 1px solid var(--bds-border);
    background: var(--bds-accent-glow);
    color: var(--bds-accent);
    font-size: 11px;
    font-weight: 600;
    line-height: 1;
  }

  .bds-github-body {
    padding: 16px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .bds-github-body > * {
    min-width: 0;
  }

  .bds-github-input {
    display: block;
    box-sizing: border-box;
    max-width: 100%;
    background: var(--bds-bg-input);
    border: 1px solid var(--bds-border);
    border-radius: 8px;
    padding: 10px 12px;
    font-size: 13px;
    color: var(--bds-text-primary);
    outline: none;
    transition:
      border-color var(--bds-transition, 0.18s ease),
      box-shadow var(--bds-transition, 0.18s ease);
    font-family: inherit;
    width: 100%;
  }

  .bds-github-input:focus {
    border-color: var(--bds-accent);
    box-shadow: 0 0 0 3px var(--bds-accent-glow);
  }

  .bds-github-input:disabled {
    opacity: 0.6;
  }

  .bds-github-error {
    color: var(--bds-danger, #f87171);
    font-size: 13px;
    padding: 0 2px;
  }

  .bds-github-checkbox {
    display: inline-flex;
    align-items: center;
    gap: 10px;
    color: var(--bds-text-primary);
    font-size: 13px;
    cursor: pointer;
    user-select: none;
  }

  .bds-github-checkbox input {
    margin: 0;
    accent-color: var(--bds-accent);
  }

  .bds-github-number {
    display: flex;
    align-items: center;
    gap: 10px;
    color: var(--bds-text-secondary);
    font-size: 13px;
    flex-wrap: wrap;
  }

  .bds-github-number-input {
    width: 96px;
    min-width: 0;
    background: var(--bds-bg-input);
    border: 1px solid var(--bds-border);
    border-radius: 8px;
    padding: 8px 10px;
    font-size: 13px;
    color: var(--bds-text-primary);
    outline: none;
    transition:
      border-color var(--bds-transition, 0.18s ease),
      box-shadow var(--bds-transition, 0.18s ease);
  }

  .bds-github-number-input:focus {
    border-color: var(--bds-accent);
    box-shadow: 0 0 0 3px var(--bds-accent-glow);
  }

  .bds-github-number-input:disabled {
    opacity: 0.6;
  }

  .bds-github-status {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 13px;
    color: var(--bds-accent);
    padding: 0 2px;
  }

  .bds-spinner {
    width: 14px;
    height: 14px;
    border: 2px solid transparent;
    border-top-color: var(--bds-accent);
    border-radius: 50%;
    animation: bds-spin 0.6s linear infinite;
    flex-shrink: 0;
  }

  @keyframes bds-spin {
    to {
      transform: rotate(360deg);
    }
  }

  .bds-github-footer {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    padding: 12px 16px;
    border-top: 1px solid var(--bds-border);
  }

  .bds-github-btn {
    padding: 7px 16px;
    border-radius: 8px;
    font-size: 13px;
    font-weight: 600;
    cursor: pointer;
    transition: all var(--bds-transition, 0.18s ease);
  }

  .bds-github-btn:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .bds-github-btn-cancel {
    border: 1px solid var(--bds-border);
    background: transparent;
    color: var(--bds-text-primary);
  }

  .bds-github-btn-cancel:hover:not(:disabled) {
    background: var(--bds-bg-elevated);
    border-color: var(--bds-border-hover);
  }

  .bds-github-btn-import {
    border: none;
    background: var(--bds-accent);
    color: #fff;
  }

  .bds-github-btn-import:hover:not(:disabled) {
    opacity: 0.88;
  }
</style>
