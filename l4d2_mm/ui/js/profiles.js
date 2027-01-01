/**
 * Profiles View:
 * - Global, Non-Map, and Per-Category presets
 * - Versus / Official Server Pure Mode one-click snapshot switch
 * - Profile JSON import / export
 */

import { callApi, esc, formatTime, openModal, setLoading, showToast } from "./api.js";

function scopeLabel(ctx, scope) {
  if (scope === "all") return "全部 Mod";
  if (scope === "all_keep_maps") return "全部（保留当前地图）";
  const cat = (ctx.state.categories || []).find((c) => c.id === scope);
  return cat ? `仅「${cat.label}」` : scope;
}

export function renderProfilesView(ctx) {
  const host = document.getElementById("view-profiles");
  const profiles = ctx.state.profiles || [];
  const versusActive = Boolean(ctx.state.versus_active);
  const versusWhitelistCount = (ctx.state.mods || []).filter((m) => m.safe_for_versus).length;

  host.innerHTML = `
    <div class="page-scroll">
      <div class="page-header">
        <div>
          <div class="page-title">预设方案 & 对抗纯净模式</div>
          <div class="page-sub">随时保存当前已启用 Mod 与精确加载顺序；支持全局切换、保留地图切换或仅替换单个分类</div>
        </div>
        <div style="display:flex;gap:8px;">
          <button id="prof-import-btn" class="btn btn-secondary">📥 导入预设 JSON</button>
          <button id="prof-create-btn" class="btn btn-primary">＋ 保存当前为预设</button>
        </div>
      </div>

      <!-- Versus Pure Mode Card -->
      <div class="card" style="border-color:${versusActive ? "rgba(245,158,11,0.55)" : "var(--border)"};background:${versusActive ? "var(--warn-soft)" : "var(--bg-2)"};">
        <div class="card-header">
          <div>
            <div class="card-title">🛡 一键对抗 / 官服纯净模式</div>
            <div class="muted" style="margin-top:3px;">
              ${versusActive
                ? "当前处于对抗纯净模式！已安全快照你切换前的全部 Mod 及排序，打完对抗随时一键恢复。"
                : `进官服对抗或写实模式前，自动快照当前配置并仅保留「对抗白名单」中无脚本的 Mod（当前已标白名单 ${versusWhitelistCount} 个）。`}
            </div>
          </div>
          <button id="prof-versus-btn" class="btn ${versusActive ? "btn-primary" : "btn-secondary"}">
            ${versusActive ? "↩ 退出纯净并恢复原配置" : "🛡 开启对抗纯净模式"}
          </button>
        </div>
      </div>

      <!-- Profiles Grid -->
      ${profiles.length === 0
        ? `<div class="card"><div class="empty-state"><div class="empty-icon">🎛</div><div><strong>还没有保存过预设方案</strong></div><div class="muted">点击右上角「保存当前为预设」，把你的二次元套装、写实枪械或常用地图组合存下来</div></div></div>`
        : `<div class="profiles-grid">${profiles.map((p) => renderProfileCard(ctx, p)).join("")}</div>`}
    </div>
  `;

  host.querySelector("#prof-versus-btn").addEventListener("click", () => ctx.toggleVersusMode(!versusActive));
  host.querySelector("#prof-create-btn").addEventListener("click", () => openCreateProfileModal(ctx));
  host.querySelector("#prof-import-btn").addEventListener("click", () => handleImportProfile(ctx));

  host.onclick = async (e) => {
    const btn = e.target.closest("button[data-pact]");
    if (!btn) return;
    const pid = btn.dataset.pid;
    const act = btn.dataset.pact;

    if (act === "apply_all" || act === "apply_keep_maps" || act === "apply_scope") {
      const override = act === "apply_all" ? "all" : act === "apply_keep_maps" ? "all_keep_maps" : null;
      setLoading(true, "正在切换预设方案...");
      try {
        const st = await callApi("apply_profile", [pid, override]);
        ctx.applyState(st);
        showToast("预设方案切换完成！");
      } catch (err) {
        showToast(err.message, "error");
      } finally {
        setLoading(false);
      }
      return;
    }

    if (act === "overwrite") {
      const prof = profiles.find((x) => x.id === pid);
      if (!prof) return;
      try {
        const res = await callApi("save_profile", [prof.name, prof.scope, prof.description, prof.id, null]);
        ctx.applyState(res.state);
        showToast(`已用当前配置覆盖更新预设「${prof.name}」`);
      } catch (err) {
        showToast(err.message, "error");
      }
      return;
    }

    if (act === "export") {
      try {
        const res = await callApi("save_profile_to_file", [pid]);
        if (res.saved_to) {
          showToast(`预设已导出至 ${res.saved_to}`);
        } else if (res.content) {
          await navigator.clipboard.writeText(res.content);
          showToast("预设 JSON 已复制到剪贴板");
        }
      } catch (err) {
        showToast(err.message, "error");
      }
      return;
    }

    if (act === "delete") {
      const prof = profiles.find((x) => x.id === pid);
      openModal({
        title: `删除预设「${prof ? prof.name : ""}」？`,
        danger: true,
        confirmText: "删除",
        bodyHtml: `<p class="muted">仅删除预设方案本身，不会删除任何本地 VPK 文件。</p>`,
        onConfirm: async () => {
          const st = await callApi("delete_profile", [pid]);
          ctx.applyState(st);
          showToast("预设已删除");
        },
      });
    }
  };
}

