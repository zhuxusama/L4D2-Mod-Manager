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

export function formatCount(num) {
  const n = Number(num || 0);
  if (n >= 10000) return `${(n / 10000).toFixed(1)}万`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

/**
 * Safely render Steam Workshop BBCode descriptions into clean readable HTML.
 */
export function renderSteamBBCode(raw) {
  if (!raw) return "";
  let s = esc(raw).replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  // Headings
  s = s.replace(/\[h[123]\]([\s\S]*?)\[\/h[123]\]/gi, '<div class="bb-h">$1</div>');
  // Bold / Italic / Underline / Strike
  s = s.replace(/\[b\]([\s\S]*?)\[\/b\]/gi, "<strong>$1</strong>");
  s = s.replace(/\[i\]([\s\S]*?)\[\/i\]/gi, "<em>$1</em>");
  s = s.replace(/\[u\]([\s\S]*?)\[\/u\]/gi, "<u>$1</u>");
  s = s.replace(/\[strike\]([\s\S]*?)\[\/strike\]/gi, "<s>$1</s>");
  // URLs: [url=https://...]label[/url] and [url]https://...[/url]
  s = s.replace(
    /\[url=(https?:\/\/[^\]]+)\]([\s\S]*?)\[\/url\]/gi,
    '<a href="#" class="bb-link" data-ext-url="$1">$2</a>'
  );
  s = s.replace(
    /\[url\](https?:\/\/[^\[]+)\[\/url\]/gi,
    '<a href="#" class="bb-link" data-ext-url="$1">$1</a>'
  );
  // Strip noisy tags we don't need raw
  s = s.replace(/\[\/?(?:list|olist|table|tr|td|th|quote|code|spoiler|noparse|img)[^\]]*\]/gi, "");
  s = s.replace(/\[\*\]/g, "• ");
  s = s.replace(/\[hr\]\[\/hr\]/gi, "<hr class='bb-hr'/>");
  // Collapse excessive blank lines
  s = s.replace(/\n{3,}/g, "\n\n").trim();
  return s.replace(/\n/g, "<br/>");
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

export function openModal({ title, bodyHtml, confirmText = "确定", danger = false, onConfirm = null, hideConfirm = false, wide = false }) {
  const backdrop = document.getElementById("modal-backdrop");
  const dialog = document.getElementById("modal-dialog");
  dialog.classList.toggle("modal-wide", Boolean(wide));
  dialog.innerHTML = `
    <div class="modal-title">${esc(title)}</div>
    <div class="modal-body">${bodyHtml}</div>
    <div class="modal-footer">
      <button id="modal-cancel" class="btn btn-ghost">${hideConfirm ? "关闭" : "取消"}</button>
      ${hideConfirm ? "" : `<button id="modal-confirm" class="btn ${danger ? "btn-danger" : "btn-primary"}">${esc(confirmText)}</button>`}
    </div>
  `;
  backdrop.classList.remove("hidden");

  const close = () => {
    backdrop.classList.add("hidden");
    dialog.classList.remove("modal-wide");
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
