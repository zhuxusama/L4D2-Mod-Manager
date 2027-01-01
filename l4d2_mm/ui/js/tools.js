/**
 * Workshop Hub (Collection Browser & Direct Installer, Metadata Sync & Delisted Audit,
 * Friend Co-op List Diff) + Health Diagnostics View.
 */

import { callApi, esc, formatBytes, formatCount, formatTime, openModal, renderSteamBBCode, setLoading, showToast } from "./api.js";
import { getCategoryLabel } from "./mods.js";

const wsUi = {
  tab: "collection", // "collection" | "manage" | "coop"
  collection: null,
  parentStack: [], // stack of {collection_id, title} for drilling into nested sub-collections
  search: "",
  tagFilter: "all",
  statusFilter: "all", // "all" | "missing" | "installed"
  sortBy: "order", // "order" | "subs" | "size_asc" | "size_desc" | "updated"
  showAllTags: false,
  pageLimit: 48,
  selectedIds: new Set(),
  keepDisabledOnInstall: true,
  lookupItem: null,
  friendDiff: null,
  shareBundle: null,
  dlStatus: null,
  dlPollTimer: null,
};

let lastDiag = null;

// =========================================================================
// View: Workshop Hub (3 spacious tabs)
// =========================================================================
export function renderWorkshopView(ctx) {
  const host = document.getElementById("view-workshop");
  const wsMods = (ctx.state.mods || []).filter((m) => m.workshop_id);
  const removedCount = wsMods.filter((m) => m.ws_status === "removed" || m.ws_status === "banned").length;

  // Keep collection items' installed status in sync with latest app state
  if (wsUi.collection) {
    const byWs = new Map((ctx.state.mods || []).filter((m) => m.workshop_id).map((m) => [m.workshop_id, m]));
    let inst = 0;
    for (const it of wsUi.collection.items || []) {
      const loc = byWs.get(it.workshop_id);
      it.installed = Boolean(loc);
      it.enabled = loc ? loc.enabled : false;
      it.mod_key = loc ? loc.mod_key : "";
      if (it.installed) inst += 1;
    }
    wsUi.collection.installed_count = inst;
    wsUi.collection.missing_count = (wsUi.collection.items || []).length - inst;
  }

  host.innerHTML = `
    <div class="toolbar">
      <div class="toolbar-left" style="flex-wrap:wrap;">
        <div class="segmented">
          <button class="seg-btn ${wsUi.tab === "collection" ? "active" : ""}" data-wstab="collection">📚 合集选装商城</button>
          <button class="seg-btn ${wsUi.tab === "manage" ? "active" : ""}" data-wstab="manage">
            🌐 同步 / 速查 ${removedCount > 0 ? `<span class="pill pill-warn" style="margin-left:4px;">${removedCount} 绝版</span>` : ""}
          </button>
          <button class="seg-btn ${wsUi.tab === "coop" ? "active" : ""}" data-wstab="coop">🤝 开黑好友对齐</button>
        </div>
      </div>
      <div class="toolbar-right">
        <button id="ws-open-steam-hub" class="btn btn-blue btn-sm">🎮 在 Steam 打开 L4D2 工坊</button>
      </div>
    </div>

    <div id="ws-tab-host" class="ws-tab-host"></div>
  `;

  host.querySelectorAll("button[data-wstab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      wsUi.tab = btn.dataset.wstab;
      renderWorkshopView(ctx);
    });
  });

  host.querySelector("#ws-open-steam-hub").addEventListener("click", () => {
    callApi("open_url", ["steam://url/SteamWorkshopPage/550"]).catch((e) => showToast(e.message, "error"));
  });

  const body = host.querySelector("#ws-tab-host");
  if (wsUi.tab === "collection") {
    renderCollectionBrowserTab(ctx, body);
  } else if (wsUi.tab === "manage") {
    renderWorkshopManageTab(ctx, body);
  } else {
    renderCoopTab(ctx, body);
  }
}

