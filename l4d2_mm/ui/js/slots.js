/**
 * Slot Wall Home View (QAQM-style official L4D2 character/weapon/infected/system roster)
 * with Official Wiki Artwork, bold geometric system emblems, 1-click Wardrobe Exclusive
 * Equip mode, and custom slot creation.
 */

import { callApi, esc, formatBytes, openModal, setLoading, showToast } from "./api.js";
import { openConflictCompareModal } from "./inspector.js";

const uiState = {
  groupFilter: "all",
  onlyNonEmpty: true,
  sortBy: "conflict", // "conflict" | "count" | "official"
  activeSlotId: null,
  wardrobeOnlyConflict: false,
  exclusiveOverride: {}, // slotId -> boolean
  autoSyncAttempted: false,
};

const GROUP_TABS = [
  { id: "all", label: "全部" },
  { id: "survivors", label: "生还者" },
  { id: "weapons", label: "武器与近战" },
  { id: "items", label: "投掷医疗" },
  { id: "infected", label: "感染者" },
  { id: "system", label: "UI / 系统" },
  { id: "custom", label: "自定义" },
];

// Bold QAQM-style geometric emblem SVGs for System slots (UI, Sprays, Maps, Audio, etc.)
const SYS_EMBLEMS = {
  ui: `<svg viewBox="0 0 120 120" width="84" height="84" fill="none">
    <polygon points="60,8 106,34 106,86 60,112 14,86 14,34" fill="currentColor" fill-opacity="0.14" stroke="currentColor" stroke-width="6" stroke-linejoin="round"/>
    <text x="60" y="72" text-anchor="middle" font-size="38" font-weight="900" fill="currentColor" font-family="Segoe UI, sans-serif">UI</text>
  </svg>`,
  sprays: `<svg viewBox="0 0 120 120" width="82" height="82" fill="none">
    <circle cx="60" cy="60" r="46" fill="currentColor" fill-opacity="0.12" stroke="currentColor" stroke-width="5"/>
    <rect x="44" y="48" width="32" height="44" rx="6" fill="currentColor" fill-opacity="0.22" stroke="currentColor" stroke-width="4.5"/>
    <rect x="52" y="34" width="16" height="12" rx="3" fill="currentColor"/>
    <circle cx="82" cy="34" r="3.5" fill="currentColor"/><circle cx="91" cy="28" r="2.5" fill="currentColor"/><circle cx="92" cy="40" r="2.5" fill="currentColor"/>
  </svg>`,
  maps: `<svg viewBox="0 0 120 120" width="82" height="82" fill="none">
    <polygon points="16,32 45,20 75,32 104,20 104,88 75,100 45,88 16,100" fill="currentColor" fill-opacity="0.14" stroke="currentColor" stroke-width="5" stroke-linejoin="round"/>
    <line x1="45" y1="20" x2="45" y2="88" stroke="currentColor" stroke-width="4" stroke-dasharray="5 5"/>
    <line x1="75" y1="32" x2="75" y2="100" stroke="currentColor" stroke-width="4" stroke-dasharray="5 5"/>
    <circle cx="60" cy="54" r="9" fill="currentColor"/>
  </svg>`,
  audio: `<svg viewBox="0 0 120 120" width="82" height="82" fill="none">
    <circle cx="60" cy="60" r="46" fill="currentColor" fill-opacity="0.12" stroke="currentColor" stroke-width="5"/>
    <rect x="34" y="50" width="8" height="22" rx="4" fill="currentColor"/>
    <rect x="48" y="34" width="8" height="52" rx="4" fill="currentColor"/>
    <rect x="62" y="42" width="8" height="36" rx="4" fill="currentColor"/>
    <rect x="76" y="28" width="8" height="64" rx="4" fill="currentColor"/>
  </svg>`,
  textures: `<svg viewBox="0 0 120 120" width="82" height="82" fill="none">
    <rect x="20" y="20" width="80" height="80" rx="18" fill="currentColor" fill-opacity="0.13" stroke="currentColor" stroke-width="5"/>
    <path d="M60 32 L66 52 L86 58 L66 64 L60 84 L54 64 L34 58 L54 52 Z" fill="currentColor"/>
  </svg>`,
  scripts: `<svg viewBox="0 0 120 120" width="82" height="82" fill="none">
    <rect x="16" y="22" width="88" height="76" rx="14" fill="currentColor" fill-opacity="0.13" stroke="currentColor" stroke-width="5"/>
    <path d="M44 46 L30 60 L44 74" stroke="currentColor" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="M76 46 L90 60 L76 74" stroke="currentColor" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/>
    <line x1="66" y1="40" x2="54" y2="80" stroke="currentColor" stroke-width="5.5" stroke-linecap="round"/>
  </svg>`,
  props: `<svg viewBox="0 0 120 120" width="82" height="82" fill="none">
    <polygon points="60,16 102,38 102,82 60,104 18,82 18,38" fill="currentColor" fill-opacity="0.14" stroke="currentColor" stroke-width="5" stroke-linejoin="round"/>
    <polyline points="18,38 60,60 102,38" stroke="currentColor" stroke-width="5"/>
    <line x1="60" y1="60" x2="60" y2="104" stroke="currentColor" stroke-width="5"/>
  </svg>`,
  other: `<svg viewBox="0 0 120 120" width="82" height="82" fill="none">
    <circle cx="60" cy="60" r="44" fill="currentColor" fill-opacity="0.12" stroke="currentColor" stroke-width="5" stroke-dasharray="10 7"/>
    <circle cx="42" cy="60" r="6" fill="currentColor"/><circle cx="60" cy="60" r="6" fill="currentColor"/><circle cx="78" cy="60" r="6" fill="currentColor"/>
  </svg>`,
};

