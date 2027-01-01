/**
 * Main Application Controller & State Store.
 */

import { callApi, esc, formatBytes, setLoading, showToast } from "./api.js";
import { renderConflictsView } from "./conflicts.js";
import { renderInspector } from "./inspector.js";
import { bindBatchToolbar, renderModsView } from "./mods.js";
import { renderProfilesView } from "./profiles.js";
import { renderSettingsView } from "./settings.js";
import { openSlotById, renderSlotsView, resetSlotDetail } from "./slots.js";
import { renderDiagnosticsView, renderWorkshopView } from "./tools.js";

const ctx = {
  activeView: "slots", // New default home: Slot Wall
  viewMode: "grid",
  theme: "dark",
  detectedInstallations: [],
  state: {
    mods: [],
    enabled_order: [],
    conflicts: { groups: [], pairs: [], conflicting_file_count: 0, conflicting_mod_count: 0, pair_count: 0, group_count: 0 },
    slots: [],
    slot_groups: [],
    profiles: [],
    categories: [],
    tags: [],
    settings: {},
    stats: { total: 0, enabled: 0, disabled: 0, total_bytes: 0, conflict_pairs: 0, conflict_groups: 0, numeric_ws_count: 0 },
    addonlist_locked: false,
    versus_active: false,
    game_running: false,
    configured: false,
  },
  filters: {
    search: "",
    status: "all",
    category: "all",
    subcategory: "all",
    source: "all",
    tag: "",
    sortBy: "priority",
  },
  selectedKeys: new Set(),
  lastFilteredKeys: [],
  inspectedKey: null,
  inspectorTab: "info",

  getMod(modKey) {
    return (this.state.mods || []).find((m) => m.mod_key === modKey) || null;
  },

  applyTheme(themeName) {
    const next = themeName === "light" ? "light" : "dark";
    this.theme = next;
    document.documentElement.dataset.theme = next;
    const btn = document.getElementById("btn-theme-toggle");
    if (btn) {
      btn.textContent = next === "light" ? "☀️" : "🌙";
      btn.title = next === "light" ? "当前浅色模式（点击切深色）" : "当前深色模式（点击切浅色）";
    }
  },

  applyState(nextState) {
    if (!nextState) return;
    this.state = nextState;
    if (nextState.settings) {
      if (nextState.settings.view_mode) this.viewMode = nextState.settings.view_mode;
      if (nextState.settings.theme) this.applyTheme(nextState.settings.theme);
    }
    renderChrome();
    renderCurrentView();
    if (this.inspectedKey) {
      if (this.getMod(this.inspectedKey)) renderInspector(this);
      else this.closeInspector();
    }
  },

  openInspector(modKey) {
    this.inspectedKey = modKey;
    if (this.activeView === "mods") renderModsView(this);
    renderInspector(this);
  },

  closeInspector() {
    this.inspectedKey = null;
    renderInspector(this);
    if (this.activeView === "mods") renderModsView(this);
  },

  async toggleMods(modKeys, enabled) {
    setLoading(true, enabled ? "正在启用 Mod..." : "正在禁用 Mod...");
    try {
      const st = await callApi("set_mods_enabled", [modKeys, enabled, true]);
      this.applyState(st);
    } catch (err) {
      showToast(err.message, "error");
      renderCurrentView();
    } finally {
      setLoading(false);
    }
  },

  async updateMeta(modKey, patch) {
    try {
      const st = await callApi("update_mod_meta", [modKey, patch]);
      this.applyState(st);
    } catch (err) {
      showToast(err.message, "error");
    }
  },

  async batchMeta(modKeys, patch) {
    setLoading(true, "正在批量更新元数据...");
    try {
      const st = await callApi("batch_update_meta", [modKeys, patch]);
      this.applyState(st);
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      setLoading(false);
    }
  },

  async toggleAddonlistLock(locked) {
    try {
      const st = await callApi("set_addonlist_lock", [locked]);
      this.applyState(st);
      showToast(locked ? "🔒 已锁定 addonlist.txt（防游戏启动重置顺序）" : "🔓 已解除只读锁定");
    } catch (err) {
      showToast(err.message, "error");
    }
  },

  async toggleVersusMode(enable) {
    setLoading(true, enable ? "正在快照并切换对抗纯净模式..." : "正在恢复对抗前的 Mod 配置...");
    try {
      const st = await callApi("toggle_versus_mode", [enable]);
      this.applyState(st);
      showToast(enable ? "🛡 已进入对抗纯净模式" : "↩ 已恢复对抗前的全部 Mod 及顺序");
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      setLoading(false);
    }
  },

  async syncAllWorkshopNames(forceAll = false) {
    setLoading(true, forceAll ? "正在强制全量刷新 Steam 创意工坊信息..." : "正在从 Steam 创意工坊批量拉取标题与简介...");
    try {
      const res = await callApi("sync_workshop", [null, true, !forceAll]);
      this.applyState(res.state);
      const rm = res.removed ? `（另有 ${res.removed} 个已下架绝版）` : "";
      showToast(`工坊同步完成：更新 ${res.synced} 个 Mod${rm}`);
    } catch (err) {
      showToast(`同步失败：${err.message}`, "error");
    } finally {
      setLoading(false);
    }
  },
};

