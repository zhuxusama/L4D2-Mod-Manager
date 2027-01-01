/**
 * Unified backend API client.
 * Uses pywebview native JsBridge when inside the desktop window,
 * and falls back seamlessly to HTTP POST /api/<method> in --web mode.
 */

let pywebviewReadyPromise = null;

export function waitForBridge() {
  if (window.pywebview && window.pywebview.api) {
    return Promise.resolve(true);
  }
  if (!pywebviewReadyPromise) {
    pywebviewReadyPromise = new Promise((resolve) => {
      let settled = false;
      const done = (val) => {
        if (!settled) {
          settled = true;
          resolve(val);
        }
      };
      window.addEventListener("pywebviewready", () => done(true), { once: true });
      // Fallback timeout if running in plain browser (--web mode)
      setTimeout(() => done(Boolean(window.pywebview && window.pywebview.api)), 350);
    });
  }
  return pywebviewReadyPromise;
}

export async function callApi(method, args = [], kwargs = null) {
  await waitForBridge();
  let res;
  if (window.pywebview && window.pywebview.api && typeof window.pywebview.api[method] === "function") {
    res = await window.pywebview.api[method](...args);
  } else {
    const body = kwargs !== null ? kwargs : args;
    const resp = await fetch(`/api/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    res = await resp.json();
  }
  if (!res || !res.ok) {
    throw new Error((res && res.error) || `调用 ${method} 失败`);
  }
  return res.data;
}

export function esc(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function formatBytes(bytes) {
  const n = Number(bytes || 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatTime(ts) {
  if (!ts) return "-";
  const d = new Date(Number(ts) * 1000);
  const pad = (x) => String(x).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function showToast(msg, type = "info") {
  const host = document.getElementById("toast-container");
  if (!host) return;
  const el = document.createElement("div");
  el.className = `toast ${type === "error" ? "toast-error" : type === "warn" ? "toast-warn" : ""}`;
  el.textContent = msg;
  host.appendChild(el);
  setTimeout(() => {
    el.style.opacity = "0";
    el.style.transform = "translateX(16px)";
    el.style.transition = "all 0.2s";
    setTimeout(() => el.remove(), 220);
  }, type === "error" ? 4200 : 2600);
}

export function setLoading(visible, text = "处理中...") {
  const bar = document.getElementById("loading-bar");
  const label = document.getElementById("loading-text");
  if (!bar || !label) return;
  label.textContent = text;
  bar.classList.toggle("hidden", !visible);
}

export function openModal({ title, bodyHtml, confirmText = "确定", danger = false, onConfirm = null, hideConfirm = false }) {
  const backdrop = document.getElementById("modal-backdrop");
  const dialog = document.getElementById("modal-dialog");
  dialog.innerHTML = `
    <div class="modal-title">${esc(title)}</div>
    <div class="modal-body">${bodyHtml}</div>
    <div class="modal-footer">
      <button id="modal-cancel" class="btn btn-ghost">取消</button>
      ${hideConfirm ? "" : `<button id="modal-confirm" class="btn ${danger ? "btn-danger" : "btn-primary"}">${esc(confirmText)}</button>`}
    </div>
  `;
  backdrop.classList.remove("hidden");

  const close = () => {
    backdrop.classList.add("hidden");
    dialog.innerHTML = "";
  };
  dialog.querySelector("#modal-cancel").addEventListener("click", close);
  backdrop.onclick = (e) => {
    if (e.target === backdrop) close();
  };
  const confirmBtn = dialog.querySelector("#modal-confirm");
  if (confirmBtn) {
    confirmBtn.addEventListener("click", async () => {
      if (onConfirm) {
        const shouldClose = await onConfirm(dialog, close);
        if (shouldClose !== false) close();
      } else {
        close();
      }
    });
  }
  return { dialog, close };
}
