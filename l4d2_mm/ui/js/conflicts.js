/**
 * Load Order (Drag & Drop) + Real-Time File Conflict Resolution Workbench.
 */

import { callApi, esc, setLoading, showToast } from "./api.js";
import { getCategoryLabel } from "./mods.js";

let sevFilter = "all";

export function renderConflictsView(ctx) {
  const host = document.getElementById("view-conflicts");
  const enabledOrder = ctx.state.enabled_order || [];
  const conflicts = ctx.state.conflicts || { pairs: [], conflicting_file_count: 0, pair_count: 0 };
  const pairs = conflicts.pairs || [];
  const filteredPairs = sevFilter === "all" ? pairs : pairs.filter((p) => p.severity === sevFilter);

  host.innerHTML = `
    <div class="toolbar">
      <div class="toolbar-left">
        <strong>加载顺序 & 文件冲突中心</strong>
        <span class="muted-label">规则：列表越靠上（#1），优先级越高，自动覆盖下方冲突文件</span>
      </div>
      <div class="toolbar-right">
        <span class="pill ${conflicts.pair_count > 0 ? "pill-danger" : "pill-ok"}">
          ${conflicts.pair_count > 0 ? `⚡ ${conflicts.pair_count} 组冲突 (${conflicts.conflicting_file_count} 个文件)` : "✅ 当前已启用 Mod 零冲突"}
        </span>
      </div>
    </div>

    <div class="split-workbench">
      <!-- Left: Drag-and-Drop Load Order -->
      <div class="pane">
        <div class="pane-head">
          <div>
            <strong>已启用加载顺序 (${enabledOrder.length})</strong>
            <div class="muted" style="font-size:11px;">拖拽行或使用箭头调整覆盖优先级</div>
          </div>
          ${!ctx.state.addonlist_locked
            ? `<button id="conf-lock-btn" class="btn btn-ghost btn-xs" title="建议调好顺序后锁定，防止游戏重置">🔓 建议锁定顺序</button>`
            : `<span class="pill pill-warn">🔒 已只读锁定</span>`}
        </div>
        <div id="order-list-body" class="pane-body">
          ${enabledOrder.length === 0
            ? `<div class="empty-state"><div class="empty-icon">📭</div><div>当前没有已启用的 Mod</div></div>`
            : enabledOrder.map((mk, idx) => renderOrderRow(ctx, mk, idx, enabledOrder.length)).join("")}
        </div>
      </div>

      <!-- Right: Conflict Matrix -->
      <div class="pane">
        <div class="pane-head">
          <strong>文件冲突明细 (${filteredPairs.length})</strong>
          <div style="display:flex;gap:4px;">
            <button class="btn btn-xs ${sevFilter === "all" ? "btn-primary" : "btn-ghost"}" data-sev="all">全部 (${pairs.length})</button>
            <button class="btn btn-xs ${sevFilter === "high" ? "btn-danger" : "btn-ghost"}" data-sev="high">高危模型/脚本</button>
            <button class="btn btn-xs ${sevFilter === "medium" ? "btn-secondary" : "btn-ghost"}" data-sev="medium">材质/音效</button>
          </div>
        </div>
        <div id="conflict-pairs-body" class="pane-body">
          ${filteredPairs.length === 0
            ? `<div class="empty-state"><div class="empty-icon">✅</div><div><strong>没有此类冲突</strong></div><div class="muted">所有已启用 Mod 内部资源互不干扰</div></div>`
            : filteredPairs.map((p) => renderConflictCard(ctx, p)).join("")}
        </div>
      </div>
    </div>
  `;

  const lockBtn = host.querySelector("#conf-lock-btn");
  if (lockBtn) {
    lockBtn.addEventListener("click", () => ctx.toggleAddonlistLock(true));
  }

  host.querySelectorAll("button[data-sev]").forEach((btn) => {
    btn.addEventListener("click", () => {
      sevFilter = btn.dataset.sev;
      renderConflictsView(ctx);
    });
  });

  bindDragAndDropOrder(ctx, host.querySelector("#order-list-body"), enabledOrder);

  // Conflict actions
  host.querySelector("#conflict-pairs-body").onclick = async (e) => {
    const btn = e.target.closest("button[data-cact]");
    if (!btn) return;
    setLoading(true, "正在更新加载顺序...");
    try {
      const st = await callApi("resolve_conflict", [btn.dataset.cact, btn.dataset.w, btn.dataset.l]);
      ctx.applyState(st);
      showToast("冲突已处理");
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      setLoading(false);
    }
  };
}