function switchView(viewName, { keepSlot = false } = {}) {
  ctx.activeView = viewName;
  if (viewName === "slots" && !keepSlot) {
    resetSlotDetail();
  }
  document.querySelectorAll(".nav-item[data-view]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.view === viewName);
  });
  document.querySelectorAll(".view-panel").forEach((panel) => {
    panel.classList.toggle("active", panel.id === `view-${viewName}`);
  });
  document.getElementById("sidebar-filters").classList.toggle("hidden", viewName !== "mods");
  document.getElementById("sidebar-quick-slots").classList.toggle("hidden", viewName === "mods");

  if (viewName !== "mods" && viewName !== "slots" && viewName !== "conflicts") {
    ctx.closeInspector();
  }
  renderCurrentView();
}

function renderCurrentView() {
  if (ctx.activeView === "slots") renderSlotsView(ctx);
  else if (ctx.activeView === "mods") renderModsView(ctx);
  else if (ctx.activeView === "conflicts") renderConflictsView(ctx);
  else if (ctx.activeView === "profiles") renderProfilesView(ctx);
  else if (ctx.activeView === "workshop") renderWorkshopView(ctx);
  else if (ctx.activeView === "diagnostics") renderDiagnosticsView(ctx);
  else if (ctx.activeView === "settings") renderSettingsView(ctx);
}

