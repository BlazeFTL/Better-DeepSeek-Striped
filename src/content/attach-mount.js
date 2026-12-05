import { mount } from "svelte";
import AttachMenu from "./ui/AttachMenu.svelte";

const MOUNT_CLASS = "bds-attach-menu-mount";

export function findActiveFileInput() {
  const inputs = Array.from(document.querySelectorAll('input[type="file"][multiple]'))
    .filter((input) => !input.closest("#bds-root"));

  return inputs.find((input) =>
    isUsableComposerElement(input.parentElement || input)
  ) || inputs[0] || null;
}

function isUsableComposerElement(element) {
  if (!element || element.closest("#bds-root")) {
    return false;
  }

  for (let node = element; node && node !== document.body; node = node.parentElement) {
    const style = window.getComputedStyle?.(node);
    if (
      node.hidden ||
      node.getAttribute("aria-hidden") === "true" ||
      style?.display === "none" ||
      style?.visibility === "hidden"
    ) {
      return false;
    }
  }

  const rect = element.getBoundingClientRect?.();
  const viewportWidth = window.innerWidth || document.documentElement.clientWidth || 0;
  const viewportHeight = window.innerHeight || document.documentElement.clientHeight || 0;
  if (
    rect &&
    viewportWidth > 0 &&
    viewportHeight > 0 &&
    (rect.width > 0 || rect.height > 0)
  ) {
    return (
      rect.right >= 0 &&
      rect.bottom >= 0 &&
      rect.left <= viewportWidth &&
      rect.top <= viewportHeight
    );
  }

  return true;
}

function findNativeFileInputTrigger(fileInput) {
  const candidate = fileInput.previousElementSibling;
  if (!candidate || candidate.closest("#bds-root")) {
    return null;
  }
  if (candidate.classList?.contains(MOUNT_CLASS)) {
    return null;
  }

  const tag = String(candidate.tagName || "").toLowerCase();
  const isButtonLike =
    tag === "button" ||
    tag === "label" ||
    candidate.getAttribute("role") === "button";

  return isButtonLike ? candidate : null;
}

function ensureMountPoint(wrapper, beforeNode) {
  let mountPoint = Array.from(wrapper.children).find((child) =>
    child.classList?.contains(MOUNT_CLASS)
  );

  if (!mountPoint) {
    mountPoint = document.createElement("div");
    // `display: contents` keeps the mount layout-transparent so the menu
    // joins the native toolbar flex row as a direct flex item.
    mountPoint.style.display = "contents";
    mountPoint.classList.add(MOUNT_CLASS);
  }

  if (mountPoint.parentElement !== wrapper) {
    wrapper.insertBefore(mountPoint, beforeNode);
  }
  return mountPoint;
}

export function scanAttachMenu() {
  const fileInput = findActiveFileInput();
  const wrapper = fileInput?.parentElement;
  if (!fileInput || !wrapper) return;

  const nativeButton = findNativeFileInputTrigger(fileInput);
  if (nativeButton) {
    nativeButton.style.setProperty("display", "none", "important");
  }

  const mountPoint = ensureMountPoint(wrapper, fileInput);
  if (!mountPoint.dataset.bdsMounted) {
    mount(AttachMenu, {
      target: mountPoint,
      props: { nativeInput: fileInput },
    });
    mountPoint.dataset.bdsMounted = "1";
  }
}

let observer = null;
let scanTimer = null;

export function startAttachMenuObserver() {
  if (observer || !document.body) return;

  observer = new MutationObserver((records) => {
    const external = records.some((record) => {
      const target =
        record.target.nodeType === Node.ELEMENT_NODE
          ? record.target
          : record.target.parentElement;
      return target && !target.closest?.("#bds-root, .bds-attach-menu-mount");
    });
    if (!external || scanTimer) return;
    scanTimer = setTimeout(() => {
      scanTimer = null;
      scanAttachMenu();
    }, 150);
  });

  observer.observe(document.body, { childList: true, subtree: true });
}
