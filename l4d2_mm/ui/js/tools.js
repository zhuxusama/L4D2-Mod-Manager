/**
 * Workshop Sync, Collection Analyzer, Co-op Friend List Diff, and Health Diagnostics Views.
 */

import { callApi, esc, formatBytes, formatCount, openModal, renderSteamBBCode, setLoading, showToast } from "./api.js";
import { getCategoryLabel } from "./mods.js";

let lastCollection = null;
let lastLookupItem = null;
let lastFriendDiff = null;
let lastShareBundle = null;
let lastDiag = null;

// =========================================================================
// View: Workshop & Co-op Friend Alignment
// =========================================================================
export function renderWorkshopView(ctx) {
  const host = document.getElementById("view-workshop");
  const wsMods = (ctx.state.mods || []).filter((m) => m.workshop_id);
  const syncedCount = wsMods.filter((m) => m.ws_fetched_at > 0).length;
  const removedMods = wsMods.filter((m) => m.ws_status === "removed" || m.ws_status === "banned");

  host.innerHTML = `
    <div class="page-scroll">
      <div class="page-header">
        <div>
          <div class="page-title">Steam 创意工坊联动 & 开黑好友对齐</div>
          <div class="page-sub">零 DLL 直连 Steam 创意工坊：自动拉取真实标题/简介/订阅数、直唤 Steam 客户端订阅管理、排查绝版下架包与合集缺失项</div>
        </div>
        <button id="ws-open-steam-hub" class="btn btn-blue">🎮 在 Steam 打开 L4D2 工坊</button>
      </div>

      <!-- 1. Workshop Metadata Sync -->
      <div class="card">
        <div class="card-header" style="flex-wrap:wrap;">
          <div>
            <div class="card-title">🌐 批量同步 Steam 创意工坊信息</div>
            <div class="muted" style="margin-top:2px;">
              本地共识别工坊 Mod <b>${wsMods.length}</b> 个（已连工坊 ${syncedCount} 个${removedMods.length ? `，其中 <b>${removedMods.length}</b> 个已下架绝版` : ""}）。新订阅的 Mod 启动时也会自动静默同步。
            </div>
          </div>
          <div style="display:flex;gap:8px;">
            <button id="ws-sync-missing-btn" class="btn btn-secondary btn-sm" ${wsMods.length === 0 ? "disabled" : ""}>补全未同步</button>
            <button id="ws-sync-all-btn" class="btn btn-primary btn-sm" ${wsMods.length === 0 ? "disabled" : ""}>↻ 强制全量刷新</button>
          </div>
        </div>
      </div>

      <!-- 1.5 Single Workshop Item Quick Lookup -->
      <div class="card">
        <div class="card-title">🔍 单品工坊链接 / ID 速查（支持直唤 Steam 订阅）</div>
        <div style="display:flex;gap:8px;">
          <input id="ws-lookup-input" class="text-input" placeholder="粘贴任意单个创意工坊链接或数字 ID（如 1773537897），立即预览标题、简介与订阅数" />
          <button id="ws-lookup-btn" class="btn btn-blue">查询详情</button>
        </div>
        <div id="ws-lookup-result"></div>
      </div>

      ${removedMods.length > 0 ? `
      <div class="card" style="border-color:rgba(245,158,11,0.45);">
        <div class="card-title">⚠ 工坊已下架 / 本地绝版 Mod (${removedMods.length})</div>
        <div class="muted" style="font-size:12px;">以下 Mod 在 Steam 创意工坊已被作者删除或设为私密，仅你本地磁盘仍保留有 VPK 副本，请谨慎删除或提前备份！</div>
        <table class="data-table">
          <thead><tr><th>本地名称 / ID</th><th>自动识别作用</th><th>体积</th><th>操作</th></tr></thead>
          <tbody>
            ${removedMods.map((m) => `
              <tr>
                <td><strong>${esc(m.display_title)}</strong> <span class="muted mono">(#${esc(m.workshop_id)})</span></td>
                <td>${esc(m.effects_text || "-")}</td>
                <td class="mono muted">${formatBytes(m.file_size)}</td>
                <td><button class="btn btn-secondary btn-xs" data-ws-loc="${esc(m.mod_key)}">📂 定位备份</button></td>
              </tr>
            `).join("")}
          </tbody>
        </table>
      </div>` : ""}

      <!-- 2. Collection Importer -->
      <div class="card">
        <div class="card-title">📚 创意工坊合集（Collection）解析器</div>
        <div style="display:flex;gap:8px;">
          <input id="ws-col-input" class="text-input" placeholder="粘贴 Steam 创意工坊合集链接或数字 ID（如 https://steamcommunity.com/sharedfiles/filedetails/?id=...）" />
          <button id="ws-col-fetch-btn" class="btn btn-blue">解析合集</button>
        </div>
        <div id="ws-col-result"></div>
      </div>

      <!-- 3. Friend Co-op List Share & Diff -->
      <div class="two-col">
        <div class="card">
          <div class="card-header">
            <div class="card-title">📤 导出我的开黑清单</div>
            <button id="coop-gen-btn" class="btn btn-primary btn-sm">生成分享码 & Markdown</button>
          </div>
          <div class="muted" style="font-size:12px;">把当前已启用的 ${ctx.state.stats.enabled} 个 Mod 打包成紧凑分享码或带工坊直链的 Markdown，直接发给开黑好友。</div>
          <div id="coop-export-box"></div>
        </div>

        <div class="card">
          <div class="card-header">
            <div class="card-title">🤝 对比好友清单并一键对齐</div>
            <button id="coop-diff-btn" class="btn btn-blue btn-sm">开始比对</button>
          </div>
          <textarea id="coop-import-input" class="textarea-input mono" placeholder="粘贴好友发来的 L4D2MM1:... 分享码、Markdown 消息，或任意一堆 Steam 创意工坊链接..."></textarea>
          <div id="coop-diff-box"></div>
        </div>
      </div>
    </div>
  `;

  host.querySelector("#ws-open-steam-hub").addEventListener("click", () => {
    callApi("open_url", ["steam://url/SteamWorkshopPage/550"]).catch((e) => showToast(e.message, "error"));
  });

  host.querySelector("#ws-sync-missing-btn").addEventListener("click", () => ctx.syncAllWorkshopNames(false));
  host.querySelector("#ws-sync-all-btn").addEventListener("click", () => ctx.syncAllWorkshopNames(true));

  host.querySelector("#ws-lookup-btn").addEventListener("click", async () => {
    const val = host.querySelector("#ws-lookup-input").value.trim();
    if (!val) return;
    setLoading(true, "正在查询 Steam 创意工坊...");
    try {
      lastLookupItem = await callApi("lookup_workshop_item", [val]);
      renderLookupResult(host.querySelector("#ws-lookup-result"));
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      setLoading(false);
    }
  });
  if (lastLookupItem) renderLookupResult(host.querySelector("#ws-lookup-result"));

  host.querySelectorAll("button[data-ws-loc]").forEach((btn) => {
    btn.addEventListener("click", () => {
      callApi("open_mod_location", [btn.dataset.wsLoc]).catch((e) => showToast(e.message, "error"));
    });
  });

  host.querySelector("#ws-col-fetch-btn").addEventListener("click", async () => {
    const val = host.querySelector("#ws-col-input").value.trim();
    if (!val) return;
    setLoading(true, "正在解析 Steam 创意工坊合集...");
    try {
      lastCollection = await callApi("fetch_workshop_collection", [val]);
      renderCollectionResult(ctx, host.querySelector("#ws-col-result"));
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      setLoading(false);
    }
  });

  if (lastCollection) renderCollectionResult(ctx, host.querySelector("#ws-col-result"));

  host.querySelector("#coop-gen-btn").addEventListener("click", async () => {
    try {
      lastShareBundle = await callApi("export_friend_share", []);
      renderShareExport(host.querySelector("#coop-export-box"));
    } catch (err) {
      showToast(err.message, "error");
    }
  });
  if (lastShareBundle) renderShareExport(host.querySelector("#coop-export-box"));

  host.querySelector("#coop-diff-btn").addEventListener("click", async () => {
    const raw = host.querySelector("#coop-import-input").value.trim();
    if (!raw) return;
    try {
      lastFriendDiff = await callApi("diff_friend_share", [raw]);
      renderFriendDiff(ctx, host.querySelector("#coop-diff-box"));
    } catch (err) {
      showToast(err.message, "error");
    }
  });
  if (lastFriendDiff) renderFriendDiff(ctx, host.querySelector("#coop-diff-box"));
}