function renderChrome() {
  const s = ctx.state.stats || {};
  const slots = ctx.state.slots || [];
  const activeSlots = slots.filter((x) => x.total > 0);
  const conflictSlots = slots.filter((x) => x.has_conflict).length;

  const slotBadge = document.getElementById("nav-count-slots");
  slotBadge.textContent = String(activeSlots.length);
  slotBadge.className = `nav-badge ${conflictSlots > 0 ? "badge-danger" : ""}`;

  document.getElementById("nav-count-mods").textContent = `${s.enabled || 0}/${s.total || 0}`;

  const confBadge = document.getElementById("nav-count-conflicts");
  const cGroups = s.conflict_groups || 0;
  confBadge.textContent = String(cGroups);
  confBadge.className = `nav-badge ${cGroups > 0 ? "badge-danger" : "badge-muted"}`;

  document.getElementById("nav-count-profiles").textContent = String((ctx.state.profiles || []).length);

  // Setup banner
  document.getElementById("setup-banner").classList.toggle("hidden", Boolean(ctx.state.configured));

  // Game running status pill
  const gamePill = document.getElementById("game-status-pill");
  if (ctx.state.game_running) {
    gamePill.textContent = "⚠ 游戏运行中";
    gamePill.className = "status-pill status-danger";
  } else {
    gamePill.className = "status-pill hidden";
  }

  // Versus pill & button
  const vActive = Boolean(ctx.state.versus_active);
  document.getElementById("versus-status-pill").classList.toggle("hidden", !vActive);
  const vBtn = document.getElementById("btn-versus-toggle");
  vBtn.classList.toggle("active-versus", vActive);
  vBtn.textContent = vActive ? "↩ 恢复配置" : "🛡 对抗纯净";

  // Lock button
  const locked = Boolean(ctx.state.addonlist_locked);
  const lockBtn = document.getElementById("btn-lock-order");
  lockBtn.classList.toggle("active-lock", locked);
  document.getElementById("lock-order-icon").textContent = locked ? "🔒" : "🔓";
  document.getElementById("lock-order-label").textContent = locked ? "已锁顺序" : "未锁定";

  // Quick survivor/conflict slots in sidebar (when not in All Mods view)
  const quickHost = document.getElementById("quick-survivor-list");
  if (quickHost) {
    const survivors = slots.filter((x) => x.group === "survivors" || x.has_conflict);
    const seen = new Set();
    const uniq = [];
    for (const item of survivors) {
      if (!seen.has(item.id) && (item.group === "survivors" || item.has_conflict)) {
        seen.add(item.id);
        uniq.push(item);
      }
    }
    quickHost.innerHTML = uniq
      .map(
        (sl) => `
      <button class="cat-btn" data-quick-slot="${esc(sl.id)}">
        <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(sl.cn)}</span>
        <span class="cat-count ${sl.has_conflict ? "count-danger" : ""}">
          ${sl.has_conflict ? "⚡" : ""}<b>${sl.enabled}</b>/${sl.total}
        </span>
      </button>`
      )
      .join("");
  }

  // Category sidebar list (for All Mods view)
  const catHost = document.getElementById("category-list");
  const cats = ctx.state.categories || [];
  catHost.innerHTML =
    `<button class="cat-btn ${ctx.filters.category === "all" ? "active" : ""}" data-cat="all">
       <span>全部分类</span>
       <span class="cat-count"><b>${s.enabled || 0}</b>/${s.total || 0}</span>
     </button>` +
    cats
      .filter((c) => c.total > 0 || c.id === ctx.filters.category)
      .map(
        (c) => `
      <button class="cat-btn ${ctx.filters.category === c.id ? "active" : ""}" data-cat="${esc(c.id)}">
        <span>${esc(c.label)}</span>
        <span class="cat-count"><b>${c.enabled}</b>/${c.total}</span>
      </button>`
      )
      .join("");

  // Tag cloud
  const tags = ctx.state.tags || [];
  const tagsSec = document.getElementById("tags-section");
  tagsSec.classList.toggle("hidden", tags.length === 0);
  if (tags.length > 0) {
    document.getElementById("tag-cloud").innerHTML = tags
      .map(
        (t) =>
          `<button class="tag-chip ${ctx.filters.tag === t.name ? "active" : ""}" data-tag="${esc(t.name)}">#${esc(t.name)} (${t.count})</button>`
      )
      .join("");
  }

  // Footer summary
  const modeText = ctx.state.settings.disable_mode === "vault" ? "硬隔离模式" : "软开关模式";
  document.getElementById("sidebar-stats").textContent =
    `${s.enabled || 0} 启用 / ${s.total || 0} 总计 · ${formatBytes(s.total_bytes || 0)} · ${modeText}`;
}

async function runScan(force = false) {
  setLoading(true, force ? "正在全量重新解析所有 VPK..." : "正在增量扫描 Mod 目录...");
  try {
    const res = await callApi("scan_mods", [force]);
    ctx.applyState(res.state);
    const st = res.scan_stats;
    showToast(`扫描完成：共 ${st.total} 个（新解析 ${st.parsed} / 缓存命中 ${st.cached}，耗时 ${st.elapsed_ms}ms）`);
    autoSyncUnsyncedWorkshop(res.state);
  } catch (err) {
    showToast(err.message, "error");
  } finally {
    setLoading(false);
  }
}