// =========================================================================
// Tab 1: Interactive Collection Browser & Picker (Path A primary, Path B secondary)
// =========================================================================
function renderCollectionBrowserTab(ctx, host) {
  const recents = (ctx.state.settings && ctx.state.settings.recent_collections) || [];
  const col = wsUi.collection;

  host.innerHTML = `
    <div class="col-layout">
      <div id="col-scroll-area" class="page-scroll" style="padding-bottom:${wsUi.selectedIds.size > 0 ? "88px" : "24px"};">
        <!-- URL Input + Recent Bookmarks -->
        <div class="card" style="gap:10px;">
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
            <input id="ws-col-input" class="text-input" style="flex:1;min-width:260px;"
              value="${esc(col ? col.url : "")}"
              placeholder="粘贴 Steam 创意工坊合集链接或数字 ID（例如 https://steamcommunity.com/sharedfiles/filedetails/?id=2730680170）" />
            <button id="ws-col-fetch-btn" class="btn btn-primary">🔍 解析合集</button>
          </div>
          ${recents.length > 0 ? `
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              <span class="muted" style="font-size:11.5px;">最近浏览：</span>
              ${recents.map((r) => `
                <span class="recent-col-chip ${col && col.collection_id === r.collection_id ? "active" : ""}" data-load-col="${esc(r.collection_id)}">
                  <span title="${esc(r.title)}">${esc(r.title.slice(0, 26))}${r.title.length > 26 ? "…" : ""} (${r.item_count})</span>
                  <button class="recent-col-del" data-rm-col="${esc(r.collection_id)}" title="移除记录">✕</button>
                </span>
              `).join("")}
            </div>` : ""}
        </div>

        <!-- Live Download Queue Progress Banner -->
        <div id="dl-progress-host"></div>

        <!-- Collection Content -->
        <div id="col-content-host"></div>
      </div>

      <!-- Sticky Bottom Selection Action Bar -->
      <div id="col-selection-bar" class="col-selection-bar ${wsUi.selectedIds.size === 0 ? "hidden" : ""}"></div>
    </div>
  `;

  const input = host.querySelector("#ws-col-input");
  const loadCollection = async (urlOrId, { pushParent = false, mode = "incremental" } = {}) => {
    const val = String(urlOrId || "").trim();
    if (!val) return;
    if (pushParent && wsUi.collection) {
      wsUi.parentStack.push({
        collection_id: wsUi.collection.collection_id,
        title: wsUi.collection.title,
      });
    }
    const loadingMsg =
      mode === "cache"
        ? "正在读取本地合集缓存..."
        : mode === "full"
        ? "正在强制全量刷新合集所有项（更新订阅数/简介/下架状态）..."
        : "正在增量核对合集目录（已有项秒读缓存，仅拉取新增项）...";
    setLoading(true, loadingMsg);
    try {
      const data = await callApi("fetch_workshop_collection", [val, mode]);
      wsUi.collection = data;
      wsUi.search = "";
      wsUi.tagFilter = "all";
      wsUi.statusFilter = (data.sync_info && data.sync_info.added_count > 0) ? "new" : "all";
      wsUi.sortBy = "order";
      wsUi.pageLimit = 48;
      wsUi.showAllTags = false;
      wsUi.selectedIds.clear();
      if (data.recent_collections) {
        ctx.state.settings.recent_collections = data.recent_collections;
      }
      renderWorkshopView(ctx);
      const si = data.sync_info || {};
      if (si.mode === "cache") {
        showToast(`秒开本地缓存「${data.title}」（${data.item_count} 项，${si.elapsed_ms}ms），可点「增量刷新」核对新增`);
      } else if (si.added_count > 0 || si.dropped_count > 0) {
        showToast(
          `增量刷新完成（${si.elapsed_ms}ms）：🆕 新增 ${si.added_count} 项${si.dropped_count ? `，移除 ${si.dropped_count} 项` : ""}（缓存命中 ${si.hit_from_cache}）`
        );
      } else {
        showToast(
          `${si.mode === "full" ? "全量" : "增量"}同步「${data.title}」完成（${si.elapsed_ms}ms · 缓存命中 ${si.hit_from_cache} / 联网拉取 ${si.fetched_from_net}）`
        );
      }
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      setLoading(false);
    }
  };

  host.querySelector("#ws-col-fetch-btn").addEventListener("click", () => {
    wsUi.parentStack = [];
    loadCollection(input.value, { mode: "incremental" });
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      wsUi.parentStack = [];
      loadCollection(input.value, { mode: "incremental" });
    }
  });

  host.querySelectorAll(".recent-col-chip[data-load-col]").forEach((chip) => {
    chip.addEventListener("click", (e) => {
      const rmBtn = e.target.closest("button[data-rm-col]");
      if (rmBtn) {
        e.stopPropagation();
        callApi("remove_recent_collection", [rmBtn.dataset.rmCol])
          .then((list) => {
            ctx.state.settings.recent_collections = list;
            renderWorkshopView(ctx);
          })
          .catch(() => {});
        return;
      }
      wsUi.parentStack = [];
      // Instant local cache reopen; user can click "增量刷新" anytime to check for new additions
      loadCollection(chip.dataset.loadCol, { mode: "cache" });
    });
  });

  renderDownloadBanner(ctx, host.querySelector("#dl-progress-host"));
  renderCollectionBody(ctx, host.querySelector("#col-content-host"), loadCollection);
  renderSelectionBar(ctx, host.querySelector("#col-selection-bar"));

  if (wsUi.dlStatus && wsUi.dlStatus.running) {
    ensureDownloadPolling(ctx);
  }
}