function renderLookupResult(host) {
  if (!lastLookupItem) return;
  const it = lastLookupItem;
  host.innerHTML = `
    <div style="display:flex;gap:14px;padding-top:10px;border-top:1px solid var(--border);align-items:flex-start;flex-wrap:wrap;">
      ${it.ws_preview_url ? `<img src="${esc(it.ws_preview_url)}" style="width:180px;aspect-ratio:16/9;object-fit:cover;border-radius:8px;border:1px solid var(--border);" alt="" />` : ""}
      <div style="flex:1;min-width:240px;display:flex;flex-direction:column;gap:6px;">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <strong style="font-size:14.5px;">${esc(it.ws_title)}</strong>
          ${it.installed ? `<span class="pill pill-ok">✓ 本地已安装</span>` : `<span class="pill pill-warn">未安装</span>`}
        </div>
        <div class="ws-metrics-row">
          <span>ID: <b class="mono">${esc(it.workshop_id)}</b></span>
          <span>👥 订阅 <b>${formatCount(it.ws_subscriptions)}</b></span>
          <span>⭐ 收藏 <b>${formatCount(it.ws_favorited)}</b></span>
          <span>体积 <b>${formatBytes(it.ws_file_size)}</b></span>
        </div>
        ${it.ws_description ? `<div class="bb-desc-box" style="max-height:130px;">${renderSteamBBCode(it.ws_description)}</div>` : ""}
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button id="lk-open-steam" class="btn btn-primary btn-xs">🎮 在 Steam 客户端打开 / 订阅</button>
          <button id="lk-open-web" class="btn btn-secondary btn-xs">🌐 浏览器打开</button>
        </div>
      </div>
    </div>
  `;
  host.querySelector("#lk-open-steam").addEventListener("click", () => callApi("open_url", [it.steam_uri]));
  host.querySelector("#lk-open-web").addEventListener("click", () => callApi("open_url", [it.web_url]));
}

