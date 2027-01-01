/**
 * Redesigned Conflict Resolution & Smooth Pointer-Drag Load Order Workbench:
 * - Tab 1 (Default): Visual Conflict Groups ("Who is fighting over the same slot?")
 *   with cover thumbnails and 1-click "Keep Only This" / "Promote to Top".
 * - Tab 2: Precision Load Order with 100% pure-JS Pointer Events drag-and-drop
 *   (ZERO HTML5 dragover / WebView2 IPC freeze!) + click-to-inspect right panel.
 */

import { callApi, esc, formatBytes, setLoading, showToast } from "./api.js";
import { getCategoryLabel } from "./mods.js";

const cState = {
  tab: "groups", // "groups" | "order"
  sevFilter: "all",
  onlyConflictingOrder: false,
  orderSearch: "",
  focusedModKey: null,
  savedScrollTop: 0,
};

export function renderConflictsView(ctx) {
  const host = document.getElementById("view-conflicts");
  const conflicts = ctx.state.conflicts || { groups: [], pairs: [], conflicting_file_count: 0, pair_count: 0, group_count: 0 };
  const groups = conflicts.groups || [];
  const enabledOrder = ctx.state.enabled_order || [];
  const numericWs = (ctx.state.stats && ctx.state.stats.numeric_ws_count) || 0;

  host.innerHTML = `
    <div class="toolbar">
      <div class="toolbar-left" style="flex-wrap:wrap;">
        <div class="segmented">
          <button id="ctab-groups" class="seg-btn ${cState.tab === "groups" ? "active" : ""}">
            ⚡ 按冲突组一键解决 (${groups.length})
          </button>
          <button id="ctab-order" class="seg-btn ${cState.tab === "order" ? "active" : ""}">
            ↕ 精细加载顺序 (${enabledOrder.length})
          </button>
        </div>
        <span class="pill ${groups.length > 0 ? "pill-danger" : "pill-ok"}">
          ${groups.length > 0
            ? `${groups.length} 组冲突 · 共 ${conflicts.conflicting_file_count} 个重叠文件`
            : "✓ 当前零冲突"}
        </span>
      </div>
      <div class="toolbar-right">
        ${numericWs > 0
          ? `<button id="conf-sync-ws" class="btn btn-blue btn-sm">🌐 同步 ${numericWs} 个数字工坊名</button>`
          : ""}
        ${!ctx.state.addonlist_locked
          ? `<button id="conf-lock-btn" class="btn btn-ghost btn-sm" title="给 addonlist.txt 加上只读锁，防止启动游戏时顺序被重置">🔓 锁定顺序</button>`
          : `<span class="pill pill-warn">🔒 顺序已锁定</span>`}
      </div>
    </div>

    <div id="conflicts-body" class="conflicts-body-host"></div>
  `;

  host.querySelector("#ctab-groups").addEventListener("click", () => {
    cState.tab = "groups";
    renderConflictsView(ctx);
  });
  host.querySelector("#ctab-order").addEventListener("click", () => {
    cState.tab = "order";
    renderConflictsView(ctx);
  });

  const syncBtn = host.querySelector("#conf-sync-ws");
  if (syncBtn) syncBtn.addEventListener("click", () => ctx.syncAllWorkshopNames());
  const lockBtn = host.querySelector("#conf-lock-btn");
  if (lockBtn) lockBtn.addEventListener("click", () => ctx.toggleAddonlistLock(true));

  const body = host.querySelector("#conflicts-body");
  if (cState.tab === "groups") {
    renderConflictGroupsTab(ctx, body, groups);
  } else {
    renderPrecisionOrderTab(ctx, body, enabledOrder, conflicts);
  }
}