let wsAutoSyncRunning = false;
function autoSyncUnsyncedWorkshop(state) {
  const unsynced = (state && state.stats && state.stats.unsynced_ws_count) || 0;
  if (unsynced <= 0 || wsAutoSyncRunning) return;
  wsAutoSyncRunning = true;
  callApi("sync_workshop", [null, true, true])
    .then((res) => {
      if (res && res.state) {
        ctx.applyState(res.state);
        if (res.synced > 0 || res.removed > 0) {
          const rm = res.removed ? `，${res.removed} 个已下架绝版` : "";
          showToast(`🌐 已自动同步 ${res.synced} 个 Steam 创意工坊标题与简介${rm}`);
        }
      }
    })
    .catch(() => {})
    .finally(() => {
      wsAutoSyncRunning = false;
    });
}

function isExternalFileDrag(e) {
  return Boolean(e.dataTransfer && Array.from(e.dataTransfer.types || []).includes("Files"));
}

function bindGlobalEvents() {
  // Navigation
  document.querySelectorAll(".nav-item[data-view]").forEach((btn) => {
    btn.addEventListener("click", () => switchView(btn.dataset.view));
  });
  document.getElementById("btn-go-settings").addEventListener("click", () => switchView("settings"));

  // Sidebar quick slot jump
  document.getElementById("quick-survivor-list").addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-quick-slot]");
    if (!btn) return;
    switchView("slots", { keepSlot: true });
    openSlotById(ctx, btn.dataset.quickSlot);
  });

  // Theme toggle
  document.getElementById("btn-theme-toggle").addEventListener("click", () => {
    const next = ctx.theme === "light" ? "dark" : "light";
    ctx.applyTheme(next);
    callApi("update_settings", [{ theme: next }]).catch(() => {});
  });

  // Topbar actions
  document.getElementById("btn-scan-mods").addEventListener("click", (e) => runScan(Boolean(e.shiftKey)));
  document.getElementById("btn-lock-order").addEventListener("click", () => {
    ctx.toggleAddonlistLock(!ctx.state.addonlist_locked);
  });
  document.getElementById("btn-versus-toggle").addEventListener("click", () => {
    ctx.toggleVersusMode(!ctx.state.versus_active);
  });
  document.getElementById("btn-launch-game").addEventListener("click", async () => {
    try {
      await callApi("launch_game", [""]);
      showToast("正在通过 Steam 启动 Left 4 Dead 2...");
    } catch (err) {
      showToast(err.message, "error");
    }
  });
  document.getElementById("btn-import-files").addEventListener("click", async () => {
    try {
      const res = await callApi("pick_and_import_files", []);
      if (res.cancelled) return;
      ctx.applyState(res.state);
      showToast(`导入成功 ${res.imported.length} 个 VPK${res.skipped.length ? `，跳过 ${res.skipped.length} 项` : ""}`);
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  // Search (works in both Slot Wall and All Mods!)
  const searchInput = document.getElementById("global-search");
  const clearBtn = document.getElementById("clear-search-btn");
  searchInput.addEventListener("input", () => {
    ctx.filters.search = searchInput.value;
    clearBtn.classList.toggle("hidden", !searchInput.value);
    if (ctx.activeView !== "slots" && ctx.activeView !== "mods") {
      switchView("mods");
    } else {
      renderCurrentView();
    }
  });
  clearBtn.addEventListener("click", () => {
    searchInput.value = "";
    ctx.filters.search = "";
    clearBtn.classList.add("hidden");
    renderCurrentView();
  });

  // Sidebar quick status filters
  document.querySelectorAll(".chip-filter[data-status]").forEach((btn) => {
    btn.addEventListener("click", () => {
      ctx.filters.status = btn.dataset.status;
      document.querySelectorAll(".chip-filter[data-status]").forEach((b) => b.classList.toggle("active", b === btn));
      renderModsView(ctx);
    });
  });

  // Sidebar categories & tags (delegated)
  document.getElementById("category-list").addEventListener("click", (e) => {
    const btn = e.target.closest(".cat-btn[data-cat]");
    if (!btn) return;
    ctx.filters.category = btn.dataset.cat;
    ctx.filters.subcategory = "all";
    renderChrome();
    renderModsView(ctx);
  });

  document.getElementById("tag-cloud").addEventListener("click", (e) => {
    const chip = e.target.closest(".tag-chip[data-tag]");
    if (!chip) return;
    const t = chip.dataset.tag;
    ctx.filters.tag = ctx.filters.tag === t ? "" : t;
    renderChrome();
    renderModsView(ctx);
  });

  // Toolbar filters
  document.getElementById("filter-source").addEventListener("change", (e) => {
    ctx.filters.source = e.target.value;
    renderModsView(ctx);
  });
  document.getElementById("filter-subcategory").addEventListener("change", (e) => {
    ctx.filters.subcategory = e.target.value;
    renderModsView(ctx);
  });
  document.getElementById("sort-by").addEventListener("change", (e) => {
    ctx.filters.sortBy = e.target.value;
    renderModsView(ctx);
  });

  document.getElementById("btn-view-grid").addEventListener("click", () => {
    ctx.viewMode = "grid";
    renderModsView(ctx);
    callApi("update_settings", [{ view_mode: "grid" }]).catch(() => {});
  });
  document.getElementById("btn-view-list").addEventListener("click", () => {
    ctx.viewMode = "list";
    renderModsView(ctx);
    callApi("update_settings", [{ view_mode: "list" }]).catch(() => {});
  });

  bindBatchToolbar(ctx);

  // Keyboard shortcuts
  window.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
      e.preventDefault();
      searchInput.focus();
      searchInput.select();
    } else if (e.key === "F5") {
      e.preventDefault();
      runScan(Boolean(e.shiftKey));
    } else if (e.key === "Escape") {
      const modal = document.getElementById("modal-backdrop");
      if (!modal.classList.contains("hidden")) {
        modal.classList.add("hidden");
      } else if (ctx.inspectedKey) {
        ctx.closeInspector();
      }
    }
  });

  // External OS file drag-and-drop overlay (pure JS dragover prevention — ZERO Python IPC!)
  let dragDepth = 0;
  const overlay = document.getElementById("drop-overlay");
  window.addEventListener("dragenter", (e) => {
    if (isExternalFileDrag(e)) {
      e.preventDefault();
      dragDepth += 1;
      overlay.classList.remove("hidden");
    }
  });
  window.addEventListener("dragover", (e) => {
    if (isExternalFileDrag(e)) {
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    }
  });
  window.addEventListener("dragleave", () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) overlay.classList.add("hidden");
  });
  window.addEventListener("drop", (e) => {
    if (isExternalFileDrag(e)) {
      e.preventDefault();
    }
    dragDepth = 0;
    overlay.classList.add("hidden");
  });

  // Native pywebview drop callback invoked by app.py
  window.__onNativeFileDrop = (res) => {
    dragDepth = 0;
    overlay.classList.add("hidden");
    if (!res || !res.ok) {
      showToast((res && res.error) || "拖放导入失败", "error");
      return;
    }
    const d = res.data;
    ctx.applyState(d.state);
    if (d.imported && d.imported.length > 0) {
      showToast(`已导入 ${d.imported.length} 个 VPK 并完成入库扫描`);
    } else if (d.skipped && d.skipped.length > 0) {
      showToast(`未能导入：${d.skipped[0].reason}`, "warn");
    }
  };
}

async function init() {
  bindGlobalEvents();
  setLoading(true, "正在初始化...");
  try {
    const boot = await callApi("bootstrap", []);
    document.getElementById("app-version").textContent = `v${boot.app_version}`;
    if (boot.settings && boot.settings.theme) {
      ctx.applyTheme(boot.settings.theme);
    }
    ctx.detectedInstallations = boot.detected_installations || [];

    if (boot.configured) {
      const scanRes = await callApi("scan_mods", [false]);
      ctx.applyState(scanRes.state);
      const st = scanRes.scan_stats;
      if (st.total > 0) {
        showToast(`已加载 ${st.total} 个 Mod（耗时 ${st.elapsed_ms}ms）`);
      }
      // Seamlessly fetch missing Steam Workshop titles/descriptions in background
      autoSyncUnsyncedWorkshop(scanRes.state);
    } else {
      const st = await callApi("get_full_state", []);
      ctx.applyState(st);
      switchView("settings");
    }
  } catch (err) {
    showToast(`初始化失败：${err.message}`, "error");
  } finally {
    setLoading(false);
  }
}

init();