function renderCollectionResult(ctx, host) {
  if (!lastCollection) return;
  const col = lastCollection;
  host.innerHTML = `
    <div style="margin-top:8px;padding-top:10px;border-top:1px solid var(--border);display:flex;flex-direction:column;gap:10px;">
      <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;">
        <div>
          <strong>${esc(col.title)}</strong>
          <span class="pill pill-ok" style="margin-left:8px;">本地已装 ${col.installed_count}/${col.item_count}</span>
          ${col.missing_count > 0 ? `<span class="pill pill-warn" style="margin-left:4px;">缺失 ${col.missing_count}</span>` : ""}
        </div>
        <div style="display:flex;gap:6px;">
          <button id="col-save-prof" class="btn btn-primary btn-xs" ${col.installed_count === 0 ? "disabled" : ""}>💾 将已装项存为预设</button>
          <button id="col-open-steam" class="btn btn-secondary btn-xs">🌐 打开合集页</button>
        </div>
      </div>
      <div style="max-height:260px;overflow:auto;">
        <table class="data-table">
          <thead><tr><th>状态</th><th>标题</th><th>工坊 ID</th><th>操作</th></tr></thead>
          <tbody>
            ${col.items.map((it) => `
              <tr>
                <td>${it.installed ? (it.enabled ? `<span class="pill pill-ok">已启用</span>` : `<span class="pill pill-ws">已安装</span>`) : `<span class="pill pill-warn">未安装</span>`}</td>
                <td>${esc(it.title)}</td>
                <td class="mono muted">${esc(it.workshop_id)}</td>
                <td>
                  <button class="btn btn-blue btn-xs" data-open-url="steam://url/CommunityFilePage/${esc(it.workshop_id)}">🎮 Steam 打开</button>
                  <button class="btn btn-ghost btn-xs" data-open-url="${esc(it.url)}">网页 ↗</button>
                </td>
              </tr>
            `).join("")}
          </tbody>
        </table>
      </div>
    </div>
  `;

  host.querySelector("#col-open-steam").addEventListener("click", () => callApi("open_url", [col.url]));
  host.querySelector("#col-save-prof").addEventListener("click", async () => {
    const ids = col.items.filter((i) => i.installed).map((i) => i.workshop_id);
    try {
      const res = await callApi("create_profile_from_collection", [col.title, ids]);
      ctx.applyState(res.state);
      showToast(`已创建预设「${res.profile.name}」`);
    } catch (err) {
      showToast(err.message, "error");
    }
  });
  host.querySelectorAll("button[data-open-url]").forEach((btn) => {
    btn.addEventListener("click", () => callApi("open_url", [btn.dataset.openUrl]));
  });
}