// =========================================================================
// Tab 1: Visual Conflict Groups
// =========================================================================
function renderConflictGroupsTab(ctx, host, groups) {
  const filtered =
    cState.sevFilter === "all" ? groups : groups.filter((g) => g.severity === cState.sevFilter);

  host.innerHTML = `
    <div class="page-scroll">
      <div class="conflict-guide-banner">
        <div>
          <strong>看图一键清冲突：</strong>下方每张大卡代表一组正在抢同一个位置的 Mod。
          想要哪个皮肤，直接点它下面的 <span class="pill pill-ok">✓ 只留这个</span> 即可关掉同组其他冲突包；如果想叠加使用，点 <span class="pill pill-ws">⬆ 排最前</span>。
        </div>
        <div style="display:flex;gap:5px;flex-shrink:0;">
          <button class="btn btn-xs ${cState.sevFilter === "all" ? "btn-primary" : "btn-ghost"}" data-gsev="all">全部 (${groups.length})</button>
          <button class="btn btn-xs ${cState.sevFilter === "high" ? "btn-danger" : "btn-ghost"}" data-gsev="high">高危模型/脚本</button>
          <button class="btn btn-xs ${cState.sevFilter === "medium" ? "btn-secondary" : "btn-ghost"}" data-gsev="medium">材质/音效</button>
        </div>
      </div>

      ${filtered.length === 0
        ? `<div class="card"><div class="empty-state">
             <div class="empty-icon">🎉</div>
             <div><strong>太清爽了，当前没有冲突！</strong></div>
             <div class="muted">所有已启用的 Mod 内部文件互不打架，可直接安心进游戏</div>
           </div></div>`
        : filtered.map((g, idx) => renderGroupCard(ctx, g, idx)).join("")}
    </div>
  `;

  host.querySelectorAll("button[data-gsev]").forEach((btn) => {
    btn.addEventListener("click", () => {
      cState.sevFilter = btn.dataset.gsev;
      renderConflictsView(ctx);
    });
  });

  host.addEventListener("click", async (e) => {
    const btn = e.target.closest("button[data-gact]");
    if (!btn) return;
    const act = btn.dataset.gact;
    const target = btn.dataset.target;
    const members = JSON.parse(btn.dataset.members || "[]");

    setLoading(true, act === "keep_only" ? "正在保留此项并关闭同组冲突 Mod..." : "正在调整优先级...");
    try {
      let st;
      if (act === "disable_one") {
        st = await callApi("set_mods_enabled", [[target], false, false]);
      } else {
        st = await callApi("resolve_conflict_group", [act, members, target]);
      }
      ctx.applyState(st);
      showToast(
        act === "keep_only"
          ? "已只保留所选 Mod，整组冲突已清除！"
          : act === "promote_top"
          ? "已将该项提到本组最高优先级"
          : "已禁用该 Mod"
      );
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      setLoading(false);
    }
  });
}

function renderGroupCard(ctx, g, idx) {
  const sevCls = g.severity === "high" ? "pill-danger" : g.severity === "medium" ? "pill-warn" : "pill-ws";
  const sevText = g.severity === "high" ? "高危模型/脚本" : g.severity === "medium" ? "材质/音效" : "低危";
  const membersJson = esc(JSON.stringify(g.member_keys));

  return `
    <div class="card conflict-group-card sev-${esc(g.severity)}">
      <div class="card-header" style="flex-wrap:wrap;">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <span class="pill ${sevCls}">${sevText}</span>
          <strong style="font-size:14.5px;">#${idx + 1} ${esc(g.label)}</strong>
          <span class="muted">（${g.members.length} 个 Mod 争抢 ${g.file_count} 个文件）</span>
        </div>
        <details class="conflict-files-dropdown">
          <summary style="cursor:pointer;font-size:12px;color:var(--text-1);">查看重叠路径 (${g.file_count})</summary>
          <div class="conflict-files" style="margin-top:6px;">
            ${g.files.map((f) => `<div>${esc(f)}</div>`).join("")}
            ${g.truncated ? `<div class="muted">... 仅展示前 ${g.files.length} 条</div>` : ""}
          </div>
        </details>
      </div>

      <div class="cg-members-grid">
        ${g.members
          .map((mem) => {
            const m = ctx.getMod(mem.mod_key);
            if (!m) return "";
            const thumb = m.thumb_url
              ? `<img src="${esc(m.thumb_url)}" loading="lazy" alt="" />`
              : `<div class="mod-thumb-fallback"><span>📦</span></div>`;
            return `
              <div class="cg-member-card ${mem.is_winner ? "is-winner" : ""}">
                <div class="cg-thumb">
                  ${thumb}
                  <span class="cg-rank-badge ${mem.is_winner ? "badge-win" : "badge-lose"}">
                    ${mem.is_winner ? `🏆 当前生效 #${mem.rank + 1}` : `被覆盖 #${mem.rank + 1}`}
                  </span>
                </div>
                <div class="cg-member-body">
                  <div class="cg-member-title" title="${esc(m.display_title)}">${esc(m.display_title)}</div>
                  <div class="muted mono" style="font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">
                    ${esc(m.slot_role || getCategoryLabel(ctx, m.category))} · ${formatBytes(m.file_size)}
                  </div>
                  <div class="cg-member-actions">
                    <button class="btn btn-primary btn-xs" style="flex:1;" data-gact="keep_only" data-target="${esc(m.mod_key)}" data-members="${membersJson}" title="只保留这个，自动禁用同组另外 ${g.members.length - 1} 个冲突 Mod">
                      ✓ 只留这个
                    </button>
                    ${!mem.is_winner
                      ? `<button class="btn btn-blue btn-xs" data-gact="promote_top" data-target="${esc(m.mod_key)}" data-members="${membersJson}" title="不禁用别的包，只把这个提到本组最前覆盖对方">⬆ 排最前</button>`
                      : ""}
                    <button class="btn btn-ghost btn-xs" data-gact="disable_one" data-target="${esc(m.mod_key)}" data-members="${membersJson}" title="单独禁用此项">关</button>
                  </div>
                </div>
              </div>
            `;
          })
          .join("")}
      </div>
    </div>
  `;
}