function renderProfileCard(ctx, p) {
  const modsByKey = new Map((ctx.state.mods || []).map((m) => [m.mod_key, m]));
  const total = (p.enabled_keys || []).length;
  const present = (p.enabled_keys || []).filter((k) => modsByKey.has(k)).length;
  const missing = total - present;

  return `
    <div class="profile-card">
      <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;">
        <div>
          <div style="font-weight:700;font-size:14.5px;">${esc(p.name)}</div>
          <div class="muted" style="font-size:11.5px;margin-top:2px;">更新于 ${formatTime(p.updated_at)}</div>
        </div>
        <span class="pill pill-ws">${esc(scopeLabel(ctx, p.scope))}</span>
      </div>
      ${p.description ? `<div class="muted" style="font-size:12px;">${esc(p.description)}</div>` : ""}
      <div style="display:flex;gap:8px;align-items:center;">
        <span class="pill pill-ok">${present} 个可用</span>
        ${missing > 0 ? `<span class="pill pill-warn">${missing} 个本地缺失</span>` : ""}
      </div>
      <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:auto;padding-top:8px;border-top:1px solid var(--border);">
        <button class="btn btn-primary btn-xs" data-pact="apply_scope" data-pid="${esc(p.id)}">▶ 套用预设</button>
        ${p.scope === "all" ? `<button class="btn btn-secondary btn-xs" data-pact="apply_keep_maps" data-pid="${esc(p.id)}" title="保留当前勾选的三方地图，只替换其余 Mod">套用(留图)</button>` : ""}
        <button class="btn btn-ghost btn-xs" data-pact="overwrite" data-pid="${esc(p.id)}" title="用当前已启用列表覆盖此预设">更新</button>
        <button class="btn btn-ghost btn-xs" data-pact="export" data-pid="${esc(p.id)}">导出</button>
        <button class="btn btn-danger btn-xs" data-pact="delete" data-pid="${esc(p.id)}">删除</button>
      </div>
    </div>
  `;
}

function openCreateProfileModal(ctx) {
  const catOpts = (ctx.state.categories || [])
    .map((c) => `<option value="${esc(c.id)}">仅保存「${esc(c.label)}」分类</option>`)
    .join("");
  openModal({
    title: "保存当前 Mod 配置为预设",
    confirmText: "保存预设",
    bodyHtml: `
      <div class="field-group" style="margin-bottom:10px;">
        <label class="field-label">预设名称</label>
        <input id="p-name" class="text-input" placeholder="例如：二次元人物包 / 原版高清 / 好友开黑" />
      </div>
      <div class="field-group" style="margin-bottom:10px;">
        <label class="field-label">作用范围</label>
        <select id="p-scope" class="select-input" style="width:100%;height:34px;">
          <option value="all">全部 Mod（切换时全局替换）</option>
          <option value="all_keep_maps">除地图外全部（切换时保留当前勾选地图）</option>
          ${catOpts}
        </select>
      </div>
      <div class="field-group">
        <label class="field-label">备注说明（可选）</label>
        <input id="p-desc" class="text-input" placeholder="简短记录这套配置的用途..." />
      </div>
    `,
    onConfirm: async (dialog) => {
      const name = dialog.querySelector("#p-name").value.trim();
      const scope = dialog.querySelector("#p-scope").value;
      const desc = dialog.querySelector("#p-desc").value.trim();
      if (!name) {
        showToast("请输入预设名称", "warn");
        return false;
      }
      const res = await callApi("save_profile", [name, scope, desc, "", null]);
      ctx.applyState(res.state);
      showToast(`预设「${name}」已保存（含 ${res.profile.enabled_keys.length} 个 Mod）`);
    },
  });
}

async function handleImportProfile(ctx) {
  try {
    const res = await callApi("import_profile_from_file", []);
    if (!res.cancelled) {
      ctx.applyState(res.state);
      showToast(`已导入预设「${res.profile.name}」`);
    }
  } catch (err) {
    // Fallback modal for web mode
    openModal({
      title: "粘贴预设 JSON 导入",
      confirmText: "导入",
      bodyHtml: `<textarea id="p-json-in" class="textarea-input mono" style="min-height:150px;" placeholder="粘贴 .l4d2profile.json 内容..."></textarea>`,
      onConfirm: async (dialog) => {
        const raw = dialog.querySelector("#p-json-in").value.trim();
        if (!raw) return false;
        const res = await callApi("import_profile", [raw]);
        ctx.applyState(res.state);
        showToast(`已导入预设「${res.profile.name}」`);
      },
    });
  }
}