function renderShareExport(host) {
  if (!lastShareBundle) return;
  host.innerHTML = `
    <div style="display:flex;flex-direction:column;gap:8px;">
      <div class="field-group">
        <label class="field-label">紧凑分享码（共 ${esc(lastShareBundle.count)} 项）</label>
        <div style="display:flex;gap:6px;">
          <input class="text-input mono" readonly value="${esc(lastShareBundle.share_code)}" />
          <button id="copy-code-btn" class="btn btn-secondary btn-sm">复制</button>
        </div>
      </div>
      <div class="field-group">
        <label class="field-label">可读 Markdown 清单（带创意工坊直链）</label>
        <textarea class="textarea-input mono" readonly style="min-height:110px;">${esc(lastShareBundle.markdown)}</textarea>
        <button id="copy-md-btn" class="btn btn-ghost btn-xs" style="align-self:flex-start;">复制 Markdown</button>
      </div>
    </div>
  `;
  host.querySelector("#copy-code-btn").addEventListener("click", async () => {
    await navigator.clipboard.writeText(lastShareBundle.share_code);
    showToast("分享码已复制到剪贴板");
  });
  host.querySelector("#copy-md-btn").addEventListener("click", async () => {
    await navigator.clipboard.writeText(lastShareBundle.markdown);
    showToast("Markdown 清单已复制到剪贴板");
  });
}

