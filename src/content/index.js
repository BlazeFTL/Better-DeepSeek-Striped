/**
 * Content script entry point (attach-menu only build).
 *
 * Mounts the composer attach menu (Upload File, Upload Folder, GitHub Repo,
 * Fetch Web Page). Nothing here touches DeepSeek's network requests,
 * telemetry, storage tokens or the message flow.
 */
import "bds-platform-globals";
import "../styles/attach-lite.css";
import state from "./state.js";
import { STORAGE_KEYS } from "../lib/constants.js";
import { i18n } from "../lib/i18n.svelte.js";
import { startThemeWatcher } from "./theme.js";
import { showToast } from "./toast.js";
import { scanAttachMenu, startAttachMenuObserver } from "./attach-mount.js";

const CONTENT_BOOTSTRAP_KEY = "__bdsContentBootstrapped";

if (!window[CONTENT_BOOTSTRAP_KEY]) {
  window[CONTENT_BOOTSTRAP_KEY] = true;
  init().catch((error) => {
    console.error("[BetterDeepSeek] Init error:", error);
  });
}

async function waitForBody() {
  if (document.body) return;

  await new Promise((resolve) => {
    const observer = new MutationObserver(() => {
      if (document.body) {
        observer.disconnect();
        resolve();
      }
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
  });
}

async function loadSettings() {
  try {
    const result = await chrome.storage.local.get(STORAGE_KEYS.settings);
    const stored = result?.[STORAGE_KEYS.settings];
    if (stored && typeof stored === "object") {
      Object.assign(state.settings, stored);
    }
  } catch (error) {
    console.warn("[BDS] Settings load failed:", error);
  }
}

async function init() {
  await waitForBody();
  await loadSettings();
  i18n.init(state.settings.syncLocale ? null : state.settings.locale);
  state.ui = { showToast };
  startThemeWatcher();
  startAttachMenuObserver();
  scanAttachMenu();
}