export function resetSlotDetail() {
  uiState.activeSlotId = null;
}

export function openSlotById(ctx, slotId) {
  uiState.activeSlotId = slotId;
  renderSlotsView(ctx);
}

export function renderSlotsView(ctx) {
  const host = document.getElementById("view-slots");
  if (!host) return;

  const slots = ctx.state.slots || [];

  // Auto-fetch official Wiki artwork once silently in background on fresh installs
  const missingIcons = (ctx.state.stats && ctx.state.stats.missing_official_icons) || 0;
  if (missingIcons > 0 && !uiState.autoSyncAttempted) {
    uiState.autoSyncAttempted = true;
    callApi("sync_slot_icons", [false])
      .then((res) => {
        if (res && res.downloaded > 0) {
          ctx.applyState(res.state);
          showToast(`已自动同步 ${res.downloaded} 张 L4D2 官方槽位图`);
        }
      })
      .catch(() => {});
  }

  if (uiState.activeSlotId) {
    const found = slots.find((s) => s.id === uiState.activeSlotId);
    if (found) {
      renderSlotWardrobe(ctx, host, found);
      return;
    }
    uiState.activeSlotId = null;
  }

  renderSlotWall(ctx, host, slots);
}

function renderSlotWall(ctx, host, slots) {
  const q = (ctx.filters.search || "").trim().toLowerCase();
  const stats = ctx.state.stats || {};
  const numericWs = stats.numeric_ws_count || 0;
  const missingIcons = stats.missing_official_icons || 0;
  const conflictSlotCount = slots.filter((s) => s.has_conflict).length;
  const coverMode = (ctx.state.settings && ctx.state.settings.slot_cover_mode) || "official";

  let filtered = slots.filter((s) => {
    if (uiState.groupFilter !== "all" && s.group !== uiState.groupFilter) return false;
    if (uiState.onlyNonEmpty && !s.is_custom && s.total === 0) return false;
    if (q) {
      const slotHay = `${s.name} ${s.cn} ${s.tag} ${s.id} ${s.active_title}`.toLowerCase();
      if (!slotHay.includes(q)) {
        const modMatch = (s.mod_keys || []).some((mk) => {
          const m = ctx.getMod(mk);
          if (!m) return false;
          return `${m.display_title} ${m.filename} ${m.workshop_id}`.toLowerCase().includes(q);
        });
        if (!modMatch) return false;
      }
    }
    return true;
  });

  if (uiState.sortBy === "conflict") {
    filtered.sort((a, b) => {
      if (a.has_conflict !== b.has_conflict) return a.has_conflict ? -1 : 1;
      if ((a.enabled > 0) !== (b.enabled > 0)) return a.enabled > 0 ? -1 : 1;
      return b.total - a.total;
    });
  } else if (uiState.sortBy === "count") {
    filtered.sort((a, b) => b.total - a.total || b.enabled - a.enabled);
  }

  const showAddCard = uiState.groupFilter === "all" || uiState.groupFilter === "custom";

  host.innerHTML = `
    <div class="page-scroll">
      <div class="slot-hero-header">
        <div>
          <div class="page-title" style="display:flex;align-items:center;gap:10px;">
            <span>角色与槽位一览</span>
            ${conflictSlotCount > 0
              ? `<span class="pill pill-danger">⚡ ${conflictSlotCount} 个槽位有撞衫冲突</span>`
              : `<span class="pill pill-ok">✓ 所有槽位状态整洁</span>`}
          </div>
          <div class="page-sub">
            显示 ${filtered.length} / ${slots.length} 个槽位 · 共 ${stats.total || 0} 个 Mod（已启用 ${stats.enabled || 0}）· 点进任意卡片即可单选换装
          </div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
          ${numericWs > 0
            ? `<button id="slot-sync-names-btn" class="btn btn-blue btn-sm" title="拉取 Steam 创意工坊正式标题，替换纯数字 ID">🌐 同步 ${numericWs} 个数字工坊名</button>`
            : ""}
          <button id="slot-sync-icons-btn" class="btn btn-secondary btn-sm" title="从 Left 4 Dead Wiki 拉取 58 张官方角色/特感/武器高清图（按住 Shift 强制刷新）">
            🖼 ${missingIcons > 0 ? `下载官图 (${missingIcons})` : "更新官图"}
          </button>
          <button id="slot-add-btn" class="btn btn-secondary btn-sm">＋ 新增槽位</button>
        </div>
      </div>

      <div class="slot-filter-bar">
        <div class="slot-group-pills">
          ${GROUP_TABS.map((t) => `
            <button class="slot-tab-pill ${uiState.groupFilter === t.id ? "active" : ""}" data-sgroup="${esc(t.id)}">${esc(t.label)}</button>
          `).join("")}
        </div>
        <div class="slot-filter-right">
          <div class="segmented" title="切换槽位卡片显示官方立绘还是当前穿戴 Mod 封面">
            <button class="seg-btn ${coverMode === "official" ? "active" : ""}" data-cmode="official">官图</button>
            <button class="seg-btn ${coverMode === "mod" ? "active" : ""}" data-cmode="mod">皮肤图</button>
          </div>
          <div class="segmented">
            <button class="seg-btn ${uiState.onlyNonEmpty ? "active" : ""}" data-nonempty="1">有内容</button>
            <button class="seg-btn ${!uiState.onlyNonEmpty ? "active" : ""}" data-nonempty="0">全部槽位</button>
          </div>
          <div class="segmented">
            <button class="seg-btn ${uiState.sortBy === "conflict" ? "active" : ""}" data-ssort="conflict">冲突优先</button>
            <button class="seg-btn ${uiState.sortBy === "count" ? "active" : ""}" data-ssort="count">数量</button>
            <button class="seg-btn ${uiState.sortBy === "official" ? "active" : ""}" data-ssort="official">官方序</button>
          </div>
        </div>
      </div>

      <div class="slot-wall-grid">
        ${showAddCard ? `
          <button id="slot-add-card" class="slot-card slot-add-card">
            <div class="slot-add-plus">＋</div>
            <div style="font-weight:700;font-size:13.5px;">新增槽位</div>
            <div class="muted" style="font-size:11.5px;">自定义分类墙卡片</div>
          </button>` : ""}
        ${filtered.map((s) => renderSlotCardHtml(s, coverMode)).join("")}
      </div>

      ${filtered.length === 0 && !showAddCard ? `
        <div class="empty-state">
          <div class="empty-icon">🎭</div>
          <div><strong>该分组下暂无已安装 Mod</strong></div>
          <div class="muted">点击上方「全部槽位」可查看该分组所有官方槽位</div>
        </div>` : ""}
    </div>
  `;

  // Bind controls
  host.querySelectorAll("button[data-sgroup]").forEach((btn) => {
    btn.addEventListener("click", () => {
      uiState.groupFilter = btn.dataset.sgroup;
      renderSlotsView(ctx);
    });
  });

  host.querySelectorAll("button[data-cmode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const next = btn.dataset.cmode;
      ctx.state.settings.slot_cover_mode = next;
      renderSlotsView(ctx);
      callApi("update_settings", [{ slot_cover_mode: next }]).catch(() => {});
    });
  });

  host.querySelectorAll("button[data-nonempty]").forEach((btn) => {
    btn.addEventListener("click", () => {
      uiState.onlyNonEmpty = btn.dataset.nonempty === "1";
      renderSlotsView(ctx);
    });
  });

  host.querySelectorAll("button[data-ssort]").forEach((btn) => {
    btn.addEventListener("click", () => {
      uiState.sortBy = btn.dataset.ssort;
      renderSlotsView(ctx);
    });
  });

  const syncBtn = host.querySelector("#slot-sync-names-btn");
  if (syncBtn) syncBtn.addEventListener("click", () => ctx.syncAllWorkshopNames());

  host.querySelector("#slot-sync-icons-btn").addEventListener("click", async (e) => {
    const force = Boolean(e.shiftKey);
    setLoading(true, force ? "正在从 L4D Wiki 重新下载全部官图..." : "正在从 L4D Wiki 下载缺失官图...");
    try {
      const res = await callApi("sync_slot_icons", [force]);
      ctx.applyState(res.state);
      const failCount = (res.failed || []).length;
      showToast(
        `官图同步完成：新下载 ${res.downloaded} 张，已有 ${res.skipped} 张${failCount ? `，失败 ${failCount} 张` : ""}`
      );
    } catch (err) {
      showToast(`官图下载失败：${err.message}`, "error");
    } finally {
      setLoading(false);
    }
  });

  const openAdd = () => openCreateSlotModal(ctx);
  host.querySelector("#slot-add-btn").addEventListener("click", openAdd);
  const addCard = host.querySelector("#slot-add-card");
  if (addCard) addCard.addEventListener("click", openAdd);

  host.querySelector(".slot-wall-grid").addEventListener("click", async (e) => {
    const delBtn = e.target.closest("button[data-del-slot]");
    if (delBtn) {
      e.stopPropagation();
      const sid = delBtn.dataset.delSlot;
      const sname = delBtn.dataset.slotName;
      openModal({
        title: `删除自定义槽位「${sname}」？`,
        danger: true,
        confirmText: "删除槽位",
        bodyHtml: `<p class="muted">仅移除该自定义分类卡片，不会删除任何 Mod 文件。</p>`,
        onConfirm: async () => {
          const st = await callApi("delete_custom_slot", [sid]);
          ctx.applyState(st);
          showToast(`已删除槽位「${sname}」`);
        },
      });
      return;
    }

    const card = e.target.closest(".slot-card[data-slot-id]");
    if (!card) return;
    uiState.activeSlotId = card.dataset.slotId;
    renderSlotsView(ctx);
  });
}