function renderFriendDiff(ctx, host) {
  if (!lastFriendDiff) return;
  const d = lastFriendDiff;
  host.innerHTML = `
    <div style="display:flex;flex-direction:column;gap:8px;margin-top:6px;">
      <div style="display:flex;gap:6px;flex-wrap:wrap;">
        <span class="pill pill-ok">共同已启 ${d.common_enabled.length}</span>
        <span class="pill pill-ws">本地有但未启 ${d.common_disabled.length}</span>
        <span class="pill pill-warn">本地缺失 ${d.missing_local.length}</span>
        <span class="pill pill-cat">你多开的 ${d.extra_local_enabled.length}</span>
      </div>
      <div style="display:flex;gap:6px;flex-wrap:wrap;">
        ${d.common_disabled.length > 0 ? `<button id="align-enable-btn" class="btn btn-primary btn-xs">一键启用本地未启项 (${d.common_disabled.length})</button>` : ""}
        ${d.matched_order.length > 0 ? `<button id="align-exact-btn" class="btn btn-secondary btn-xs">精确对齐好友清单（关掉多余项）</button>` : ""}
      </div>
      ${d.missing_local.length > 0 ? `
        <div style="max-height:180px;overflow:auto;background:var(--bg-0);border:1px solid var(--border);border-radius:7px;padding:8px;">
          <div style="font-weight:600;margin-bottom:6px;color:#fbbf24;">你本地缺失的 Mod（点击直达 Steam 订阅）：</div>
          ${d.missing_local.map((it) => `
            <div style="display:flex;justify-content:space-between;align-items:center;padding:3px 0;gap:8px;">
              <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(it.title)}</span>
              ${it.url ? `<button class="btn btn-blue btn-xs" data-open-url="${esc(it.url)}">订阅 ↗</button>` : `<span class="muted">本地包</span>`}
            </div>
          `).join("")}
        </div>` : `<div class="muted">太棒了，好友清单中的所有 Mod 你本地都已经装齐！</div>`}
    </div>
  `;

  const enBtn = host.querySelector("#align-enable-btn");
  if (enBtn) {
    enBtn.addEventListener("click", async () => {
      const keys = d.common_disabled.map((x) => x.mod_key);
      const st = await callApi("apply_friend_alignment", ["enable_missing", keys]);
      ctx.applyState(st);
      showToast(`已启用 ${keys.length} 个共同 Mod`);
    });
  }
  const exBtn = host.querySelector("#align-exact-btn");
  if (exBtn) {
    exBtn.addEventListener("click", async () => {
      const st = await callApi("apply_friend_alignment", ["exact", d.matched_order]);
      ctx.applyState(st);
      showToast("已按好友清单完成精确对齐！");
    });
  }
  host.querySelectorAll("button[data-open-url]").forEach((btn) => {
    btn.addEventListener("click", () => callApi("open_url", [btn.dataset.openUrl]));
  });
}