function getFilteredCollectionItems() {
  const col = wsUi.collection;
  if (!col) return [];
  const q = wsUi.search.trim().toLowerCase();

  let list = (col.items || []).filter((it) => {
    if (wsUi.statusFilter === "missing" && it.installed) return false;
    if (wsUi.statusFilter === "installed" && !it.installed) return false;
    if (wsUi.statusFilter === "new" && !it.is_new) return false;
    if (wsUi.tagFilter !== "all" && !(it.tags || []).includes(wsUi.tagFilter)) return false;
    if (q) {
      const hay = `${it.title} ${it.workshop_id} ${(it.tags || []).join(" ")}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  if (wsUi.sortBy === "subs") {
    list.sort((a, b) => (b.subscriptions || 0) - (a.subscriptions || 0));
  } else if (wsUi.sortBy === "size_asc") {
    list.sort((a, b) => (a.file_size || 0) - (b.file_size || 0));
  } else if (wsUi.sortBy === "size_desc") {
    list.sort((a, b) => (b.file_size || 0) - (a.file_size || 0));
  } else if (wsUi.sortBy === "updated") {
    list.sort((a, b) => (b.updated_at || 0) - (a.updated_at || 0));
  } else {
    list.sort((a, b) => (a.order || 0) - (b.order || 0));
  }
  return list;
}

function renderCollectionBody(ctx, host, loadCollection) {
  const col = wsUi.collection;
  if (!col) {
    host.innerHTML = `
      <div class="card">
        <div class="empty-state">
          <div class="empty-icon">🛒</div>
          <div><strong>粘贴任意 L4D2 创意工坊合集链接即可自由逛选</strong></div>
          <div class="muted" style="max-width:520px;">
            支持上百项超大合集与嵌套子合集，自动过滤已下架死链、按角色/武器标签筛选、浏览高清封面，勾选心仪 Mod 后一键直下安装到本地（防 Steam 误删）或直唤 Steam 订阅。
          </div>
        </div>
      </div>
    `;
    return;
  }

  const filtered = getFilteredCollectionItems();
  const visible = filtered.slice(0, wsUi.pageLimit);
  const allTags = col.tags || [];
  const tagsShown = wsUi.showAllTags ? allTags : allTags.slice(0, 16);
  const subs = col.sub_collections || [];
  const parentTop = wsUi.parentStack.length > 0 ? wsUi.parentStack[wsUi.parentStack.length - 1] : null;
  const si = col.sync_info || {};
  const newItemCount = (col.items || []).filter((x) => x.is_new).length;

  host.innerHTML = `
    <!-- Collection Overview Header -->
    <div class="card col-header-card">
      <div style="display:flex;gap:14px;align-items:flex-start;justify-content:space-between;flex-wrap:wrap;">
        <div style="display:flex;gap:12px;align-items:center;min-width:0;flex:1;">
          ${col.preview_url ? `<img class="col-banner-thumb" src="${esc(col.preview_url)}" alt="" />` : ""}
          <div style="min-width:0;">
            ${parentTop ? `<button id="col-back-parent" class="btn btn-ghost btn-xs" style="margin-bottom:4px;">← 返回上级合集：${esc(parentTop.title)}</button>` : ""}
            <div style="font-size:15.5px;font-weight:700;">${esc(col.title)}</div>
            <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px;align-items:center;">
              <span class="pill pill-ws">可用 ${col.item_count} 项</span>
              <span class="pill pill-ok">本地已装 ${col.installed_count}</span>
              <span class="pill pill-cat">未装 ${col.missing_count}</span>
              ${newItemCount > 0 ? `<span class="pill pill-bundle">🆕 本次新增 ${newItemCount}</span>` : ""}
              ${col.removed_count > 0 ? `<span class="pill pill-warn">已屏蔽 ${col.removed_count} 死链</span>` : ""}
              ${si.cached_at ? `<span class="muted" style="font-size:11px;">· ${si.mode === "cache" ? "本地缓存" : si.mode === "full" ? "全量同步" : "增量同步"} (${si.elapsed_ms ?? 0}ms · ${formatTime(si.cached_at)})</span>` : ""}
            </div>
          </div>
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          <button id="col-inc-refresh" class="btn btn-primary btn-sm" title="只核对合集目录变化，已有项直接读本地缓存，秒查作者是否新增 Mod">↻ 增量刷新</button>
          <button id="col-full-refresh" class="btn btn-ghost btn-sm" title="强制重新拉取全合集所有项的最新订阅数、简介与下架状态">🔄 全量刷新</button>
          <button id="col-save-prof" class="btn btn-secondary btn-sm" ${col.installed_count === 0 ? "disabled" : ""}>💾 存为预设</button>
          <button id="col-open-steam" class="btn btn-blue btn-sm">🎮 Steam 打开</button>
          <button id="col-open-web" class="btn btn-ghost btn-sm">网页 ↗</button>
        </div>
      </div>

      ${subs.length > 0 ? `
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding-top:8px;border-top:1px solid var(--border);">
          <span class="muted" style="font-size:12px;font-weight:600;">📂 嵌套子合集 (${subs.length})：</span>
          ${subs.map((sc) => `
            <button class="btn btn-secondary btn-xs" data-subcol="${esc(sc.collection_id)}">📁 ${esc(sc.title)} ↗</button>
          `).join("")}
        </div>` : ""}
    </div>

    <!-- Filter & Tag Bar -->
    <div class="card" style="gap:10px;padding:12px 14px;">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;flex:1;">
          <input id="col-search-in" class="text-input" style="max-width:240px;height:30px;" value="${esc(wsUi.search)}" placeholder="合集内搜索标题 / ID..." />
          <div class="segmented">
            <button class="seg-btn ${wsUi.statusFilter === "all" ? "active" : ""}" data-cstat="all">全部 (${col.item_count})</button>
            <button class="seg-btn ${wsUi.statusFilter === "missing" ? "active" : ""}" data-cstat="missing">未安装 (${col.missing_count})</button>
            <button class="seg-btn ${wsUi.statusFilter === "installed" ? "active" : ""}" data-cstat="installed">已安装 (${col.installed_count})</button>
            ${newItemCount > 0 ? `<button class="seg-btn ${wsUi.statusFilter === "new" ? "active" : ""}" data-cstat="new">🆕 新增 (${newItemCount})</button>` : ""}
          </div>
          <select id="col-sort-sel" class="select-input">
            <option value="order" ${wsUi.sortBy === "order" ? "selected" : ""}>合集原顺序</option>
            <option value="subs" ${wsUi.sortBy === "subs" ? "selected" : ""}>按订阅数高 → 低</option>
            <option value="size_asc" ${wsUi.sortBy === "size_asc" ? "selected" : ""}>按体积小 → 大</option>
            <option value="size_desc" ${wsUi.sortBy === "size_desc" ? "selected" : ""}>按体积大 → 小</option>
            <option value="updated" ${wsUi.sortBy === "updated" ? "selected" : ""}>按最近更新</option>
          </select>
        </div>
        <div style="display:flex;align-items:center;gap:6px;">
          <span class="muted" style="font-size:12px;">匹配 ${filtered.length} 项</span>
          <button id="col-select-page" class="btn btn-ghost btn-xs" title="勾选当前显示的全部未安装项">全选本页未装</button>
        </div>
      </div>

      ${allTags.length > 0 ? `
        <div class="col-tag-strip">
          <button class="slot-tab-pill ${wsUi.tagFilter === "all" ? "active" : ""}" data-ctag="all">全部 (${col.item_count})</button>
          ${tagsShown.map((t) => `
            <button class="slot-tab-pill ${wsUi.tagFilter === t.name ? "active" : ""}" data-ctag="${esc(t.name)}">${esc(t.name)} (${t.count})</button>
          `).join("")}
          ${allTags.length > 16 ? `
            <button id="col-toggle-tags" class="btn btn-ghost btn-xs">${wsUi.showAllTags ? "收起标签 ▲" : `展开全部 ${allTags.length} 个标签 ▾`}</button>` : ""}
        </div>` : ""}
    </div>

    <!-- Visual Cards Grid -->
    ${visible.length === 0
      ? `<div class="card"><div class="empty-state"><div class="empty-icon">🔍</div><div>当前筛选条件下没有匹配的 Mod</div></div></div>`
      : `<div id="col-cards-grid" class="col-cards-grid">${visible.map((it) => renderCollectionCard(it)).join("")}</div>`}

    ${filtered.length > visible.length ? `
      <div style="display:flex;justify-content:center;gap:10px;padding:6px 0;">
        <button id="col-load-more" class="btn btn-secondary">加载更多（剩余 ${filtered.length - visible.length} 项）</button>
        <button id="col-load-all" class="btn btn-ghost">全部显示</button>
      </div>` : ""}
  `;

  // Bind header buttons
  const backBtn = host.querySelector("#col-back-parent");
  if (backBtn) {
    backBtn.addEventListener("click", () => {
      const prev = wsUi.parentStack.pop();
      if (prev) loadCollection(prev.collection_id, { pushParent: false, mode: "cache" });
    });
  }
  host.querySelector("#col-inc-refresh").addEventListener("click", () => {
    loadCollection(col.collection_id, { pushParent: false, mode: "incremental" });
  });
  host.querySelector("#col-full-refresh").addEventListener("click", () => {
    loadCollection(col.collection_id, { pushParent: false, mode: "full" });
  });
  host.querySelector("#col-open-steam").addEventListener("click", () => callApi("open_url", [col.steam_uri]));
  host.querySelector("#col-open-web").addEventListener("click", () => callApi("open_url", [col.url]));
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
  host.querySelectorAll("button[data-subcol]").forEach((btn) => {
    btn.addEventListener("click", () => loadCollection(btn.dataset.subcol, { pushParent: true }));
  });

  // Bind filters
  const sIn = host.querySelector("#col-search-in");
  sIn.addEventListener("input", (e) => {
    wsUi.search = e.target.value;
    wsUi.pageLimit = 48;
    renderCollectionBody(ctx, host, loadCollection);
    const nxt = document.getElementById("col-search-in");
    if (nxt) {
      nxt.focus();
      nxt.setSelectionRange(nxt.value.length, nxt.value.length);
    }
  });

  host.querySelectorAll("button[data-cstat]").forEach((btn) => {
    btn.addEventListener("click", () => {
      wsUi.statusFilter = btn.dataset.cstat;
      wsUi.pageLimit = 48;
      renderCollectionBody(ctx, host, loadCollection);
    });
  });

  host.querySelector("#col-sort-sel").addEventListener("change", (e) => {
    wsUi.sortBy = e.target.value;
    renderCollectionBody(ctx, host, loadCollection);
  });

  host.querySelectorAll("button[data-ctag]").forEach((btn) => {
    btn.addEventListener("click", () => {
      wsUi.tagFilter = btn.dataset.ctag;
      wsUi.pageLimit = 48;
      renderCollectionBody(ctx, host, loadCollection);
    });
  });

  const togTags = host.querySelector("#col-toggle-tags");
  if (togTags) {
    togTags.addEventListener("click", () => {
      wsUi.showAllTags = !wsUi.showAllTags;
      renderCollectionBody(ctx, host, loadCollection);
    });
  }

  host.querySelector("#col-select-page").addEventListener("click", () => {
    const missingVisible = visible.filter((it) => !it.installed);
    const allSel = missingVisible.length > 0 && missingVisible.every((it) => wsUi.selectedIds.has(it.workshop_id));
    for (const it of missingVisible) {
      if (allSel) wsUi.selectedIds.delete(it.workshop_id);
      else wsUi.selectedIds.add(it.workshop_id);
    }
    renderCollectionBody(ctx, host, loadCollection);
    renderSelectionBar(ctx, document.getElementById("col-selection-bar"));
  });

  const moreBtn = host.querySelector("#col-load-more");
  if (moreBtn) {
    moreBtn.addEventListener("click", () => {
      wsUi.pageLimit += 48;
      renderCollectionBody(ctx, host, loadCollection);
    });
  }
  const allBtn = host.querySelector("#col-load-all");
  if (allBtn) {
    allBtn.addEventListener("click", () => {
      wsUi.pageLimit = filtered.length;
      renderCollectionBody(ctx, host, loadCollection);
    });
  }

  // Card interactions (select / preview modal / direct download / Steam)
  const grid = host.querySelector("#col-cards-grid");
  if (grid) {
    grid.addEventListener("click", (e) => {
      const steamBtn = e.target.closest("button[data-csteam]");
      if (steamBtn) {
        e.stopPropagation();
        callApi("open_url", [steamBtn.dataset.csteam]).catch((err) => showToast(err.message, "error"));
        return;
      }

      const detailBtn = e.target.closest("button[data-cdetail]");
      if (detailBtn) {
        e.stopPropagation();
        const item = (col.items || []).find((x) => x.workshop_id === detailBtn.dataset.cdetail);
        if (item) openCollectionItemModal(ctx, item);
        return;
      }

      const quickDlBtn = e.target.closest("button[data-cdl]");
      if (quickDlBtn) {
        e.stopPropagation();
        const item = (col.items || []).find((x) => x.workshop_id === quickDlBtn.dataset.cdl);
        if (item) startDownloadBatch(ctx, [item]);
        return;
      }

      const card = e.target.closest(".col-item-card[data-wid]");
      if (!card) return;
      const wid = card.dataset.wid;
      if (wsUi.selectedIds.has(wid)) wsUi.selectedIds.delete(wid);
      else wsUi.selectedIds.add(wid);
      card.classList.toggle("selected", wsUi.selectedIds.has(wid));
      const cb = card.querySelector(".card-check");
      if (cb) cb.checked = wsUi.selectedIds.has(wid);
      renderSelectionBar(ctx, document.getElementById("col-selection-bar"));
    });
  }
}

function renderCollectionCard(it) {
  const isSel = wsUi.selectedIds.has(it.workshop_id);
  const topTags = (it.tags || []).slice(0, 3);
  const thumb = it.preview_url
    ? `<img src="${esc(it.preview_url)}" loading="lazy" alt="" />`
    : `<div class="mod-thumb-fallback"><span>📦</span></div>`;

  return `
    <article class="col-item-card ${isSel ? "selected" : ""} ${it.installed ? "is-installed" : ""}" data-wid="${esc(it.workshop_id)}">
      <div class="mod-thumb-wrap">
        ${thumb}
        <input type="checkbox" class="card-check" ${isSel ? "checked" : ""} />
        <span class="col-size-pill">${formatBytes(it.file_size)}</span>
        <div class="card-badges-overlay">
          ${it.is_new ? `<span class="pill pill-bundle">🆕 新增</span>` : ""}
          ${it.installed ? `<span class="pill pill-ok">✓ 已安装</span>` : ""}
          ${topTags.map((t) => `<span class="pill pill-ws">${esc(t)}</span>`).join("")}
        </div>
      </div>
      <div class="mod-card-body">
        <div class="mod-title" title="${esc(it.title)}">${esc(it.title)}</div>
        <div class="ws-metrics-row" style="font-size:11px;">
          <span>👥 ${formatCount(it.subscriptions)}</span>
          <span>⭐ ${formatCount(it.favorited)}</span>
          <span class="muted mono" style="margin-left:auto;">#${esc(it.workshop_id)}</span>
        </div>
        <div style="display:flex;gap:5px;margin-top:auto;padding-top:6px;border-top:1px solid var(--border);">
          ${!it.installed && it.can_direct_download
            ? `<button class="btn btn-primary btn-xs" style="flex:1;" data-cdl="${esc(it.workshop_id)}" title="直接从 Steam 官方 CDN 下载安装到 addons/">⬇ 直下</button>`
            : `<span class="pill pill-ok" style="flex:1;justify-content:center;">本地已有</span>`}
          <button class="btn btn-secondary btn-xs" data-cdetail="${esc(it.workshop_id)}">详情</button>
          <button class="btn btn-blue btn-xs" data-csteam="${esc(it.steam_uri)}" title="在 Steam 客户端打开此页订阅">Steam</button>
        </div>
      </div>
    </article>
  `;
}

function openCollectionItemModal(ctx, it) {
  openModal({
    title: it.title,
    hideConfirm: true,
    bodyHtml: `
      <div style="display:flex;flex-direction:column;gap:10px;">
        ${it.preview_url ? `<img src="${esc(it.preview_url)}" style="width:100%;max-height:240px;object-fit:cover;border-radius:8px;border:1px solid var(--border);" alt="" />` : ""}
        <div class="ws-metrics-row">
          <span>ID: <b class="mono">${esc(it.workshop_id)}</b></span>
          <span>👥 订阅 <b>${formatCount(it.subscriptions)}</b></span>
          <span>⭐ 收藏 <b>${formatCount(it.favorited)}</b></span>
          <span>📦 体积 <b>${formatBytes(it.file_size)}</b></span>
          <span>🕒 <b>${formatTime(it.updated_at).slice(0, 10)}</b></span>
        </div>
        ${(it.tags || []).length ? `<div style="display:flex;gap:4px;flex-wrap:wrap;">${it.tags.map((t) => `<span class="pill pill-cat">${esc(t)}</span>`).join("")}</div>` : ""}
        ${it.description ? `<div class="bb-desc-box" style="max-height:200px;">${renderSteamBBCode(it.description)}</div>` : `<div class="muted">作者未填写简介</div>`}
        <div style="display:flex;gap:8px;flex-wrap:wrap;padding-top:4px;">
          ${it.can_direct_download ? `<button id="m-col-dl" class="btn btn-primary btn-sm" style="flex:1;">⬇ 一键直下安装到本地 (${formatBytes(it.file_size)})</button>` : ""}
          <button id="m-col-steam" class="btn btn-blue btn-sm">🎮 在 Steam 打开订阅</button>
          <button id="m-col-web" class="btn btn-secondary btn-sm">🌐 网页</button>
        </div>
      </div>
    `,
  });

  const dialog = document.getElementById("modal-dialog");
  const dlBtn = dialog.querySelector("#m-col-dl");
  if (dlBtn) {
    dlBtn.addEventListener("click", () => {
      document.getElementById("modal-backdrop").classList.add("hidden");
      startDownloadBatch(ctx, [it]);
    });
  }
  dialog.querySelector("#m-col-steam").addEventListener("click", () => callApi("open_url", [it.steam_uri]));
  dialog.querySelector("#m-col-web").addEventListener("click", () => callApi("open_url", [it.url]));
}

function renderSelectionBar(ctx, bar) {
  if (!bar) return;
  const col = wsUi.collection;
  const count = wsUi.selectedIds.size;
  bar.classList.toggle("hidden", count === 0 || !col);
  const scrollArea = document.getElementById("col-scroll-area");
  if (scrollArea) {
    scrollArea.style.paddingBottom = count > 0 ? "88px" : "24px";
  }
  if (count === 0 || !col) return;

  const selectedItems = (col.items || []).filter((it) => wsUi.selectedIds.has(it.workshop_id));
  const totalBytes = selectedItems.reduce((acc, it) => acc + (it.file_size || 0), 0);

  bar.innerHTML = `
    <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;">
      <div>
        <strong style="font-size:13.5px;">已选 ${selectedItems.length} 个 Mod</strong>
        <span class="muted mono" style="margin-left:6px;">(${formatBytes(totalBytes)})</span>
      </div>
      <label style="display:flex;align-items:center;gap:6px;font-size:12px;cursor:pointer;" title="推荐勾选：下完先放衣柜不自动开启，避免多个同角色皮肤同时开启冲突">
        <input id="col-keep-disabled" type="checkbox" ${wsUi.keepDisabledOnInstall ? "checked" : ""} />
        下载后先不启用（去槽位衣柜换装，防冲突）
      </label>
    </div>
    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
      <button id="col-dl-selected" class="btn btn-primary btn-sm">⬇ 一键直下安装到本地 (${selectedItems.length})</button>
      <button id="col-steam-selected" class="btn btn-blue btn-sm" title="在 Steam 客户端依次打开所选工坊页手动点订阅">🎮 在 Steam 打开订阅</button>
      <button id="col-clear-sel" class="btn btn-ghost btn-sm">清空</button>
    </div>
  `;

  bar.querySelector("#col-keep-disabled").addEventListener("change", (e) => {
    wsUi.keepDisabledOnInstall = e.target.checked;
  });

  bar.querySelector("#col-dl-selected").addEventListener("click", () => {
    startDownloadBatch(ctx, selectedItems);
  });

  bar.querySelector("#col-steam-selected").addEventListener("click", async () => {
    const ids = selectedItems.map((x) => x.workshop_id);
    if (ids.length > 10) {
      openModal({
        title: `你选中了 ${ids.length} 个 Mod`,
        confirmText: "在 Steam 打开前 10 个",
        bodyHtml: `<p class="muted">一次同时唤起过多 Steam 页面会卡顿，本次将先在 Steam 客户端打开前 10 个。如果数量较多，更推荐直接使用绿色的<b>「⬇ 一键直下安装到本地」</b>！</p>`,
        onConfirm: async () => {
          const res = await callApi("open_steam_batch", [ids]);
          showToast(`已在 Steam 客户端打开 ${res.opened} 个页面`);
        },
      });
    } else {
      const res = await callApi("open_steam_batch", [ids]);
      showToast(`已在 Steam 客户端打开 ${res.opened} 个工坊页`);
    }
  });

  bar.querySelector("#col-clear-sel").addEventListener("click", () => {
    wsUi.selectedIds.clear();
    renderWorkshopView(ctx);
  });
}

async function startDownloadBatch(ctx, items) {
  try {
    const status = await callApi("start_workshop_download", [items, !wsUi.keepDisabledOnInstall]);
    wsUi.dlStatus = status;
    wsUi.selectedIds.clear();
    renderWorkshopView(ctx);
    ensureDownloadPolling(ctx);
    showToast(`开始下载 ${items.length} 个 Mod（保存至 addons/ws_*.vpk，Steam 不会误删）`);
  } catch (err) {
    showToast(err.message, "error");
  }
}

function ensureDownloadPolling(ctx) {
  if (wsUi.dlPollTimer) return;
  wsUi.dlPollTimer = setInterval(async () => {
    try {
      const st = await callApi("get_download_status", []);
      wsUi.dlStatus = st;
      const host = document.getElementById("dl-progress-host");
      if (host) renderDownloadBanner(ctx, host);
      if (!st.running) {
        clearInterval(wsUi.dlPollTimer);
        wsUi.dlPollTimer = null;
        if (st.state) {
          ctx.applyState(st.state);
        }
        const msg = st.cancelled
          ? `下载已取消（已完成 ${st.completed} 个）`
          : `下载完成：成功安装 ${st.completed} 个${st.failed ? `，失败 ${st.failed} 个` : ""}，已自动入库并归入槽位！`;
        showToast(msg, st.failed ? "warn" : "info");
      }
    } catch {
      clearInterval(wsUi.dlPollTimer);
      wsUi.dlPollTimer = null;
    }
  }, 450);
}

function renderDownloadBanner(ctx, host) {
  if (!host) return;
  const st = wsUi.dlStatus;
  if (!st || st.total === 0) {
    host.innerHTML = "";
    return;
  }

  const pct = st.total_bytes > 0 ? Math.min(100, Math.round((st.downloaded_bytes / st.total_bytes) * 100)) : 0;
  const elapsed = Math.max(0.5, (st.running ? Date.now() / 1000 : st.finished_at) - st.started_at);
  const speedBps = st.downloaded_bytes / elapsed;
  const activeNames = (st.items || []).filter((x) => x.status === "downloading").map((x) => x.title);

  host.innerHTML = `
    <div class="card dl-progress-card">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
        <div>
          <strong>
            ${st.running
              ? `⬇ 正在下载安装 (${st.completed}/${st.total}) · ${pct}%`
              : st.cancelled
              ? `⏹ 下载已取消（完成 ${st.completed}/${st.total}）`
              : `✅ 批量下载完成（成功 ${st.completed}/${st.total}${st.failed ? `，失败 ${st.failed}` : ""}）`}
          </strong>
          <div class="muted mono" style="font-size:11.5px;margin-top:2px;">
            ${formatBytes(st.downloaded_bytes)} / ${formatBytes(st.total_bytes)}
            ${st.running ? ` · ${formatBytes(speedBps)}/s` : ""}
            ${activeNames.length ? ` · 当前：${esc(activeNames.join(" / "))}` : ""}
          </div>
        </div>
        <div style="display:flex;gap:6px;">
          ${st.running
            ? `<button id="dl-cancel-btn" class="btn btn-danger btn-xs">✕ 取消下载</button>`
            : `<button id="dl-dismiss-btn" class="btn btn-ghost btn-xs">关闭进度条</button>`}
        </div>
      </div>

      <div class="progress-bar-track">
        <div class="progress-bar-fill" style="width:${pct}%;"></div>
      </div>

      <details ${st.failed > 0 ? "open" : ""}>
        <summary style="cursor:pointer;font-size:11.5px;color:var(--text-2);">查看下载队列明细 (${st.items.length})</summary>
        <div style="display:flex;flex-direction:column;gap:4px;margin-top:6px;max-height:150px;overflow:auto;">
          ${st.items.map((it) => {
            const badge =
              it.status === "done"
                ? `<span class="pill pill-ok">完成</span>`
                : it.status === "downloading"
                ? `<span class="pill pill-ws">下载中 ${formatBytes(it.bytes)}</span>`
                : it.status === "error"
                ? `<span class="pill pill-danger" title="${esc(it.error)}">失败: ${esc(it.error)}</span>`
                : it.status === "cancelled"
                ? `<span class="pill pill-warn">已取消</span>`
                : `<span class="pill pill-cat">排队中</span>`;
            return `
              <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;">
                <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(it.title)}</span>
                ${badge}
              </div>`;
          }).join("")}
        </div>
      </details>
    </div>
  `;

  const cancelBtn = host.querySelector("#dl-cancel-btn");
  if (cancelBtn) {
    cancelBtn.addEventListener("click", () => {
      callApi("cancel_workshop_download", []).catch(() => {});
    });
  }
  const dismissBtn = host.querySelector("#dl-dismiss-btn");
  if (dismissBtn) {
    dismissBtn.addEventListener("click", () => {
      wsUi.dlStatus = null;
      host.innerHTML = "";
    });
  }
}

// =========================================================================
// Tab 2: Workshop Sync, Single Item Lookup & Delisted Gems
// =========================================================================
function renderWorkshopManageTab(ctx, host) {
  const wsMods = (ctx.state.mods || []).filter((m) => m.workshop_id);
  const syncedCount = wsMods.filter((m) => m.ws_fetched_at > 0).length;
  const removedMods = wsMods.filter((m) => m.ws_status === "removed" || m.ws_status === "banned");

  host.innerHTML = `
    <div class="page-scroll">
      <div class="card">
        <div class="card-header" style="flex-wrap:wrap;">
          <div>
            <div class="card-title">🌐 批量同步 Steam 创意工坊信息</div>
            <div class="muted" style="margin-top:2px;">
              本地共识别工坊 Mod <b>${wsMods.length}</b> 个（已连工坊 ${syncedCount} 个${removedMods.length ? `，其中 <b>${removedMods.length}</b> 个已下架绝版` : ""}）。新订阅的 Mod 启动时会自动静默同步。
            </div>
          </div>
          <div style="display:flex;gap:8px;">
            <button id="ws-sync-missing-btn" class="btn btn-secondary btn-sm" ${wsMods.length === 0 ? "disabled" : ""}>补全未同步</button>
            <button id="ws-sync-all-btn" class="btn btn-primary btn-sm" ${wsMods.length === 0 ? "disabled" : ""}>↻ 强制全量刷新</button>
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-title">🔍 单品工坊链接 / ID 速查（支持直接下载安装或直唤 Steam）</div>
        <div style="display:flex;gap:8px;">
          <input id="ws-lookup-input" class="text-input" placeholder="粘贴任意单个创意工坊链接或数字 ID（如 1773537897）" />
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
    </div>
  `;

  host.querySelector("#ws-sync-missing-btn").addEventListener("click", () => ctx.syncAllWorkshopNames(false));
  host.querySelector("#ws-sync-all-btn").addEventListener("click", () => ctx.syncAllWorkshopNames(true));

  host.querySelector("#ws-lookup-btn").addEventListener("click", async () => {
    const val = host.querySelector("#ws-lookup-input").value.trim();
    if (!val) return;
    setLoading(true, "正在查询 Steam 创意工坊...");
    try {
      wsUi.lookupItem = await callApi("lookup_workshop_item", [val]);
      renderLookupResult(ctx, host.querySelector("#ws-lookup-result"));
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      setLoading(false);
    }
  });
  if (wsUi.lookupItem) renderLookupResult(ctx, host.querySelector("#ws-lookup-result"));

  host.querySelectorAll("button[data-ws-loc]").forEach((btn) => {
    btn.addEventListener("click", () => {
      callApi("open_mod_location", [btn.dataset.wsLoc]).catch((e) => showToast(e.message, "error"));
    });
  });
}

function renderLookupResult(ctx, host) {
  const it = wsUi.lookupItem;
  if (!it) return;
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
          ${it.ws_file_url ? `<button id="lk-dl-now" class="btn btn-primary btn-xs">⬇ 一键直下安装到本地</button>` : ""}
          <button id="lk-open-steam" class="btn btn-blue btn-xs">🎮 在 Steam 客户端打开 / 订阅</button>
          <button id="lk-open-web" class="btn btn-secondary btn-xs">🌐 浏览器打开</button>
        </div>
      </div>
    </div>
  `;
  const dlBtn = host.querySelector("#lk-dl-now");
  if (dlBtn) {
    dlBtn.addEventListener("click", () => {
      wsUi.tab = "collection";
      startDownloadBatch(ctx, [it]);
    });
  }
  host.querySelector("#lk-open-steam").addEventListener("click", () => callApi("open_url", [it.steam_uri]));
  host.querySelector("#lk-open-web").addEventListener("click", () => callApi("open_url", [it.web_url]));
}

// =========================================================================
// Tab 3: Co-op Friend List Share & Diff
// =========================================================================
function renderCoopTab(ctx, host) {
  host.innerHTML = `
    <div class="page-scroll">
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

  host.querySelector("#coop-gen-btn").addEventListener("click", async () => {
    try {
      wsUi.shareBundle = await callApi("export_friend_share", []);
      renderShareExport(host.querySelector("#coop-export-box"));
    } catch (err) {
      showToast(err.message, "error");
    }
  });
  if (wsUi.shareBundle) renderShareExport(host.querySelector("#coop-export-box"));

  host.querySelector("#coop-diff-btn").addEventListener("click", async () => {
    const raw = host.querySelector("#coop-import-input").value.trim();
    if (!raw) return;
    try {
      wsUi.friendDiff = await callApi("diff_friend_share", [raw]);
      renderFriendDiff(ctx, host.querySelector("#coop-diff-box"));
    } catch (err) {
      showToast(err.message, "error");
    }
  });
  if (wsUi.friendDiff) renderFriendDiff(ctx, host.querySelector("#coop-diff-box"));
}

function renderShareExport(host) {
  const b = wsUi.shareBundle;
  if (!b) return;
  host.innerHTML = `
    <div style="display:flex;flex-direction:column;gap:8px;">
      <div class="field-group">
        <label class="field-label">紧凑分享码（共 ${esc(b.count)} 项）</label>
        <div style="display:flex;gap:6px;">
          <input class="text-input mono" readonly value="${esc(b.share_code)}" />
          <button id="copy-code-btn" class="btn btn-secondary btn-sm">复制</button>
        </div>
      </div>
      <div class="field-group">
        <label class="field-label">可读 Markdown 清单（带创意工坊直链）</label>
        <textarea class="textarea-input mono" readonly style="min-height:110px;">${esc(b.markdown)}</textarea>
        <button id="copy-md-btn" class="btn btn-ghost btn-xs" style="align-self:flex-start;">复制 Markdown</button>
      </div>
    </div>
  `;
  host.querySelector("#copy-code-btn").addEventListener("click", async () => {
    await navigator.clipboard.writeText(b.share_code);
    showToast("分享码已复制到剪贴板");
  });
  host.querySelector("#copy-md-btn").addEventListener("click", async () => {
    await navigator.clipboard.writeText(b.markdown);
    showToast("Markdown 清单已复制到剪贴板");
  });
}

function renderFriendDiff(ctx, host) {
  const d = wsUi.friendDiff;
  if (!d) return;
  const missingWithWs = (d.missing_local || []).filter((x) => x.workshop_id);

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
        ${missingWithWs.length > 0 ? `<button id="align-dl-missing" class="btn btn-blue btn-xs">⬇ 一键直下补齐缺失项 (${missingWithWs.length})</button>` : ""}
        ${d.matched_order.length > 0 ? `<button id="align-exact-btn" class="btn btn-secondary btn-xs">精确对齐好友清单（关掉多余项）</button>` : ""}
      </div>
      ${d.missing_local.length > 0 ? `
        <div style="max-height:190px;overflow:auto;background:var(--bg-0);border:1px solid var(--border);border-radius:7px;padding:8px;">
          <div style="font-weight:600;margin-bottom:6px;color:var(--warn);">你本地缺失的 Mod：</div>
          ${d.missing_local.map((it) => `
            <div style="display:flex;justify-content:space-between;align-items:center;padding:3px 0;gap:8px;">
              <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(it.title)}</span>
              ${it.workshop_id ? `<button class="btn btn-blue btn-xs" data-open-url="steam://url/CommunityFilePage/${esc(it.workshop_id)}">🎮 Steam 订阅</button>` : `<span class="muted">本地包</span>`}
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
  const dlMiss = host.querySelector("#align-dl-missing");
  if (dlMiss) {
    dlMiss.addEventListener("click", () => {
      wsUi.tab = "collection";
      startDownloadBatch(
        ctx,
        missingWithWs.map((x) => ({ workshop_id: x.workshop_id, title: x.title }))
      );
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

      <div class="card">
        <div class="card-header">
          <div class="card-title">🧹 addonlist.txt 孤儿残留条目 (${lastDiag.orphans.length})</div>
          <button id="diag-clean-orphans" class="btn btn-primary btn-sm" ${lastDiag.orphans.length === 0 ? "disabled" : ""}>一键清理残留</button>
        </div>
        ${lastDiag.orphans.length === 0
          ? `<div class="muted">干净！addonlist.txt 中没有指向已删除文件的失效条目。</div>`
          : `<div class="raw-code">${lastDiag.orphans.map((o) => `${o.raw_key} (${o.enabled ? "启用" : "禁用"})`).join("\n")}</div>`}
      </div>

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
