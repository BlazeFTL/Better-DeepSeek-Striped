let toastEl = null;
let toastTimer = null;

export function showToast(message) {
  if (!toastEl || !toastEl.isConnected) {
    toastEl = document.createElement("div");
    Object.assign(toastEl.style, {
      position: "fixed",
      left: "50%",
      bottom: "96px",
      transform: "translateX(-50%)",
      maxWidth: "86vw",
      padding: "10px 16px",
      borderRadius: "12px",
      background: "var(--bds-bg-elevated, #2a2b30)",
      color: "var(--bds-text-primary, #ececec)",
      border: "1px solid var(--bds-border, #3a3b3f)",
      boxShadow: "var(--bds-shadow, 0 8px 24px rgba(0,0,0,0.3))",
      font: "14px/1.4 system-ui, sans-serif",
      zIndex: "2147483647",
      pointerEvents: "none",
      textAlign: "center",
    });
    document.body.appendChild(toastEl);
  }
  toastEl.textContent = String(message ?? "");
  toastEl.style.display = "block";
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    if (toastEl) toastEl.style.display = "none";
  }, 3200);
}