function renderSlotCardHtml(s, coverMode) {
  const countCls = s.has_conflict
    ? "slot-pill-conflict"
    : s.enabled > 0
    ? "slot-pill-active"
    : "slot-pill-idle";
  const countIcon = s.has_conflict ? "⚡" : "📦";

  let posterInner = "";
  let posterExtraCls = "";

  if (coverMode === "mod" && s.cover_url) {
    const dimmed = s.enabled === 0 && s.total > 0 ? "is-idle-cover" : "";
    posterInner = `<img src="${esc(s.cover_url)}" alt="" class="${dimmed}" />`;
  } else if (s.official_icon_url) {
    const isContain = s.fit === "contain";
    posterExtraCls = isContain ? "is-studio-contain" : "is-official-portrait";
    posterInner = `<img src="${esc(s.official_icon_url)}" alt="${esc(s.cn)}" class="${isContain ? "img-contain" : "img-cover-top"}" />`;
  } else if (s.sys_icon && SYS_EMBLEMS[s.sys_icon]) {
    posterInner = `
      <div class="slot-sys-emblem" style="--slot-color:${esc(s.color)};">
        ${SYS_EMBLEMS[s.sys_icon]}
      </div>
    `;
  } else if (s.cover_url) {
    const dimmed = s.enabled === 0 && s.total > 0 ? "is-idle-cover" : "";
    posterInner = `<img src="${esc(s.cover_url)}" loading="lazy" alt="" class="${dimmed}" />`;
  } else {
    const monogram = (s.name || s.cn || "?").slice(0, 8);
    posterInner = `
      <div class="slot-cover-placeholder" style="--slot-color:${esc(s.color)};">
        <div class="slot-monogram">${esc(monogram)}</div>
        <div class="slot-mono-sub">${esc(s.cn)}</div>
      </div>`;
  }

  const displayTitle = s.name === s.cn ? s.cn : `${s.cn} · ${s.name}`;
  const subText = s.has_conflict
    ? s.exclusive
      ? `${s.conflict_count || s.enabled} 个撞衫冲突（点击挑 1 个）`
      : `其中 ${s.conflict_count || s.enabled} 个存在文件冲突`
    : s.active_title
    ? s.active_title
    : s.total > 0
    ? "未启用皮肤"
    : "暂无 Mod";

  // Tiny equipped skin avatar dot in official mode so user sees BOTH character identity AND active skin!
  const miniSkinHtml =
    coverMode === "official" && s.active_thumb_url
      ? `<img class="slot-mini-skin" src="${esc(s.active_thumb_url)}" alt="" title="当前穿戴皮肤封面" />`
      : "";

  return `
    <article class="slot-card ${s.has_conflict ? "has-conflict" : ""} ${s.total === 0 ? "is-empty" : ""}" data-slot-id="${esc(s.id)}">
      <div class="slot-poster ${posterExtraCls}" style="--slot-color:${esc(s.color)};">
        ${posterInner}
        ${s.tag ? `<span class="slot-tag-badge">${esc(s.tag)}</span>` : ""}
        ${s.is_custom ? `<button class="slot-del-btn" data-del-slot="${esc(s.id)}" data-slot-name="${esc(s.cn)}" title="删除自定义槽位">✕</button>` : ""}
        <span class="slot-count-pill ${countCls}">${countIcon} ${s.enabled}/${s.total}</span>
      </div>
      <div class="slot-card-foot">
        <div class="slot-name" title="${esc(displayTitle)}">${esc(displayTitle)}</div>
        <div class="slot-sub-row">
          ${miniSkinHtml}
          <span class="slot-active-sub" title="${esc(subText)}">${esc(subText)}</span>
        </div>
      </div>
    </article>
  `;
}

