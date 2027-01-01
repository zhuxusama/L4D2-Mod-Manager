/**
 * Slot Wall Home View (QAQM-style official L4D2 character/weapon/infected/system roster)
 * with 1-click Wardrobe Exclusive Equip mode and custom slot creation.
 */

import { callApi, esc, formatBytes, openModal, setLoading, showToast } from "./api.js";

const uiState = {
  groupFilter: "all",
  onlyNonEmpty: true,
  sortBy: "conflict", // "conflict" | "count" | "official"
  activeSlotId: null,
  exclusiveOverride: {}, // slotId -> boolean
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
  const conflictSlotCount = slots.filter((s) => s.has_conflict).length;

  let filtered = slots.filter((s) => {
    if (uiState.groupFilter !== "all" && s.group !== uiState.groupFilter) return false;
    if (uiState.onlyNonEmpty && !s.is_custom && s.total === 0) return false;
    if (q) {
      const slotHay = `${s.name} ${s.cn} ${s.tag} ${s.id} ${s.active_title}`.toLowerCase();
      if (!slotHay.includes(q)) {
        // Also match if any mod inside this slot matches the search query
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
            显示 ${filtered.length} / ${slots.length} 个槽位 · 共 ${stats.total || 0} 个 Mod（已启用 ${stats.enabled || 0}）· 点进任意角色/武器卡片即可单选换装
          </div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
          ${numericWs > 0
            ? `<button id="slot-sync-names-btn" class="btn btn-blue btn-sm" title="拉取 Steam 创意工坊正式标题，替换纯数字 ID">🌐 同步 ${numericWs} 个数字工坊名</button>`
            : ""}
          <button id="slot-add-btn" class="btn btn-secondary btn-sm">＋ 新增自定义槽位</button>
        </div>
      </div>

      <div class="slot-filter-bar">
        <div class="slot-group-pills">
          ${GROUP_TABS.map((t) => `
            <button class="slot-tab-pill ${uiState.groupFilter === t.id ? "active" : ""}" data-sgroup="${esc(t.id)}">${esc(t.label)}</button>
          `).join("")}
        </div>
        <div class="slot-filter-right">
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
        ${filtered.map((s) => renderSlotCardHtml(s)).join("")}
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
  if (syncBtn) {
    syncBtn.addEventListener("click", () => ctx.syncAllWorkshopNames());
  }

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

function renderSlotCardHtml(s) {
  const countCls = s.has_conflict
    ? "slot-pill-conflict"
    : s.enabled > 0
    ? "slot-pill-active"
    : "slot-pill-idle";
  const countIcon = s.has_conflict ? "⚡" : "📦";
  const dimmed = s.enabled === 0 && s.total > 0 ? "is-idle-cover" : "";

  const monogram = (s.name || s.cn || "?").slice(0, 8);
  const coverHtml = s.cover_url
    ? `<img src="${esc(s.cover_url)}" loading="lazy" alt="" class="${dimmed}" />`
    : `<div class="slot-cover-placeholder" style="--slot-color:${esc(s.color)};">
         <div class="slot-monogram">${esc(monogram)}</div>
         <div class="slot-mono-sub">${esc(s.cn)}</div>
       </div>`;

  const displayTitle = s.name === s.cn ? s.cn : `${s.cn} · ${s.name}`;
  const subText = s.has_conflict
    ? `${s.enabled} 个同时启用（点击挑 1 个）`
    : s.active_title
    ? s.active_title
    : s.total > 0
    ? "未启用皮肤"
    : "暂无 Mod";

  return `
    <article class="slot-card ${s.has_conflict ? "has-conflict" : ""} ${s.total === 0 ? "is-empty" : ""}" data-slot-id="${esc(s.id)}">
      <div class="slot-poster">
        ${coverHtml}
        ${s.tag ? `<span class="slot-tag-badge">${esc(s.tag)}</span>` : ""}
        ${s.is_custom ? `<button class="slot-del-btn" data-del-slot="${esc(s.id)}" data-slot-name="${esc(s.cn)}" title="删除自定义槽位">✕</button>` : ""}
        <span class="slot-count-pill ${countCls}">${countIcon} ${s.enabled}/${s.total}</span>
      </div>
      <div class="slot-card-foot">
        <div class="slot-name" title="${esc(displayTitle)}">${esc(displayTitle)}</div>
        <div class="slot-active-sub" title="${esc(subText)}">${esc(subText)}</div>
      </div>
    </article>
  `;
}

function renderSlotWardrobe(ctx, host, slot) {
  const mods = (slot.mod_keys || []).map((k) => ctx.getMod(k)).filter(Boolean);
  const exclusiveMode =
    uiState.exclusiveOverride[slot.id] !== undefined
      ? uiState.exclusiveOverride[slot.id]
      : Boolean(slot.exclusive);

  const displayTitle = slot.name === slot.cn ? slot.cn : `${slot.cn} (${slot.name})`;

  host.innerHTML = `
    <div class="page-scroll">
      <div class="wardrobe-header">
        <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;">
          <button id="wardrobe-back" class="btn btn-secondary btn-sm">← 返回槽位一览</button>
          <div>
            <div class="page-title" style="display:flex;align-items:center;gap:8px;">
              <span>${esc(displayTitle)}</span>
              ${slot.has_conflict
                ? `<span class="pill pill-danger">⚡ 当前同时启用了 ${slot.enabled} 个，存在冲突！</span>`
                : `<span class="pill ${slot.enabled > 0 ? "pill-ok" : "pill-cat"}">已启用 ${slot.enabled} / 共 ${slot.total}</span>`}
            </div>
            <div class="page-sub">
              ${exclusiveMode
                ? "单选换装模式：点选任意卡片即自动启用它，并关掉本槽位其他冲突 Mod（零冲突最省心）"
                : "多选叠加模式：允许同时开启多个 Mod，如需调整局部覆盖顺序可点击「排本槽最前」"}
            </div>
          </div>
        </div>

        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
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
             <div><strong>「${esc(displayTitle)}」还没有 Mod</strong></div>
             <div class="muted">直接把 .vpk 或 .zip 拖进窗口即可自动识别归入；也可以在「全部 Mod」右侧详情里手动把任意 Mod 归入此槽位</div>
           </div></div>`
        : `<div class="wardrobe-grid">
             ${mods.map((m) => renderWardrobeCard(m, slot, exclusiveMode)).join("")}
           </div>`}
    </div>
  `;

  host.querySelector("#wardrobe-back").addEventListener("click", () => {
    uiState.activeSlotId = null;
    ctx.closeInspector();
    renderSlotsView(ctx);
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

function renderWardrobeCard(m, slot, exclusiveMode) {
  const isSoleActive = m.enabled && slot.enabled === 1;
  const isTopWinner = m.enabled && slot.enabled_keys[0] === m.mod_key;
  const multiSlotCount = (m.slots || []).length;

  const thumb = m.thumb_url
    ? `<img src="${esc(m.thumb_url)}" loading="lazy" alt="" />`
    : `<div class="mod-thumb-fallback"><span>📦</span><span>${esc(slot.cn)}</span></div>`;

  let statusPill = "";
  if (isSoleActive) {
    statusPill = `<span class="pill pill-ok">✓ 正在使用</span>`;
  } else if (m.enabled && isTopWinner) {
    statusPill = `<span class="pill pill-ok">🏆 当前生效 #${m.priority_rank}</span>`;
  } else if (m.enabled) {
    statusPill = `<span class="pill pill-danger">⚡ 被同槽覆盖 #${m.priority_rank}</span>`;
  } else {
    statusPill = `<span class="pill pill-cat">未启用</span>`;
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
        <button class="btn btn-ghost btn-sm" data-wact="inspect" data-key="${esc(m.mod_key)}">详情</button>
      `;
    }
  } else {
    actionsHtml = `
      <label class="switch" title="${m.enabled ? "禁用" : "启用"}">
        <input type="checkbox" data-wact="toggle" data-key="${esc(m.mod_key)}" ${m.enabled ? "checked" : ""} />
        <span class="slider"></span>
      </label>
      ${m.enabled && !isTopWinner
        ? `<button class="btn btn-blue btn-xs" data-wact="promote" data-key="${esc(m.mod_key)}">⬆ 排最前</button>`
        : ""}
      <button class="btn btn-ghost btn-xs" style="margin-left:auto;" data-wact="inspect" data-key="${esc(m.mod_key)}">详情</button>
    `;
  }

  return `
    <article class="wardrobe-card ${m.enabled ? "is-equipped" : "is-off"} ${isSoleActive ? "is-clean-active" : ""}" data-key="${esc(m.mod_key)}">
      <div class="mod-thumb-wrap">
        ${thumb}
        <div class="card-badges-overlay">
          ${m.slot_role ? `<span class="pill pill-ws">${esc(m.slot_role)}</span>` : ""}
          ${multiSlotCount > 1 ? `<span class="pill pill-bundle" title="此包同时修改了 ${multiSlotCount} 个角色/武器槽位">多槽位 ×${multiSlotCount}</span>` : ""}
        </div>
      </div>
      <div class="mod-card-body">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
          ${statusPill}
          <span class="muted mono" style="font-size:11px;">${formatBytes(m.file_size)}</span>
        </div>
        <div class="mod-title" title="${esc(m.display_title)}">${esc(m.display_title)}</div>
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