function renderOrderRow(ctx, mk, idx, total) {
  const m = ctx.getMod(mk);
  if (!m) return "";
  return `
    <div class="order-row" draggable="true" data-key="${esc(mk)}" data-idx="${idx}">
      <span class="order-handle" title="按住拖拽排序">⠿</span>
      <span class="order-rank">#${idx + 1}</span>
      <div class="order-info">
        <div class="order-title" title="${esc(m.display_title)}">${esc(m.display_title)}</div>
        <div class="order-sub">${esc(getCategoryLabel(ctx, m.category))} · <span class="mono">${esc(m.filename)}</span></div>
      </div>
      ${m.conflict ? `<span class="pill pill-conflict">⚡ ${m.conflict.total_files}</span>` : ""}
      <div style="display:flex;gap:3px;">
        <button class="icon-btn" data-move="top" data-idx="${idx}" ${idx === 0 ? "disabled" : ""} title="置顶（最高优先级）">⤒</button>
        <button class="icon-btn" data-move="up" data-idx="${idx}" ${idx === 0 ? "disabled" : ""} title="上移">↑</button>
        <button class="icon-btn" data-move="down" data-idx="${idx}" ${idx === total - 1 ? "disabled" : ""} title="下移">↓</button>
        <button class="icon-btn" data-move="bottom" data-idx="${idx}" ${idx === total - 1 ? "disabled" : ""} title="置底">⤓</button>
      </div>
    </div>
  `;
}

function renderConflictCard(ctx, p) {
  const wMod = ctx.getMod(p.winner);
  const lMod = ctx.getMod(p.loser);
  const wTitle = wMod ? wMod.display_title : p.winner;
  const lTitle = lMod ? lMod.display_title : p.loser;
  const sevText = p.severity === "high" ? "高危 (模型/脚本/地图)" : p.severity === "medium" ? "中危 (材质/音效)" : "低危 (界面/其他)";
  const sevCls = p.severity === "high" ? "pill-danger" : p.severity === "medium" ? "pill-warn" : "pill-ws";

  return `
    <div class="conflict-card sev-${esc(p.severity)}">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
        <span class="pill ${sevCls}">${sevText}</span>
        <span class="muted mono">${p.file_count} 个重叠文件</span>
      </div>
      <div class="conflict-versus">
        <span class="pill pill-ok">胜出 #${p.winner_rank + 1}</span>
        <strong>${esc(wTitle)}</strong>
        <span class="muted">覆盖</span>
        <span class="pill pill-danger">被盖 #${p.loser_rank + 1}</span>
        <strong>${esc(lTitle)}</strong>
      </div>
      <details>
        <summary style="cursor:pointer;font-size:12px;color:var(--text-1);">查看冲突文件路径 (${p.file_count})</summary>
        <div class="conflict-files" style="margin-top:6px;">
          ${p.files.map((f) => `<div>${esc(f)}</div>`).join("")}
          ${p.truncated ? `<div class="muted">... 仅展示前 ${p.files.length} 条</div>` : ""}
        </div>
      </details>
      <div style="display:flex;gap:6px;flex-wrap:wrap;">
        <button class="btn btn-primary btn-xs" data-cact="swap" data-w="${esc(p.winner)}" data-l="${esc(p.loser)}">⇅ 反转优先级（让后者胜出）</button>
        <button class="btn btn-secondary btn-xs" data-cact="disable_loser" data-w="${esc(p.winner)}" data-l="${esc(p.loser)}">禁用被覆盖项</button>
        <button class="btn btn-ghost btn-xs" data-cact="disable_winner" data-w="${esc(p.winner)}" data-l="${esc(p.loser)}">禁用胜出项</button>
      </div>
    </div>
  `;
}

function bindDragAndDropOrder(ctx, listEl, currentOrder) {
  let dragFromIdx = -1;

  const commitOrder = async (newOrder) => {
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

  listEl.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-move]");
    if (!btn) return;
    const idx = Number(btn.dataset.idx);
    const dir = btn.dataset.move;
    const arr = [...currentOrder];
    const [item] = arr.splice(idx, 1);
    if (dir === "top") arr.unshift(item);
    else if (dir === "bottom") arr.push(item);
    else if (dir === "up") arr.splice(Math.max(0, idx - 1), 0, item);
    else if (dir === "down") arr.splice(Math.min(arr.length, idx + 1), 0, item);
    commitOrder(arr);
  });

  listEl.addEventListener("dragstart", (e) => {
    const row = e.target.closest(".order-row");
    if (!row) return;
    dragFromIdx = Number(row.dataset.idx);
    row.classList.add("dragging");
    e.dataTransfer.effectAllowed = "move";
  });

  listEl.addEventListener("dragend", (e) => {
    const row = e.target.closest(".order-row");
    if (row) row.classList.remove("dragging");
    listEl.querySelectorAll(".drag-over").forEach((el) => el.classList.remove("drag-over"));
  });

  listEl.addEventListener("dragover", (e) => {
    e.preventDefault();
    const row = e.target.closest(".order-row");
    if (!row) return;
    listEl.querySelectorAll(".drag-over").forEach((el) => el.classList.remove("drag-over"));
    row.classList.add("drag-over");
  });

  listEl.addEventListener("drop", (e) => {
    e.preventDefault();
    const row = e.target.closest(".order-row");
    if (!row || dragFromIdx < 0) return;
    const dropIdx = Number(row.dataset.idx);
    if (dropIdx === dragFromIdx) return;
    const arr = [...currentOrder];
    const [moved] = arr.splice(dragFromIdx, 1);
    arr.splice(dropIdx, 0, moved);
    dragFromIdx = -1;
    commitOrder(arr);
  });
}