// =========================================================================
// View: Health Diagnostics
// =========================================================================
export async function renderDiagnosticsView(ctx) {
  const host = document.getElementById("view-diagnostics");
  host.innerHTML = `<div class="empty-state"><div class="loading-spinner"></div><div>正在执行 Mod 体检扫描...</div></div>`;
  try {
    lastDiag = await callApi("get_diagnostics", []);
  } catch (err) {
    host.innerHTML = `<div class="empty-state"><div class="empty-icon">⚠</div><div>${esc(err.message)}</div></div>`;
    return;
  }

  const s = lastDiag.summary;
  const maxCatBytes = Math.max(1, ...Object.values(lastDiag.by_category).map((x) => x.bytes));

  host.innerHTML = `
    <div class="page-scroll">
      <div class="page-header">
        <div>
          <div class="page-title">Mod 库健康体检中心</div>
          <div class="page-sub">自动排查孤儿记录、跨来源重复 VPK、损坏包、高危脚本与磁盘占用大户</div>
        </div>
        <button id="diag-refresh-btn" class="btn btn-secondary">↻ 重新体检</button>
      </div>

      <div class="kpi-grid">
        <div class="kpi-card">
          <div class="kpi-label">总占用空间</div>
          <div class="kpi-val">${formatBytes(s.total_bytes)}</div>
          <div class="kpi-sub">活动 ${formatBytes(s.active_bytes)} · 隔离 ${formatBytes(s.vault_bytes)}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">addonlist 孤儿残留</div>
          <div class="kpi-val" style="color:${s.orphan_count > 0 ? "#fbbf24" : "#4ade80"};">${s.orphan_count}</div>
          <div class="kpi-sub">文件已删但列表残留</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">跨来源重复包</div>
          <div class="kpi-val" style="color:${s.duplicate_groups > 0 ? "#fbbf24" : "#4ade80"};">${s.duplicate_groups} 组</div>
          <div class="kpi-sub">可释放 ${formatBytes(s.reclaimable_bytes)}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">损坏 / 无法解析</div>
          <div class="kpi-val" style="color:${s.corrupt_count > 0 ? "#f87171" : "#4ade80"};">${s.corrupt_count}</div>
          <div class="kpi-sub">建议定位检查或删除</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">含脚本 / 数值修改</div>
          <div class="kpi-val" style="color:${s.enabled_script_risk_count > 0 ? "#fbbf24" : "var(--text-0)"};">${s.enabled_script_risk_count}/${s.script_risk_count}</div>
          <div class="kpi-sub">已启用 / 总数</div>
        </div>
      </div>

      <!-- Orphans -->
      <div class="card">
        <div class="card-header">
          <div class="card-title">🧹 addonlist.txt 孤儿残留条目 (${lastDiag.orphans.length})</div>
          <button id="diag-clean-orphans" class="btn btn-primary btn-sm" ${lastDiag.orphans.length === 0 ? "disabled" : ""}>一键清理残留</button>
        </div>
        ${lastDiag.orphans.length === 0
          ? `<div class="muted">干净！addonlist.txt 中没有指向已删除文件的失效条目。</div>`
          : `<div class="raw-code">${lastDiag.orphans.map((o) => `${o.raw_key} (${o.enabled ? "启用" : "禁用"})`).join("\n")}</div>`}
      </div>

      <!-- Duplicates -->
      <div class="card">
        <div class="card-title">🪞 内容完全一致的重复 VPK (${lastDiag.duplicates.length} 组 · 可省 ${formatBytes(s.reclaimable_bytes)})</div>
        ${lastDiag.duplicates.length === 0
          ? `<div class="muted">未发现工坊与本地重复安装的同款 VPK。</div>`
          : lastDiag.duplicates.map((g) => `
            <div style="background:var(--bg-0);border:1px solid var(--border);border-radius:8px;padding:10px;display:flex;flex-direction:column;gap:6px;">
              <div style="display:flex;justify-content:space-between;">
                <span class="mono muted">指纹 ${esc(g.content_hash)}</span>
                <span class="pill pill-warn">可释放 ${formatBytes(g.reclaimable_bytes)}</span>
              </div>
              ${g.items.map((it) => `
                <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
                  <div>
                    <span class="pill ${it.source === "workshop" ? "pill-ws" : "pill-local"}">${it.source === "workshop" ? "工坊" : "本地"}</span>
                    <strong style="margin-left:6px;">${esc(it.display_title)}</strong>
                    <span class="muted mono" style="margin-left:6px;">${esc(it.filename)} (${formatBytes(it.file_size)})</span>
                  </div>
                  <button class="btn btn-danger btn-xs" data-diag-del="${esc(it.mod_key)}" data-title="${esc(it.display_title)}">删除此副本</button>
                </div>
              `).join("")}
            </div>
          `).join("")}
      </div>

      <!-- Script Risks -->
      <div class="card">
        <div class="card-title">⚠ 高危脚本与武器数值 Mod (${lastDiag.script_risks.length})</div>
        <div class="muted" style="font-size:12px;">包含 <code>scripts/vscripts/</code> 或 <code>scripts/weapon_*.txt</code> 的 Mod 在官方对抗服务器或开启 <code>sv_consistency 1</code> 的房间中可能失效或导致被踢。</div>
        ${lastDiag.script_risks.length === 0
          ? `<div class="muted">未检测到任何脚本或数值修改类 Mod。</div>`
          : `<table class="data-table">
              <thead><tr><th>标题</th><th>风险类型</th><th>当前状态</th><th>操作</th></tr></thead>
              <tbody>
                ${lastDiag.script_risks.map((r) => `
                  <tr>
                    <td>${esc(r.display_title)}</td>
                    <td>${r.flags.map((f) => `<span class="pill pill-script" style="margin-right:4px;">${esc(f)}</span>`).join("")}</td>
                    <td>${r.enabled ? `<span class="pill pill-ok">已启用</span>` : `<span class="muted">已禁用</span>`}</td>
                    <td><button class="btn btn-secondary btn-xs" data-diag-toggle="${esc(r.mod_key)}" data-next="${!r.enabled}">${r.enabled ? "禁用" : "启用"}</button></td>
                  </tr>
                `).join("")}
              </tbody>
            </table>`}
      </div>

      <!-- Corrupt VPKs -->
      ${lastDiag.corrupt.length > 0 ? `
        <div class="card" style="border-color:rgba(239,68,68,0.45);">
          <div class="card-title">❌ 损坏或非标准 VPK 文件 (${lastDiag.corrupt.length})</div>
          <table class="data-table">
            <thead><tr><th>文件</th><th>错误详情</th><th>体积</th><th>操作</th></tr></thead>
            <tbody>
              ${lastDiag.corrupt.map((c) => `
                <tr>
                  <td class="mono">${esc(c.filename)}</td>
                  <td class="muted">${esc(c.parse_error)}</td>
                  <td class="mono">${formatBytes(c.file_size)}</td>
                  <td style="display:flex;gap:6px;">
                    <button class="btn btn-secondary btn-xs" data-diag-loc="${esc(c.mod_key)}">定位</button>
                    <button class="btn btn-danger btn-xs" data-diag-del="${esc(c.mod_key)}" data-title="${esc(c.filename)}">删除</button>
                  </td>
                </tr>
              `).join("")}
            </tbody>
          </table>
        </div>` : ""}

      <!-- Disk Usage Breakdown & TOP 25 -->
      <div class="two-col">
        <div class="card">
          <div class="card-title">📊 各分类磁盘占用</div>
          ${Object.entries(lastDiag.by_category)
            .sort((a, b) => b[1].bytes - a[1].bytes)
            .map(([cat, info]) => `
              <div style="display:flex;flex-direction:column;gap:4px;">
                <div style="display:flex;justify-content:space-between;font-size:12px;">
                  <span>${esc(getCategoryLabel(ctx, cat))} (${info.count})</span>
                  <span class="mono muted">${formatBytes(info.bytes)}</span>
                </div>
                <div class="progress-bar-track"><div class="progress-bar-fill" style="width:${Math.max(2, (info.bytes / maxCatBytes) * 100)}%;"></div></div>
              </div>
            `).join("")}
        </div>

        <div class="card">
          <div class="card-title">🏋️ 体积排行榜 TOP 25</div>
          <div style="max-height:360px;overflow:auto;">
            <table class="data-table">
              <thead><tr><th>Mod</th><th>体积</th><th>状态</th></tr></thead>
              <tbody>
                ${lastDiag.top_disk.map((t) => `
                  <tr>
                    <td style="max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${esc(t.display_title)}">${esc(t.display_title)}</td>
                    <td class="mono">${formatBytes(t.file_size)}</td>
                    <td>${t.enabled ? `<span class="pill pill-ok">启用</span>` : `<span class="muted">禁用</span>`}</td>
                  </tr>
                `).join("")}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  `;

  host.querySelector("#diag-refresh-btn").addEventListener("click", () => renderDiagnosticsView(ctx));
  host.querySelector("#diag-clean-orphans").addEventListener("click", async () => {
    const res = await callApi("clean_orphans", []);
    ctx.applyState(res.state);
    showToast(`已清理 ${res.removed} 条孤儿残留记录`);
    renderDiagnosticsView(ctx);
  });

  host.onclick = async (e) => {
    const delBtn = e.target.closest("button[data-diag-del]");
    if (delBtn) {
      const mk = delBtn.dataset.diagDel;
      openModal({
        title: `删除副本「${delBtn.dataset.title}」？`,
        danger: true,
        confirmText: "确认删除",
        bodyHtml: `<p class="muted">将从磁盘永久删除该 VPK 文件，释放空间。</p>`,
        onConfirm: async () => {
          const res = await callApi("delete_mods", [[mk]]);
          ctx.applyState(res.state);
          showToast("已删除文件");
          renderDiagnosticsView(ctx);
        },
      });
      return;
    }

    const togBtn = e.target.closest("button[data-diag-toggle]");
    if (togBtn) {
      await ctx.toggleMods([togBtn.dataset.diagToggle], togBtn.dataset.next === "true");
      renderDiagnosticsView(ctx);
      return;
    }

    const locBtn = e.target.closest("button[data-diag-loc]");
    if (locBtn) {
      callApi("open_mod_location", [locBtn.dataset.diagLoc]).catch((err) => showToast(err.message, "error"));
    }
  };
}