// =========================================================================
// Tab 2: Precision Load Order (Pure-JS Pointer Events Drag + Linked Right Pane)
// =========================================================================
function renderPrecisionOrderTab(ctx, host, enabledOrder, conflicts) {
  // Keep focus valid or auto-pick first conflicting mod
  if (!cState.focusedModKey || !enabledOrder.includes(cState.focusedModKey)) {
    const firstConflict = enabledOrder.find((k) => {
      const m = ctx.getMod(k);
      return m && m.conflict;
    });
    cState.focusedModKey = firstConflict || enabledOrder[0] || null;
  }

  const q = cState.orderSearch.trim().toLowerCase();
  const visibleEntries = enabledOrder
    .map((mk, idx) => ({ mk, idx, mod: ctx.getMod(mk) }))
    .filter((item) => {
      if (!item.mod) return false;
      if (cState.onlyConflictingOrder && !item.mod.conflict) return false;
      if (q) {
        const hay = `${item.mod.display_title} ${item.mod.filename} ${item.mod.workshop_id}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

  const canDrag = !cState.onlyConflictingOrder && !q;

  host.innerHTML = `
    <div class="split-workbench">
      <!-- Left: Smooth Pointer-Draggable Load Order List -->
      <div class="pane">
        <div class="pane-head" style="flex-wrap:wrap;gap:8px;">
          <div>
            <strong>加载优先级（#1 最高，覆盖下方）</strong>
            <div class="muted" style="font-size:11px;">
              ${canDrag ? "按住左侧 ⠿ 拖拽排序（零卡顿），点击任意行在右侧查看它的冲突对手" : "搜索/筛选时请用右侧按钮或清空筛选后拖拽"}
            </div>
          </div>
          <div style="display:flex;align-items:center;gap:8px;">
            <input id="order-search-in" class="text-input" style="width:155px;height:28px;" value="${esc(cState.orderSearch)}" placeholder="筛选已启用..." />
            <label style="display:flex;align-items:center;gap:4px;font-size:12px;cursor:pointer;white-space:nowrap;">
              <input id="order-only-conf" type="checkbox" ${cState.onlyConflictingOrder ? "checked" : ""} /> 只看有冲突
            </label>
          </div>
        </div>
        <div id="order-list-body" class="pane-body">
          ${visibleEntries.length === 0
            ? `<div class="empty-state"><div class="empty-icon">📭</div><div>没有匹配的已启用 Mod</div></div>`
            : visibleEntries
                .map(({ mk, idx, mod }) => renderOrderRow(ctx, mod, idx, enabledOrder.length, canDrag))
                .join("")}
        </div>
      </div>

      <!-- Right: Focused Mod Conflict Detail -->
      <div class="pane">
        <div class="pane-head">
          <strong>当前选中 Mod 的覆盖关系</strong>
          <span class="muted" style="font-size:11.5px;">点击左侧任意一行即时切换</span>
        </div>
        <div id="focused-conflict-pane" class="pane-body"></div>
      </div>
    </div>
  `;

  const listEl = host.querySelector("#order-list-body");
  if (cState.savedScrollTop > 0) {
    listEl.scrollTop = cState.savedScrollTop;
  }

  // Filter controls
  const sIn = host.querySelector("#order-search-in");
  sIn.addEventListener("input", (e) => {
    cState.orderSearch = e.target.value;
    renderConflictsView(ctx);
    const nextIn = document.getElementById("order-search-in");
    if (nextIn) {
      nextIn.focus();
      nextIn.setSelectionRange(nextIn.value.length, nextIn.value.length);
    }
  });
  host.querySelector("#order-only-conf").addEventListener("change", (e) => {
    cState.onlyConflictingOrder = e.target.checked;
    renderConflictsView(ctx);
  });

  renderFocusedModPane(ctx, host.querySelector("#focused-conflict-pane"), conflicts);

  const commitOrder = async (newOrder) => {
    cState.savedScrollTop = listEl.scrollTop;
    setLoading(true, "正在保存加载顺序...");
    try {
      const st = await callApi("set_load_order", [newOrder]);
      ctx.applyState(st);
      showToast("加载顺序已更新");
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      setLoading(false);
    }
  };

  // Row click (select) & nudge arrows
  listEl.addEventListener("click", (e) => {
    const moveBtn = e.target.closest("button[data-move]");
    if (moveBtn) {
      e.stopPropagation();
      const idx = Number(moveBtn.dataset.idx);
      const dir = moveBtn.dataset.move;
      const arr = [...enabledOrder];
      const [item] = arr.splice(idx, 1);
      if (dir === "top") arr.unshift(item);
      else if (dir === "bottom") arr.push(item);
      else if (dir === "up") arr.splice(Math.max(0, idx - 1), 0, item);
      else if (dir === "down") arr.splice(Math.min(arr.length, idx + 1), 0, item);
      cState.focusedModKey = item;
      commitOrder(arr);
      return;
    }

    const row = e.target.closest(".order-row[data-key]");
    if (!row) return;
    cState.focusedModKey = row.dataset.key;
    listEl.querySelectorAll(".order-row").forEach((r) => r.classList.toggle("is-focused", r === row));
    renderFocusedModPane(ctx, host.querySelector("#focused-conflict-pane"), conflicts);
  });

  // Pure Pointer-Event Drag-and-Drop (NO HTML5 draggable, ZERO WebView2 freeze!)
  if (canDrag) {
    attachPointerSort(listEl, enabledOrder, commitOrder);
  }
}

function renderOrderRow(ctx, m, idx, total, canDrag) {
  const focused = cState.focusedModKey === m.mod_key;
  const thumb = m.thumb_url
    ? `<img class="order-thumb" src="${esc(m.thumb_url)}" loading="lazy" alt="" />`
    : `<div class="order-thumb order-thumb-empty">📦</div>`;

  return `
    <div class="order-row ${focused ? "is-focused" : ""}" data-key="${esc(m.mod_key)}" data-idx="${idx}">
      <span class="order-handle ${canDrag ? "" : "handle-disabled"}" data-drag-handle="1" title="${canDrag ? "按住拖动排序" : "请先清除筛选再拖动"}">⠿</span>
      <span class="order-rank">#${idx + 1}</span>
      ${thumb}
      <div class="order-info">
        <div class="order-title" title="${esc(m.display_title)}">${esc(m.display_title)}</div>
        <div class="order-sub">${esc(getCategoryLabel(ctx, m.category))} · <span class="mono">${esc(m.filename)}</span></div>
      </div>
      ${m.conflict ? `<span class="pill pill-conflict">⚡ ${m.conflict.total_files}</span>` : ""}
      <div style="display:flex;gap:2px;">
        <button class="icon-btn" data-move="top" data-idx="${idx}" ${idx === 0 ? "disabled" : ""} title="置顶">⤒</button>
        <button class="icon-btn" data-move="up" data-idx="${idx}" ${idx === 0 ? "disabled" : ""} title="上移">↑</button>
        <button class="icon-btn" data-move="down" data-idx="${idx}" ${idx === total - 1 ? "disabled" : ""} title="下移">↓</button>
        <button class="icon-btn" data-move="bottom" data-idx="${idx}" ${idx === total - 1 ? "disabled" : ""} title="置底">⤓</button>
      </div>
    </div>
  `;
}

function renderFocusedModPane(ctx, pane, conflicts) {
  const mk = cState.focusedModKey;
  const m = mk ? ctx.getMod(mk) : null;
  if (!m) {
    pane.innerHTML = `<div class="empty-state"><div class="empty-icon">👈</div><div>点击左侧列表中的任意 Mod 查看其覆盖关系</div></div>`;
    return;
  }

  const pairs = (conflicts.pairs || []).filter((p) => p.winner === mk || p.loser === mk);
  const losers = pairs.filter((p) => p.winner === mk);
  const winners = pairs.filter((p) => p.loser === mk);

  pane.innerHTML = `
    <div class="focused-mod-banner">
      ${m.thumb_url ? `<img class="focused-mod-cover" src="${esc(m.thumb_url)}" alt="" />` : ""}
      <div style="min-width:0;flex:1;">
        <div style="display:flex;align-items:center;gap:6px;">
          <span class="pill pill-ok">#${m.priority_rank}</span>
          <strong style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(m.display_title)}</strong>
        </div>
        <div class="muted mono" style="font-size:11px;margin-top:3px;">${esc(m.filename)} · ${formatBytes(m.file_size)}</div>
        <div style="display:flex;gap:6px;margin-top:8px;">
          <button id="foc-disable-self" class="btn btn-danger btn-xs">禁用本项</button>
          <button id="foc-open-insp" class="btn btn-secondary btn-xs">查看内部文件</button>
        </div>
      </div>
    </div>

    ${pairs.length === 0
      ? `<div class="empty-state"><div class="empty-icon">✅</div><div><strong>该 Mod 零冲突</strong></div><div class="muted">不与任何已启用 Mod 发生文件覆盖</div></div>`
      : `
        ${winners.length > 0 ? `<div class="nav-label" style="margin-top:8px;color:#f87171;">⚠ 被以下 ${winners.length} 个 Mod 覆盖（排在它上面）</div>` : ""}
        ${winners.map((p) => renderMiniConflictCard(ctx, p, false)).join("")}
        ${losers.length > 0 ? `<div class="nav-label" style="margin-top:8px;color:#4ade80;">🏆 本项正在覆盖以下 ${losers.length} 个 Mod（排在它下面）</div>` : ""}
        ${losers.map((p) => renderMiniConflictCard(ctx, p, true)).join("")}
      `}
  `;

  pane.querySelector("#foc-disable-self").addEventListener("click", () => ctx.toggleMods([mk], false));
  pane.querySelector("#foc-open-insp").addEventListener("click", () => ctx.openInspector(mk));

  pane.onclick = async (e) => {
    const btn = e.target.closest("button[data-fact]");
    if (!btn) return;
    setLoading(true, "正在调整优先级...");
    try {
      const st = await callApi("resolve_conflict", [btn.dataset.fact, btn.dataset.w, btn.dataset.l]);
      ctx.applyState(st);
      showToast("冲突处理已生效");
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      setLoading(false);
    }
  };
}

function renderMiniConflictCard(ctx, p, selfWins) {
  const otherKey = selfWins ? p.loser : p.winner;
  const other = ctx.getMod(otherKey);
  const otherTitle = other ? other.display_title : otherKey;
  const otherRank = selfWins ? p.loser_rank + 1 : p.winner_rank + 1;

  return `
    <div class="conflict-card sev-${esc(p.severity)}">
      <div style="display:flex;align-items:center;gap:8px;">
        ${other && other.thumb_url ? `<img class="order-thumb" src="${esc(other.thumb_url)}" alt="" />` : ""}
        <div style="min-width:0;flex:1;">
          <div style="font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">
            <span class="mono muted">#${otherRank}</span> ${esc(otherTitle)}
          </div>
          <div class="muted" style="font-size:11px;">${p.file_count} 个重叠文件</div>
        </div>
      </div>
      <details>
        <summary style="cursor:pointer;font-size:11.5px;color:var(--text-2);">查看冲突文件</summary>
        <div class="conflict-files" style="margin-top:4px;">${p.files.map((f) => `<div>${esc(f)}</div>`).join("")}</div>
      </details>
      <div style="display:flex;gap:6px;">
        ${!selfWins
          ? `<button class="btn btn-primary btn-xs" data-fact="swap" data-w="${esc(p.winner)}" data-l="${esc(p.loser)}">⬆ 提到对方上面（反超）</button>`
          : ""}
        <button class="btn btn-secondary btn-xs" data-fact="${selfWins ? "disable_loser" : "disable_winner"}" data-w="${esc(p.winner)}" data-l="${esc(p.loser)}">禁用对方</button>
      </div>
    </div>
  `;
}

/**
 * Pure Pointer-Event drag-to-reorder implementation.
 * Completely bypasses Chromium HTML5 drag-and-drop so Edge WebView2 never
 * sends dragover IPC messages to Python and never freezes.
 */
function attachPointerSort(listEl, currentOrder, onCommit) {
  let dragging = null; // { fromIdx, rowEl, ghostEl, dropIdx, scrollTimer }

  const cleanup = () => {
    if (!dragging) return;
    if (dragging.scrollTimer) clearInterval(dragging.scrollTimer);
    if (dragging.ghostEl) dragging.ghostEl.remove();
    dragging.rowEl.classList.remove("dragging");
    listEl.querySelectorAll(".drop-before, .drop-after").forEach((el) => {
      el.classList.remove("drop-before", "drop-after");
    });
    document.body.style.userSelect = "";
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointercancel", onCancel);
    dragging = null;
  };

  const updateDropTarget = (clientY) => {
    if (!dragging) return;
    const rows = Array.from(listEl.querySelectorAll(".order-row"));
    rows.forEach((r) => r.classList.remove("drop-before", "drop-after"));

    let targetIdx = rows.length - 1;
    let placed = false;
    for (let i = 0; i < rows.length; i++) {
      const rect = rows[i].getBoundingClientRect();
      const mid = rect.top + rect.height / 2;
      if (clientY < mid) {
        rows[i].classList.add("drop-before");
        targetIdx = i;
        placed = true;
        break;
      }
    }
    if (!placed && rows.length > 0) {
      rows[rows.length - 1].classList.add("drop-after");
      targetIdx = rows.length;
    }
    dragging.dropIdx = targetIdx;
  };

  const onMove = (e) => {
    if (!dragging) return;
    dragging.lastY = e.clientY;
    dragging.ghostEl.style.transform = `translate3d(${e.clientX - dragging.offsetX}px, ${e.clientY - dragging.offsetY}px, 0)`;
    updateDropTarget(e.clientY);
  };

  const onUp = () => {
    if (!dragging) return;
    const fromIdx = dragging.fromIdx;
    let toIdx = dragging.dropIdx;
    cleanup();

    if (toIdx === null || toIdx === undefined) return;
    if (toIdx > fromIdx) toIdx -= 1;
    if (toIdx === fromIdx) return;

    const arr = [...currentOrder];
    const [moved] = arr.splice(fromIdx, 1);
    arr.splice(Math.max(0, Math.min(arr.length, toIdx)), 0, moved);
    cState.focusedModKey = moved;
    onCommit(arr);
  };

  const onCancel = () => cleanup();

  listEl.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    const handle = e.target.closest("[data-drag-handle='1']");
    if (!handle) return;
    const row = handle.closest(".order-row");
    if (!row) return;

    e.preventDefault();
    const fromIdx = Number(row.dataset.idx);
    const rect = row.getBoundingClientRect();

    const ghost = row.cloneNode(true);
    ghost.className = "order-row drag-ghost";
    ghost.style.width = `${rect.width}px`;
    ghost.style.left = "0px";
    ghost.style.top = "0px";
    ghost.style.transform = `translate3d(${rect.left}px, ${rect.top}px, 0)`;
    document.body.appendChild(ghost);

    row.classList.add("dragging");
    document.body.style.userSelect = "none";

    // Edge auto-scroll loop while dragging near top/bottom of the list
    const scrollTimer = setInterval(() => {
      if (!dragging) return;
      const box = listEl.getBoundingClientRect();
      const y = dragging.lastY;
      if (y < box.top + 38) {
        listEl.scrollTop -= 14;
        updateDropTarget(y);
      } else if (y > box.bottom - 38) {
        listEl.scrollTop += 14;
        updateDropTarget(y);
      }
    }, 24);

    dragging = {
      fromIdx,
      rowEl: row,
      ghostEl: ghost,
      dropIdx: fromIdx,
      offsetX: e.clientX - rect.left,
      offsetY: e.clientY - rect.top,
      lastY: e.clientY,
      scrollTimer,
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
  });
}