function renderSlotWardrobe(ctx, host, slot) {
  const allMods = (slot.mod_keys || []).map((k) => ctx.getMod(k)).filter(Boolean);
  const exclusiveMode =
    uiState.exclusiveOverride[slot.id] !== undefined
      ? uiState.exclusiveOverride[slot.id]
      : Boolean(slot.exclusive);

  const mods = uiState.wardrobeOnlyConflict
    ? allMods.filter((m) => Boolean(m.conflict))
    : allMods;

  const displayTitle = slot.name === slot.cn ? slot.cn : `${slot.cn} (${slot.name})`;
  const cCount = slot.conflict_count || 0;

  host.innerHTML = `
    <div class="page-scroll">
      <div class="wardrobe-header">
        <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;">
          <button id="wardrobe-back" class="btn btn-secondary btn-sm">← 返回槽位一览</button>
          ${slot.official_icon_url
            ? `<img class="wardrobe-slot-avatar ${slot.fit === "contain" ? "img-contain" : "img-cover-top"}" src="${esc(slot.official_icon_url)}" alt="" />`
            : ""}
          <div>
            <div class="page-title" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <span>${esc(displayTitle)}</span>
              ${slot.has_conflict
                ? `<span class="pill pill-danger">⚡ 其中 ${cCount} 个存在真实文件冲突</span>`
                : `<span class="pill ${slot.enabled > 0 ? "pill-ok" : "pill-cat"}">已启用 ${slot.enabled} / 共 ${slot.total}（零冲突）</span>`}
            </div>
            <div class="page-sub">
              ${exclusiveMode
                ? "单选换装模式：点选任意卡片即自动启用它，并关掉本槽位其他 Mod（适合角色/武器皮肤）"
                : "多选共存模式：不改同一文件的 Mod 可安全同时启用；只有标「被覆盖 / 覆盖他人」的才存在真实文件重叠"}
            </div>
          </div>
        </div>

        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
          ${cCount > 0 ? `
            <label style="display:flex;align-items:center;gap:5px;font-size:12px;cursor:pointer;">
              <input id="wardrobe-only-conf" type="checkbox" ${uiState.wardrobeOnlyConflict ? "checked" : ""} />
              只看冲突项 (${cCount})
            </label>` : ""}
          <button id="wardrobe-pick-icon" class="btn btn-ghost btn-sm" title="为该槽位选择本地自定义封面图">🎨 换封面图</button>
          <div class="segmented">
            <button id="mode-excl" class="seg-btn ${exclusiveMode ? "active" : ""}">🔒 单选换装</button>
            <button id="mode-multi" class="seg-btn ${!exclusiveMode ? "active" : ""}">🔓 多选叠加</button>
          </div>
          ${slot.enabled > 0 ? `<button id="wardrobe-disable-all" class="btn btn-ghost btn-sm">全部卸下</button>` : ""}
        </div>
      </div>

      ${mods.length === 0
        ? `<div class="card"><div class="empty-state">
             <div class="empty-icon">👗</div>
             <div><strong>${uiState.wardrobeOnlyConflict ? "本槽位已没有冲突 Mod！" : `「${esc(displayTitle)}」还没有 Mod`}</strong></div>
             <div class="muted">${uiState.wardrobeOnlyConflict ? "取消勾选「只看冲突项」即可查看全部 Mod" : "直接把 .vpk 或 .zip 拖进窗口即可自动识别归入；也可以在「全部 Mod」右侧详情里手动把任意 Mod 归入此槽位"}</div>
           </div></div>`
        : `<div class="wardrobe-grid">
             ${mods.map((m) => renderWardrobeCard(ctx, m, slot, exclusiveMode)).join("")}
           </div>`}
    </div>
  `;

  host.querySelector("#wardrobe-back").addEventListener("click", () => {
    uiState.activeSlotId = null;
    uiState.wardrobeOnlyConflict = false;
    ctx.closeInspector();
    renderSlotsView(ctx);
  });

  const onlyConfCb = host.querySelector("#wardrobe-only-conf");
  if (onlyConfCb) {
    onlyConfCb.addEventListener("change", (e) => {
      uiState.wardrobeOnlyConflict = e.target.checked;
      renderSlotsView(ctx);
    });
  }

  host.querySelector("#wardrobe-pick-icon").addEventListener("click", async () => {
    try {
      const res = await callApi("pick_slot_icon", [slot.id]);
      if (!res.cancelled && res.state) {
        ctx.applyState(res.state);
        showToast("已更新该槽位自定义封面图");
      }
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  host.querySelector("#mode-excl").addEventListener("click", () => {
    uiState.exclusiveOverride[slot.id] = true;
    renderSlotsView(ctx);
  });
  host.querySelector("#mode-multi").addEventListener("click", () => {
    uiState.exclusiveOverride[slot.id] = false;
    renderSlotsView(ctx);
  });

  const disAll = host.querySelector("#wardrobe-disable-all");
  if (disAll) {
    disAll.addEventListener("click", () => ctx.toggleMods(slot.enabled_keys, false));
  }

  const grid = host.querySelector(".wardrobe-grid");
  if (grid) {
    grid.addEventListener("click", async (e) => {
      const equipBtn = e.target.closest("button[data-wact='equip']");
      if (equipBtn) {
        e.stopPropagation();
        const mk = equipBtn.dataset.key;
        setLoading(true, "正在切换换装...");
        try {
          const st = await callApi("equip_in_slot", [slot.id, mk, true]);
          ctx.applyState(st);
          showToast("已切换为当前穿戴，并自动关闭同槽位冲突项！");
        } catch (err) {
          showToast(err.message, "error");
        } finally {
          setLoading(false);
        }
        return;
      }

      const unequipBtn = e.target.closest("button[data-wact='unequip']");
      if (unequipBtn) {
        e.stopPropagation();
        ctx.toggleMods([unequipBtn.dataset.key], false);
        return;
      }

      const promoBtn = e.target.closest("button[data-wact='promote']");
      if (promoBtn) {
        e.stopPropagation();
        setLoading(true, "正在提升本槽优先级...");
        try {
          const st = await callApi("resolve_conflict_group", ["promote_top", slot.enabled_keys, promoBtn.dataset.key]);
          ctx.applyState(st);
          showToast("已置顶为该槽位最高优先级");
        } catch (err) {
          showToast(err.message, "error");
        } finally {
          setLoading(false);
        }
        return;
      }

      const toggleInput = e.target.closest("input[data-wact='toggle']");
      if (toggleInput) {
        e.stopPropagation();
        ctx.toggleMods([toggleInput.dataset.key], toggleInput.checked);
        return;
      }

      const cmpBtn = e.target.closest("[data-wact='compare']");
      if (cmpBtn) {
        e.stopPropagation();
        openConflictCompareModal(ctx, cmpBtn.dataset.key);
        return;
      }

      const inspBtn = e.target.closest("button[data-wact='inspect']");
      if (inspBtn) {
        e.stopPropagation();
        ctx.openInspector(inspBtn.dataset.key);
        return;
      }

      const card = e.target.closest(".wardrobe-card[data-key]");
      if (card) {
        ctx.openInspector(card.dataset.key);
      }
    });
  }
}

function renderWardrobeCard(ctx, m, slot, exclusiveMode) {
  const isSoleActive = m.enabled && slot.enabled === 1;
  const conf = m.conflict || null;
  const isOverridden = Boolean(m.enabled && conf && conf.loses_files > 0);
  const isWinningConflict = Boolean(m.enabled && conf && conf.loses_files === 0 && conf.wins_files > 0);
  const isCleanActive = Boolean(m.enabled && !conf);
  const multiSlotCount = (m.slots || []).length;

  const partnerNames = conf
    ? (conf.partners || [])
        .map((pk) => {
          const pm = ctx.getMod(pk);
          return pm ? pm.display_title : pk;
        })
        .slice(0, 3)
        .join("、")
    : "";

  const thumb = m.thumb_url
    ? `<img src="${esc(m.thumb_url)}" loading="lazy" alt="" />`
    : `<div class="mod-thumb-fallback"><span>📦</span><span>${esc(slot.cn)}</span></div>`;

  let statusPill = "";
  if (!m.enabled) {
    statusPill = `<span class="pill pill-cat">未启用</span>`;
  } else if (isCleanActive) {
    statusPill = `<span class="pill pill-ok" title="与任何已启用 Mod 均无文件冲突">✓ 正常生效 #${m.priority_rank}</span>`;
  } else if (isWinningConflict) {
    statusPill = `<button class="pill pill-ws pill-clickable" data-wact="compare" data-key="${esc(m.mod_key)}" title="点击弹出大图并排对比全部 ${conf.partners.length + 1} 个冲突项（覆盖：${esc(partnerNames)}）">🏆 生效中 (点此对比${conf.partners.length + 1}项)</button>`;
  } else {
    statusPill = `<button class="pill pill-danger pill-clickable" data-wact="compare" data-key="${esc(m.mod_key)}" title="点击弹出大图并排对比全部 ${conf.partners.length + 1} 个冲突项（对手：${esc(partnerNames)}）">⚡ 被覆盖 (点此对比${conf.partners.length + 1}项)</button>`;
  }

  let actionsHtml = "";
  if (exclusiveMode) {
    if (isSoleActive) {
      actionsHtml = `
        <button class="btn btn-secondary btn-sm" style="flex:1;" data-wact="unequip" data-key="${esc(m.mod_key)}">卸下</button>
        <button class="btn btn-ghost btn-sm" data-wact="inspect" data-key="${esc(m.mod_key)}">详情</button>
      `;
    } else {
      actionsHtml = `
        <button class="btn btn-primary btn-sm" style="flex:1;" data-wact="equip" data-key="${esc(m.mod_key)}">✓ 就用这套</button>
        ${conf ? `<button class="btn btn-secondary btn-sm" data-wact="compare" data-key="${esc(m.mod_key)}">对比</button>` : ""}
        <button class="btn btn-ghost btn-sm" data-wact="inspect" data-key="${esc(m.mod_key)}">详情</button>
      `;
    }
  } else {
    actionsHtml = `
      <label class="switch" title="${m.enabled ? "禁用" : "启用"}">
        <input type="checkbox" data-wact="toggle" data-key="${esc(m.mod_key)}" ${m.enabled ? "checked" : ""} />
        <span class="slider"></span>
      </label>
      ${conf
        ? `<button class="btn btn-blue btn-xs" data-wact="compare" data-key="${esc(m.mod_key)}" title="弹出大图并排比较全部 ${conf.partners.length + 1} 个冲突 Mod">⚡ 对比 (${conf.partners.length + 1})</button>`
        : ""}
      <button class="btn btn-ghost btn-xs" style="margin-left:auto;" data-wact="inspect" data-key="${esc(m.mod_key)}">详情</button>
    `;
  }

  return `
    <article class="wardrobe-card ${m.enabled ? "is-equipped" : "is-off"} ${isCleanActive ? "is-clean-active" : ""}" data-key="${esc(m.mod_key)}">
      <div class="mod-thumb-wrap">
        ${thumb}
        <div class="card-badges-overlay">
          ${m.slot_role ? `<span class="pill pill-ws">${esc(m.slot_role)}</span>` : ""}
          ${multiSlotCount > 1 ? `<span class="pill pill-bundle" title="此包同时修改了 ${multiSlotCount} 个角色/武器槽位">多槽位 ×${multiSlotCount}</span>` : ""}
          ${m.ws_status === "removed" ? `<span class="pill pill-warn" title="Steam 创意工坊已下架或删除，本地绝版留档">绝版</span>` : ""}
        </div>
      </div>
      <div class="mod-card-body">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
          ${statusPill}
          <span class="muted mono" style="font-size:11px;">${formatBytes(m.file_size)}</span>
        </div>
        <div class="mod-title" title="${esc(m.display_title)}">${esc(m.display_title)}</div>
        <div class="mod-effect-line" title="${esc(m.effects_text || m.filename)}">${esc(m.effects_text || m.filename)}</div>
        <div class="mod-sub mono" title="${esc(m.filename)}">${esc(m.filename)}</div>
        <div style="display:flex;align-items:center;gap:6px;margin-top:auto;padding-top:8px;border-top:1px solid var(--border);">
          ${actionsHtml}
        </div>
      </div>
    </article>
  `;
}

function openCreateSlotModal(ctx) {
  openModal({
    title: "新增自定义槽位卡片",
    confirmText: "创建槽位",
    bodyHtml: `
      <div class="field-group" style="margin-bottom:10px;">
        <label class="field-label">槽位显示名称（如：二次元语音、常用皮肤包、联机必备）</label>
        <input id="cs-name" class="text-input" placeholder="输入槽位名称..." />
      </div>
      <div class="field-row" style="margin-bottom:10px;">
        <div class="field-group">
          <label class="field-label">卡片主题色</label>
          <input id="cs-color" type="color" value="#6366f1" style="width:100%;height:32px;border:1px solid var(--border);border-radius:6px;background:var(--bg-0);" />
        </div>
        <div class="field-group" style="justify-content:center;">
          <label style="display:flex;align-items:center;gap:6px;cursor:pointer;margin-top:16px;">
            <input id="cs-excl" type="checkbox" /> 默认单选换装
          </label>
        </div>
      </div>
    `,
    onConfirm: async (dialog) => {
      const name = dialog.querySelector("#cs-name").value.trim();
      const color = dialog.querySelector("#cs-color").value;
      const excl = dialog.querySelector("#cs-excl").checked;
      if (!name) {
        showToast("请输入槽位名称", "warn");
        return false;
      }
      const res = await callApi("create_custom_slot", [name, name, excl, color]);
      ctx.applyState(res.state);
      showToast(`已创建槽位「${name}」`);
    },
  });
}
