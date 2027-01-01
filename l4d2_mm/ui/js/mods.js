/**
 * Mod Library View: grid & list rendering, filtering, sorting, and batch actions.
 */

import { callApi, esc, formatBytes, openModal, setLoading, showToast } from "./api.js";
import { openConflictCompareModal } from "./inspector.js";

const CAT_ICONS = {
  maps: "🗺",
  survivors: "🧑",
  weapons: "🔫",
  infected: "🧟",
  audio: "🔊",
  scripts: "📜",
  ui: "🖥",
  textures: "✨",
  props: "🚗",
  other: "📦",
};

export function getCategoryLabel(ctx, catId) {
  const found = (ctx.state.categories || []).find((c) => c.id === catId);
  return found ? found.label : catId || "其他";
}

export function getSubcategoryLabel(ctx, catId, subId) {
  if (!subId) return "";
  const found = (ctx.state.categories || []).find((c) => c.id === catId);
  return (found && found.subcategories && found.subcategories[subId]) || subId;
}

export function getFilteredMods(ctx) {
  const mods = ctx.state.mods || [];
  const f = ctx.filters;
  const q = (f.search || "").trim().toLowerCase();

  let list = mods.filter((m) => {
    if (f.status === "enabled" && !m.enabled) return false;
    if (f.status === "disabled" && m.enabled) return false;
    if (f.status === "conflict" && !m.conflict) return false;
    if (f.status === "favorite" && !m.favorite) return false;
    if (f.status === "script" && !(m.has_vscript || m.has_weapon_script)) return false;

    if (f.category !== "all" && m.category !== f.category) return false;
    if (f.subcategory !== "all" && m.subcategory !== f.subcategory) return false;

    if (f.source === "workshop" && m.source !== "workshop") return false;
    if (f.source === "local" && m.source !== "local") return false;
    if (f.source === "vault" && m.storage_location !== "vault") return false;

    if (f.tag && !(m.tags || []).includes(f.tag)) return false;

    if (q) {
      const hay = [
        m.display_title,
        m.vpk_title,
        m.ws_title,
        m.filename,
        m.author,
        m.workshop_id,
        m.notes,
        ...(m.tags || []),
      ]
        .join(" ")
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const sortBy = f.sortBy || "priority";
  list.sort((a, b) => {
    if (sortBy === "priority") {
      if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
      if (a.enabled && b.enabled) return (a.priority_rank || 99999) - (b.priority_rank || 99999);
      return a.display_title.localeCompare(b.display_title, "zh-CN");
    }
    if (sortBy === "title") {
      return a.display_title.localeCompare(b.display_title, "zh-CN");
    }
    if (sortBy === "size") {
      return (b.file_size || 0) - (a.file_size || 0);
    }
    if (sortBy === "mtime") {
      return (b.mtime || 0) - (a.mtime || 0);
    }
    if (sortBy === "conflict") {
      const ac = a.conflict ? a.conflict.total_files : -1;
      const bc = b.conflict ? b.conflict.total_files : -1;
      if (ac !== bc) return bc - ac;
      return a.display_title.localeCompare(b.display_title, "zh-CN");
    }
    return 0;
  });

  return list;
}

export function renderModsView(ctx) {
  const container = document.getElementById("mods-container");
  const countLabel = document.getElementById("visible-count-label");
  const batchBar = document.getElementById("batch-bar");
  const batchCount = document.getElementById("batch-count");
  const subSelect = document.getElementById("filter-subcategory");

  // Populate subcategory dropdown when a category is selected
  if (ctx.filters.category !== "all") {
    const catObj = (ctx.state.categories || []).find((c) => c.id === ctx.filters.category);
    const subs = (catObj && catObj.subcategories) || {};
    const keys = Object.keys(subs);
    if (keys.length > 0) {
      subSelect.classList.remove("hidden");
      const current = ctx.filters.subcategory;
      subSelect.innerHTML =
        `<option value="all">全部子类</option>` +
        keys.map((k) => `<option value="${esc(k)}" ${current === k ? "selected" : ""}>${esc(subs[k])}</option>`).join("");
    } else {
      subSelect.classList.add("hidden");
    }
  } else {
    subSelect.classList.add("hidden");
  }

  const list = getFilteredMods(ctx);
  ctx.lastFilteredKeys = list.map((m) => m.mod_key);

  const enabledVisible = list.filter((m) => m.enabled).length;
  countLabel.textContent = `显示 ${list.length} 项（已启用 ${enabledVisible}）`;

  // Batch bar
  const selSize = ctx.selectedKeys.size;
  batchBar.classList.toggle("hidden", selSize === 0);
  if (selSize > 0) {
    batchCount.textContent = `已选中 ${selSize} 个 Mod`;
  }

  // View mode class
  const mode = ctx.viewMode || "grid";
  container.classList.toggle("grid-mode", mode === "grid");
  container.classList.toggle("list-mode", mode === "list");
  document.getElementById("btn-view-grid").classList.toggle("active", mode === "grid");
  document.getElementById("btn-view-list").classList.toggle("active", mode === "list");

  if (list.length === 0) {
    container.innerHTML = `
      <div class="empty-state" style="grid-column: 1 / -1;">
        <div class="empty-icon">📦</div>
        <div><strong>没有匹配的 Mod</strong></div>
        <div class="muted">尝试清除搜索/筛选条件，或直接拖入 .vpk / .zip 文件到窗口中安装</div>
      </div>
    `;
    return;
  }

  if (mode === "grid") {
    container.innerHTML = list.map((m) => renderCardHtml(ctx, m)).join("");
  } else {
    container.innerHTML = list.map((m) => renderRowHtml(ctx, m)).join("");
  }

  // Delegate events cleanly
  container.onclick = (e) => {
    const toggleInput = e.target.closest("input[data-action='toggle']");
    if (toggleInput) {
      e.stopPropagation();
      const mk = toggleInput.dataset.key;
      const nextVal = toggleInput.checked;
      ctx.toggleMods([mk], nextVal);
      return;
    }

    const checkBox = e.target.closest("input[data-action='select']");
    if (checkBox) {
      e.stopPropagation();
      const mk = checkBox.dataset.key;
      if (checkBox.checked) ctx.selectedKeys.add(mk);
      else ctx.selectedKeys.delete(mk);
      renderModsView(ctx);
      return;
    }

    const cmpBtn = e.target.closest("[data-action='compare']");
    if (cmpBtn) {
      e.stopPropagation();
      openConflictCompareModal(ctx, cmpBtn.dataset.key);
      return;
    }

    const favBtn = e.target.closest("button[data-action='fav']");
    if (favBtn) {
      e.stopPropagation();
      const mk = favBtn.dataset.key;
      const mod = ctx.getMod(mk);
      if (mod) ctx.updateMeta(mk, { favorite: !mod.favorite });
      return;
    }

    const card = e.target.closest("[data-mod-key]");
    if (!card) return;
    const mk = card.dataset.modKey;
    if (e.ctrlKey || e.metaKey) {
      if (ctx.selectedKeys.has(mk)) ctx.selectedKeys.delete(mk);
      else ctx.selectedKeys.add(mk);
      renderModsView(ctx);
    } else {
      ctx.openInspector(mk);
    }
  };
}

function renderCardHtml(ctx, m) {
  const isSel = ctx.selectedKeys.has(m.mod_key);
  const isInspect = ctx.inspectedKey === m.mod_key;
  const catLabel = getCategoryLabel(ctx, m.category);
  const subLabel = getSubcategoryLabel(ctx, m.category, m.subcategory);
  const icon = CAT_ICONS[m.category] || "📦";

  const thumbHtml = m.thumb_url
    ? `<img src="${esc(m.thumb_url)}" loading="lazy" alt="" />`
    : `<div class="mod-thumb-fallback cat-bg-${esc(m.category)}">
         <span style="font-size:26px;">${icon}</span>
         <span>${esc(catLabel)}</span>
       </div>`;

  const badges = [];
  if (m.conflict) {
    badges.push(`<button class="pill pill-conflict pill-clickable" data-action="compare" data-key="${esc(m.mod_key)}" title="点击并排对比全部 ${m.conflict.partners.length + 1} 个冲突项">⚡ 对比 ${m.conflict.partners.length + 1}项</button>`);
  }
  if (m.bundle_size >= 2) {
    badges.push(`<span class="pill pill-bundle" title="多卷合集：共 ${m.bundle_size} 卷，启停自动联动">🔗 ${m.bundle_size}卷</span>`);
  }
  if (m.has_vscript || m.has_weapon_script) {
    badges.push(`<span class="pill pill-script" title="含脚本或武器数值修改，官服对抗可能受限">⚠ 脚本</span>`);
  }
  if (m.ws_status === "removed") {
    badges.push(`<span class="pill pill-warn" title="Steam 创意工坊已下架，本地绝版留档">绝版</span>`);
  }
  if (m.parse_status !== "ok") {
    badges.push(`<span class="pill pill-danger">损坏</span>`);
  }

  const srcBadge =
    m.storage_location === "vault"
      ? `<span class="pill pill-vault">隔离库</span>`
      : m.source === "workshop"
      ? `<span class="pill pill-ws">工坊</span>`
      : `<span class="pill pill-local">本地</span>`;

  return `
    <article class="mod-card ${m.enabled ? "" : "is-disabled"} ${isSel ? "selected" : ""} ${isInspect ? "active-inspect" : ""}" data-mod-key="${esc(m.mod_key)}">
      <div class="mod-thumb-wrap">
        ${thumbHtml}
        <input type="checkbox" class="card-check" data-action="select" data-key="${esc(m.mod_key)}" ${isSel ? "checked" : ""} />
        ${m.priority_rank ? `<span class="card-rank" title="加载优先级（数字越小优先级越高）">#${m.priority_rank}</span>` : ""}
        <div class="card-badges-overlay">${badges.join("")}</div>
      </div>
      <div class="mod-card-body">
        <div class="mod-title-row">
          <div class="mod-title" title="${esc(m.display_title)}">${esc(m.display_title)}</div>
          <label class="switch" title="${m.enabled ? "点击禁用" : "点击启用"}">
            <input type="checkbox" data-action="toggle" data-key="${esc(m.mod_key)}" ${m.enabled ? "checked" : ""} />
            <span class="slider"></span>
          </label>
        </div>
        <div class="mod-sub" title="${esc(m.effects_text || m.filename)}">${esc(m.effects_text || (subLabel ? `${catLabel} · ${subLabel}` : catLabel))}</div>
        <div class="mod-meta-row">
          <div style="display:flex;align-items:center;gap:5px;min-width:0;overflow:hidden;">
            ${srcBadge}
            <span class="muted mono" style="font-size:11px;">${formatBytes(m.file_size)}</span>
          </div>
          <button class="icon-btn" data-action="fav" data-key="${esc(m.mod_key)}" title="${m.favorite ? "取消收藏" : "加入收藏"}" style="color:${m.favorite ? "#fbbf24" : "var(--text-2)"};">
            ${m.favorite ? "★" : "☆"}
          </button>
        </div>
      </div>
    </article>
  `;
}

function renderRowHtml(ctx, m) {
  const isSel = ctx.selectedKeys.has(m.mod_key);
  const isInspect = ctx.inspectedKey === m.mod_key;
  const catLabel = getCategoryLabel(ctx, m.category);
  const icon = CAT_ICONS[m.category] || "📦";
  const thumb = m.thumb_url
    ? `<img class="row-thumb" src="${esc(m.thumb_url)}" loading="lazy" alt="" />`
    : `<div class="row-thumb" style="display:flex;align-items:center;justify-content:center;font-size:15px;">${icon}</div>`;

  return `
    <div class="mod-row ${m.enabled ? "" : "is-disabled"} ${isSel ? "selected" : ""} ${isInspect ? "active-inspect" : ""}" data-mod-key="${esc(m.mod_key)}">
      <input type="checkbox" data-action="select" data-key="${esc(m.mod_key)}" ${isSel ? "checked" : ""} />
      ${thumb}
      <div style="min-width:0;">
        <div style="font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">
          ${m.priority_rank ? `<span class="mono" style="color:#4ade80;margin-right:6px;">#${m.priority_rank}</span>` : ""}
          ${m.favorite ? `<span style="color:#fbbf24;margin-right:4px;">★</span>` : ""}
          ${esc(m.display_title)}
        </div>
        <div class="muted mono" style="font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(m.filename)}</div>
      </div>
      <div><span class="pill pill-cat">${esc(catLabel)}</span></div>
      <div style="display:flex;gap:4px;flex-wrap:wrap;">
        ${m.conflict ? `<button class="pill pill-conflict pill-clickable" data-action="compare" data-key="${esc(m.mod_key)}" title="点击并排对比全部 ${m.conflict.partners.length + 1} 个冲突项">⚡ 对比 ${m.conflict.partners.length + 1}项</button>` : ""}
        ${m.bundle_size >= 2 ? `<span class="pill pill-bundle">🔗 ${m.bundle_size}卷</span>` : ""}
        ${m.has_vscript || m.has_weapon_script ? `<span class="pill pill-script">脚本</span>` : ""}
        ${m.storage_location === "vault" ? `<span class="pill pill-vault">隔离</span>` : ""}
      </div>
      <div class="muted mono" style="font-size:11.5px;text-align:right;">${formatBytes(m.file_size)}</div>
      <div style="text-align:right;">
        <label class="switch">
          <input type="checkbox" data-action="toggle" data-key="${esc(m.mod_key)}" ${m.enabled ? "checked" : ""} />
          <span class="slider"></span>
        </label>
      </div>
    </div>
  `;
}

export function bindBatchToolbar(ctx) {
  document.getElementById("btn-select-visible").addEventListener("click", () => {
    const keys = ctx.lastFilteredKeys || [];
    const allSelected = keys.length > 0 && keys.every((k) => ctx.selectedKeys.has(k));
    if (allSelected) {
      keys.forEach((k) => ctx.selectedKeys.delete(k));
    } else {
      keys.forEach((k) => ctx.selectedKeys.add(k));
    }
    renderModsView(ctx);
  });

  document.getElementById("batch-clear").addEventListener("click", () => {
    ctx.selectedKeys.clear();
    renderModsView(ctx);
  });

  document.getElementById("batch-enable").addEventListener("click", () => {
    ctx.toggleMods(Array.from(ctx.selectedKeys), true);
  });

  document.getElementById("batch-disable").addEventListener("click", () => {
    ctx.toggleMods(Array.from(ctx.selectedKeys), false);
  });

  document.getElementById("batch-category").addEventListener("click", () => {
    const keys = Array.from(ctx.selectedKeys);
    const options = (ctx.state.categories || [])
      .map((c) => `<option value="${esc(c.id)}">${esc(c.label)}</option>`)
      .join("");
    openModal({
      title: `批量修改分类 (${keys.length} 项)`,
      bodyHtml: `
        <div class="field-group">
          <label class="field-label">目标分类</label>
          <select id="m-batch-cat" class="select-input" style="width:100%;height:34px;">${options}</select>
        </div>
      `,
      confirmText: "应用分类",
      onConfirm: async (dialog) => {
        const cat = dialog.querySelector("#m-batch-cat").value;
        await ctx.batchMeta(keys, { custom_category: cat, custom_subcategory: "" });
        showToast(`已更新 ${keys.length} 个 Mod 的分类`);
      },
    });
  });

  document.getElementById("batch-tag").addEventListener("click", () => {
    const keys = Array.from(ctx.selectedKeys);
    openModal({
      title: `批量添加标签 (${keys.length} 项)`,
      bodyHtml: `
        <div class="field-group">
          <label class="field-label">标签名（例如：二次元、写实、常驻）</label>
          <input id="m-batch-tag" class="text-input" placeholder="输入标签名..." />
        </div>
      `,
      confirmText: "添加标签",
      onConfirm: async (dialog) => {
        const tag = dialog.querySelector("#m-batch-tag").value.trim();
        if (!tag) return false;
        await ctx.batchMeta(keys, { add_tag: tag });
        showToast(`已为 ${keys.length} 个 Mod 添加标签 #${tag}`);
      },
    });
  });

  document.getElementById("batch-bundle").addEventListener("click", () => {
    const keys = Array.from(ctx.selectedKeys);
    if (keys.length < 2) {
      showToast("请至少选中 2 个 Mod 才能设为同组联动", "warn");
      return;
    }
    openModal({
      title: `设为多卷联动分组 (${keys.length} 项)`,
      bodyHtml: `
        <div class="field-group">
          <label class="field-label">自定义分组名称（组内任意 Mod 启停时自动联动全组）</label>
          <input id="m-batch-bundle" class="text-input" placeholder="例如：某三方战役全套" />
        </div>
      `,
      confirmText: "绑定分组",
      onConfirm: async (dialog) => {
        const name = dialog.querySelector("#m-batch-bundle").value.trim();
        if (!name) return false;
        await ctx.batchMeta(keys, { bundle_id: `custom:${name}` });
        showToast(`已将 ${keys.length} 个 Mod 绑定至同组「${name}」`);
      },
    });
  });

  document.getElementById("batch-versus-safe").addEventListener("click", async () => {
    const keys = Array.from(ctx.selectedKeys);
    await ctx.batchMeta(keys, { safe_for_versus: true });
    showToast(`已将 ${keys.length} 个 Mod 加入对抗纯净白名单`);
  });

  document.getElementById("batch-ws-sync").addEventListener("click", async () => {
    const keys = Array.from(ctx.selectedKeys);
    setLoading(true, "正在从 Steam 创意工坊同步元数据...");
    try {
      const res = await callApi("sync_workshop", [keys, true]);
      ctx.applyState(res.state);
      showToast(`已同步 ${res.synced} 个工坊项目，下载 ${res.thumbs} 张预览图`);
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      setLoading(false);
    }
  });

  document.getElementById("batch-delete").addEventListener("click", () => {
    const keys = Array.from(ctx.selectedKeys);
    openModal({
      title: "确认永久删除本地 VPK 文件？",
      danger: true,
      confirmText: `确认删除 (${keys.length})`,
      bodyHtml: `<p class="muted">将从磁盘永久删除所选的 <b>${keys.length}</b> 个 Mod 文件（含多卷分块），此操作不可恢复。如果是创意工坊订阅项，Steam 下次启动可能会重新下载，建议同时在 Steam 取消订阅。</p>`,
      onConfirm: async () => {
        setLoading(true, "正在删除文件...");
        try {
          const res = await callApi("delete_mods", [keys]);
          ctx.selectedKeys.clear();
          ctx.closeInspector();
          ctx.applyState(res.state);
          showToast(`已删除 ${res.deleted_files.length} 个文件`);
        } catch (err) {
          showToast(err.message, "error");
        } finally {
          setLoading(false);
        }
      },
    });
  });
}
