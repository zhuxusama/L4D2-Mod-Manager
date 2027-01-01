/**
 * Right Inspector Drawer:
 * - Tab 1: Zero-invasion metadata editor + map chapter direct launcher
 * - Tab 2: Conflict breakdown & instant resolution
 * - Tab 3: Built-in read-only VPK file tree browser & single-file extractor
 */

import { callApi, esc, formatBytes, formatCount, formatTime, openModal, renderSteamBBCode, setLoading, showToast } from "./api.js";

const inspectCache = new Map();

export function renderInspector(ctx) {
  const drawer = document.getElementById("inspector-drawer");
  const mk = ctx.inspectedKey;
  if (!mk) {
    drawer.classList.add("hidden");
    drawer.innerHTML = "";
    return;
  }

  const m = ctx.getMod(mk);
  if (!m) {
    drawer.classList.add("hidden");
    return;
  }

  drawer.classList.remove("hidden");
  const tab = ctx.inspectorTab || "info";
  const conflictCount = m.conflict ? m.conflict.total_files : 0;

  drawer.innerHTML = `
    <div class="inspector-header">
      <div style="min-width:0;">
        <div style="font-weight:700;font-size:13.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;" title="${esc(m.display_title)}">${esc(m.display_title)}</div>
        <div class="muted mono" style="font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(m.mod_key)}</div>
      </div>
      <button id="insp-close" class="icon-btn" title="关闭详情 (Esc)">✕</button>
    </div>

    <div class="inspector-tabs">
      <button class="inspector-tab ${tab === "info" ? "active" : ""}" data-tab="info">信息与编辑</button>
      <button class="inspector-tab ${tab === "conflicts" ? "active" : ""}" data-tab="conflicts">
        冲突 ${conflictCount > 0 ? `<span class="pill pill-danger" style="margin-left:3px;">${conflictCount}</span>` : ""}
      </button>
      <button class="inspector-tab ${tab === "files" ? "active" : ""}" data-tab="files">VPK 文件树</button>
    </div>

    <div id="insp-body" class="inspector-body"></div>
  `;

  drawer.querySelector("#insp-close").addEventListener("click", () => ctx.closeInspector());
  drawer.querySelectorAll(".inspector-tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      ctx.inspectorTab = btn.dataset.tab;
      renderInspector(ctx);
    });
  });

  const body = drawer.querySelector("#insp-body");
  if (tab === "info") {
    renderInfoTab(ctx, m, body);
  } else if (tab === "conflicts") {
    renderConflictsTab(ctx, m, body);
  } else {
    renderFilesTab(ctx, m, body);
  }
}

function renderInfoTab(ctx, m, body) {
  const categories = ctx.state.categories || [];
  const selectedCat = m.category || "other";
  const catObj = categories.find((c) => c.id === selectedCat);
  const subs = (catObj && catObj.subcategories) || {};

  const mapChapters = m.map_chapters || [];
  const mapLaunchHtml =
    m.is_map && mapChapters.length > 0
      ? `
      <div class="card" style="padding:11px;gap:8px;background:var(--accent-soft);border-color:rgba(34,197,94,0.35);">
        <div style="font-weight:700;font-size:12.5px;color:#4ade80;">🗺 战役快捷直连 (${mapChapters.length} 章节)</div>
        <div style="display:flex;gap:6px;">
          <select id="insp-chapter-select" class="select-input" style="flex:1;">
            ${mapChapters.map((c, i) => `<option value="${esc(c.map)}">${i + 1}. ${esc(c.name)} (${esc(c.map)})</option>`).join("")}
          </select>
          <button id="insp-launch-map" class="btn btn-primary btn-sm">▶ 直进此关</button>
        </div>
      </div>`
      : "";

  const bundleHtml =
    m.bundle_size >= 2
      ? `<div class="pill pill-bundle" style="align-self:flex-start;">🔗 所属多卷组共 ${m.bundle_size} 卷（启停自动联动）</div>`
      : "";

  const effectsHtml =
    (m.effects || []).length > 0
      ? `
      <div class="effect-box">
        <div class="field-label" style="margin-bottom:5px;">🔍 实际修改内容（自动解析 VPK 内部文件）</div>
        <div style="display:flex;flex-wrap:wrap;gap:5px;">
          ${m.effects.map((ef) => `<span class="pill pill-ws">${esc(ef)}</span>`).join("")}
        </div>
      </div>`
      : "";

  let wsPanelHtml = "";
  if (m.workshop_id) {
    const isRemoved = m.ws_status === "removed" || m.ws_status === "banned";
    const statusBadge = isRemoved
      ? `<span class="pill pill-danger">⚠ 工坊已下架/绝版（本地留档）</span>`
      : m.ws_fetched_at > 0
      ? `<span class="pill pill-ok">✓ 已连创意工坊</span>`
      : `<span class="pill pill-warn">尚未同步工坊信息</span>`;

    const statsLine =
      m.ws_fetched_at > 0 && !isRemoved
        ? `<div class="ws-metrics-row">
             <span>👥 订阅 <b>${formatCount(m.ws_subscriptions)}</b></span>
             <span>⭐ 收藏 <b>${formatCount(m.ws_favorited)}</b></span>
             <span>🕒 更新 <b>${formatTime(m.ws_updated_at).slice(0, 10)}</b></span>
           </div>`
        : "";

    const wsTagsHtml =
      (m.ws_tags || []).length > 0
        ? `<div style="display:flex;flex-wrap:wrap;gap:4px;margin-top:4px;">
             ${m.ws_tags.map((t) => `<span class="pill pill-cat">${esc(t)}</span>`).join("")}
           </div>`
        : "";

    wsPanelHtml = `
      <div class="ws-card">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;">
          ${statusBadge}
          <button id="insp-sync-ws-one" class="btn btn-ghost btn-xs" title="从 Steam 创意工坊立即刷新此 Mod 的标题、简介与订阅数">↻ 刷新工坊</button>
        </div>
        ${statsLine}
        ${wsTagsHtml}
        <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:4px;">
          <button id="insp-open-steam" class="btn btn-blue btn-xs" style="flex:1;" title="直接在已登录的 Steam 客户端打开此工坊页（可看 R18/评论/取消订阅）">🎮 在 Steam 客户端打开</button>
          <button id="insp-open-ws" class="btn btn-secondary btn-xs" title="用默认浏览器打开工坊网页">🌐 网页</button>
        </div>
      </div>`;
  }

  body.innerHTML = `
    ${m.thumb_url ? `<div class="inspector-cover"><img src="${esc(m.thumb_url)}" alt="" /></div>` : ""}

    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
      <div style="display:flex;align-items:center;gap:8px;">
        <label class="switch">
          <input id="insp-toggle" type="checkbox" ${m.enabled ? "checked" : ""} />
          <span class="slider"></span>
        </label>
        <strong style="color:${m.enabled ? "#4ade80" : "var(--text-2)"};">${m.enabled ? `已启用 (优先级 #${m.priority_rank})` : "已禁用"}</strong>
      </div>
      <div style="display:flex;gap:6px;">
        <button id="insp-open-dir" class="btn btn-secondary btn-xs" title="在资源管理器中定位">📂 定位</button>
        ${ctx.state.settings.external_vpk_tool ? `<button id="insp-open-ext" class="btn btn-secondary btn-xs">外部打开</button>` : ""}
      </div>
    </div>

    ${effectsHtml}
    ${wsPanelHtml}
    ${bundleHtml}
    ${mapLaunchHtml}

    ${m.description ? `
      <div class="field-group">
        <label class="field-label">📖 工坊 / Mod 简介</label>
        <div id="insp-desc-box" class="bb-desc-box">${renderSteamBBCode(m.description)}</div>
      </div>` : ""}

    <div class="field-group">
      <label class="field-label">自定义显示标题（零侵入，绝不篡改原 VPK）</label>
      <input id="insp-custom-title" class="text-input" value="${esc(m.custom_title)}" placeholder="${esc(m.ws_title || m.vpk_title || m.filename)}" />
    </div>

    <div class="field-row">
      <div class="field-group">
        <label class="field-label">分类</label>
        <select id="insp-cat" class="select-input" style="width:100%;">
          ${categories.map((c) => `<option value="${esc(c.id)}" ${c.id === selectedCat ? "selected" : ""}>${esc(c.label)}</option>`).join("")}
        </select>
      </div>
      <div class="field-group">
        <label class="field-label">子分类</label>
        <select id="insp-subcat" class="select-input" style="width:100%;">
          <option value="">自动 / 无</option>
          ${Object.entries(subs).map(([k, v]) => `<option value="${esc(k)}" ${k === m.subcategory ? "selected" : ""}>${esc(v)}</option>`).join("")}
        </select>
      </div>
    </div>

    <div class="field-group">
      <label class="field-label">归属角色 / 武器槽位（留空自动识别，可手动改归任意官方或自定义槽位）</label>
      <div style="display:flex;gap:6px;">
        <select id="insp-slot-select" class="select-input" style="flex:1;">
          <option value="">自动识别 (${esc((m.auto_slots || []).join(", ") || "other")})</option>
          ${(ctx.state.slots || [])
            .map((sl) => {
              const label = sl.name === sl.cn ? sl.cn : `${sl.cn} (${sl.name})`;
              const selected = (m.custom_slots || []).length === 1 && m.custom_slots[0] === sl.id ? "selected" : "";
              return `<option value="${esc(sl.id)}" ${selected}>[${esc(sl.tag || sl.group)}] ${esc(label)}</option>`;
            })
            .join("")}
        </select>
      </div>
    </div>

    <div class="field-group">
      <label class="field-label">自定义标签（回车添加）</label>
      <div id="insp-tags-wrap" style="display:flex;flex-wrap:wrap;gap:5px;margin-bottom:4px;">
        ${(m.tags || []).map((t) => `<span class="tag-chip active" data-rm-tag="${esc(t)}">#${esc(t)} ✕</span>`).join("")}
      </div>
      <input id="insp-tag-input" class="text-input" placeholder="输入标签按 Enter 添加..." />
    </div>

    <div class="field-group">
      <label class="field-label">多卷联动组 ID（留空使用自动识别）</label>
      <input id="insp-bundle" class="text-input" value="${esc(m.bundle_id)}" placeholder="${esc(m.bundle_auto_key || "未分组")}" />
    </div>

    <div style="display:flex;gap:16px;align-items:center;">
      <label style="display:flex;align-items:center;gap:6px;cursor:pointer;">
        <input id="insp-fav" type="checkbox" ${m.favorite ? "checked" : ""} /> 收藏星标
      </label>
      <label style="display:flex;align-items:center;gap:6px;cursor:pointer;" title="开启「对抗纯净模式」时保留此 Mod">
        <input id="insp-versus" type="checkbox" ${m.safe_for_versus ? "checked" : ""} /> 🛡 对抗纯净白名单
      </label>
    </div>

    <div class="field-group">
      <label class="field-label">个人备注</label>
      <textarea id="insp-notes" class="textarea-input" placeholder="记录这个 Mod 的特点、按键、搭配建议...">${esc(m.notes)}</textarea>
    </div>

    <div style="display:flex;gap:8px;">
      <button id="insp-save" class="btn btn-primary btn-sm" style="flex:1;">💾 保存元数据</button>
      <button id="insp-delete" class="btn btn-danger btn-sm">🗑 删除文件</button>
    </div>

    <div class="kv-table">
      <div class="kv-k">文件名</div><div class="kv-v mono">${esc(m.filename)}</div>
      <div class="kv-k">来源/位置</div><div class="kv-v">${m.source === "workshop" ? "Steam 创意工坊" : "本地手动安装"} / ${m.storage_location === "vault" ? "隔离仓库" : "addons 目录"}</div>
      ${m.workshop_id ? `<div class="kv-k">工坊 ID</div><div class="kv-v mono">${esc(m.workshop_id)}</div>` : ""}
      <div class="kv-k">体积/文件数</div><div class="kv-v mono">${formatBytes(m.file_size)} / ${m.entry_count} 个内部文件</div>
      <div class="kv-k">作者</div><div class="kv-v">${esc(m.author || "-")}</div>
      <div class="kv-k">版本</div><div class="kv-v">${esc(m.version || "-")}</div>
      <div class="kv-k">修改时间</div><div class="kv-v mono">${formatTime(m.mtime)}</div>
      <div class="kv-k">内容指纹</div><div class="kv-v mono">${esc((m.content_hash || "").slice(0, 16) || "-")}</div>
    </div>
  `;

  // Bind controls
  body.querySelector("#insp-toggle").addEventListener("change", (e) => {
    ctx.toggleMods([m.mod_key], e.target.checked);
  });

  body.querySelector("#insp-open-dir").addEventListener("click", async () => {
    try {
      await callApi("open_mod_location", [m.mod_key]);
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  const steamBtn = body.querySelector("#insp-open-steam");
  if (steamBtn) {
    steamBtn.addEventListener("click", () => {
      callApi("open_url", [`steam://url/CommunityFilePage/${m.workshop_id}`]).catch((e) => showToast(e.message, "error"));
    });
  }

  const wsBtn = body.querySelector("#insp-open-ws");
  if (wsBtn) {
    wsBtn.addEventListener("click", () => {
      callApi("open_url", [`https://steamcommunity.com/sharedfiles/filedetails/?id=${m.workshop_id}`]).catch((e) => showToast(e.message, "error"));
    });
  }

  const syncOneBtn = body.querySelector("#insp-sync-ws-one");
  if (syncOneBtn) {
    syncOneBtn.addEventListener("click", async () => {
      setLoading(true, `正在从 Steam 同步 #${m.workshop_id}...`);
      try {
        const res = await callApi("sync_workshop", [[m.mod_key], true, false]);
        ctx.applyState(res.state);
        showToast(res.removed ? "该工坊条目已下架或设为私密（已标记为绝版留档）" : "已刷新工坊标题、简介与订阅信息");
      } catch (err) {
        showToast(err.message, "error");
      } finally {
        setLoading(false);
      }
    });
  }

  const descBox = body.querySelector("#insp-desc-box");
  if (descBox) {
    descBox.addEventListener("click", (e) => {
      const a = e.target.closest("a[data-ext-url]");
      if (!a) return;
      e.preventDefault();
      callApi("open_url", [a.dataset.extUrl]).catch((err) => showToast(err.message, "error"));
    });
  }

  const extBtn = body.querySelector("#insp-open-ext");
  if (extBtn) {
    extBtn.addEventListener("click", () => {
      callApi("open_mod_external", [m.mod_key]).catch((e) => showToast(e.message, "error"));
    });
  }

  const mapBtn = body.querySelector("#insp-launch-map");
  if (mapBtn) {
    mapBtn.addEventListener("click", async () => {
      const mapName = body.querySelector("#insp-chapter-select").value;
      try {
        if (!m.enabled) {
          await ctx.toggleMods([m.mod_key], true);
        }
        await callApi("launch_game", [mapName]);
        showToast(`正在启动 L4D2 并直进地图 ${mapName}`);
      } catch (err) {
        showToast(err.message, "error");
      }
    });
  }

  // Dynamic subcategory dropdown refresh
  const catSel = body.querySelector("#insp-cat");
  const subSel = body.querySelector("#insp-subcat");
  catSel.addEventListener("change", () => {
    const chosen = categories.find((c) => c.id === catSel.value);
    const nextSubs = (chosen && chosen.subcategories) || {};
    subSel.innerHTML =
      `<option value="">自动 / 无</option>` +
      Object.entries(nextSubs).map(([k, v]) => `<option value="${esc(k)}">${esc(v)}</option>`).join("");
  });

  // Tag editing
  let currentTags = [...(m.tags || [])];
  const tagsWrap = body.querySelector("#insp-tags-wrap");
  const tagInput = body.querySelector("#insp-tag-input");
  const renderTagPills = () => {
    tagsWrap.innerHTML = currentTags
      .map((t) => `<span class="tag-chip active" data-rm-tag="${esc(t)}">#${esc(t)} ✕</span>`)
      .join("");
  };
  tagsWrap.addEventListener("click", (e) => {
    const chip = e.target.closest("[data-rm-tag]");
    if (!chip) return;
    currentTags = currentTags.filter((t) => t !== chip.dataset.rmTag);
    renderTagPills();
  });
  tagInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      const val = tagInput.value.trim();
      if (val && !currentTags.includes(val)) {
        currentTags.push(val);
        renderTagPills();
      }
      tagInput.value = "";
    }
  });

  body.querySelector("#insp-save").addEventListener("click", async () => {
    const newCat = catSel.value;
    const newSub = subSel.value;
    const chosenSlot = body.querySelector("#insp-slot-select").value;
    const patch = {
      custom_title: body.querySelector("#insp-custom-title").value.trim(),
      custom_category: newCat === m.auto_category ? "" : newCat,
      custom_subcategory: newSub === m.auto_subcategory && newCat === m.auto_category ? "" : newSub,
      custom_slots: chosenSlot ? [chosenSlot] : [],
      notes: body.querySelector("#insp-notes").value,
      favorite: body.querySelector("#insp-fav").checked,
      safe_for_versus: body.querySelector("#insp-versus").checked,
      bundle_id: body.querySelector("#insp-bundle").value.trim(),
      tags: currentTags,
    };
    await ctx.updateMeta(m.mod_key, patch);
    showToast("元数据已保存（未修改原 VPK 文件）");
  });

  body.querySelector("#insp-delete").addEventListener("click", () => {
    openModal({
      title: `确认删除「${m.display_title}」？`,
      danger: true,
      confirmText: "永久删除",
      bodyHtml: `<p class="muted">将从磁盘永久删除 <code class="mono">${esc(m.filename)}</code>，此操作不可撤销。</p>`,
      onConfirm: async () => {
        setLoading(true, "正在删除...");
        try {
          const res = await callApi("delete_mods", [[m.mod_key]]);
          ctx.closeInspector();
          ctx.applyState(res.state);
          showToast("文件已删除");
        } catch (err) {
          showToast(err.message, "error");
        } finally {
          setLoading(false);
        }
      },
    });
  });
}

/**
 * Open a wide side-by-side visual comparison modal showing ALL enabled mods
 * that share contested file(s) with `focusModKey`, so the user can compare
 * large covers directly and pick 1 to keep in a single click.
 */
export function openConflictCompareModal(ctx, focusModKey) {
  const focusMod = ctx.getMod(focusModKey);
  if (!focusMod || !focusMod.conflict) {
    showToast("该 Mod 当前没有文件冲突", "info");
    return;
  }

  const conf = focusMod.conflict;
  const allKeys = [focusMod.mod_key, ...(conf.partners || [])];
  const competitors = Array.from(new Set(allKeys))
    .map((k) => ctx.getMod(k))
    .filter((x) => x && x.enabled)
    .sort((a, b) => (a.priority_rank || 99999) - (b.priority_rank || 99999));

  if (competitors.length < 2) {
    showToast("已无冲突项需要比较", "info");
    return;
  }

  const memberKeys = competitors.map((x) => x.mod_key);
  const memberJson = esc(JSON.stringify(memberKeys));
  const files = conf.files || [];

  const { dialog, close } = openModal({
    title: `⚡ 冲突大图对比选留（共 ${competitors.length} 个 Mod 争抢同一资源）`,
    wide: true,
    hideConfirm: true,
    bodyHtml: `
      <div style="display:flex;flex-direction:column;gap:12px;">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;background:var(--bg-0);border:1px solid var(--border);border-radius:8px;padding:9px 12px;">
          <div style="font-size:12.5px;color:var(--text-1);">
            下方 <b>${competitors.length}</b> 个已启用 Mod 都在改同一个文件，游戏里只有排最前面的 <b>#1</b> 会生效。
            看封面挑你最想要的，点 <span class="pill pill-ok">✓ 只留这个</span> 即可自动关掉其余 ${competitors.length - 1} 个！
          </div>
          <details>
            <summary style="cursor:pointer;font-size:12px;color:var(--blue);font-weight:600;">查看争抢的 ${conf.total_files} 个文件 ▾</summary>
            <div class="conflict-files" style="margin-top:6px;min-width:260px;">
              ${files.map((f) => `<div>${esc(f)}</div>`).join("")}
              ${conf.truncated ? `<div class="muted">... 还有更多文件</div>` : ""}
            </div>
          </details>
        </div>

        <div class="compare-grid">
          ${competitors
            .map((m, idx) => {
              const isWin = idx === 0;
              const isFocus = m.mod_key === focusMod.mod_key;
              const thumb = m.thumb_url
                ? `<img src="${esc(m.thumb_url)}" alt="" />`
                : `<div class="mod-thumb-fallback"><span>📦</span></div>`;
              return `
                <div class="compare-card ${isWin ? "is-winner" : ""} ${isFocus ? "is-focus" : ""}">
                  <div class="compare-cover">
                    ${thumb}
                    <span class="cg-rank-badge ${isWin ? "badge-win" : "badge-lose"}">
                      ${isWin ? `🏆 当前生效 #${m.priority_rank}` : `被覆盖 #${m.priority_rank}`}
                    </span>
                    ${isFocus ? `<span class="compare-focus-tag">当前选中</span>` : ""}
                  </div>
                  <div class="compare-body">
                    <div class="compare-title" title="${esc(m.display_title)}">${esc(m.display_title)}</div>
                    <div class="muted mono" style="font-size:11px;display:flex;justify-content:space-between;gap:6px;">
                      <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(m.effects_text || m.filename)}</span>
                      <span style="flex-shrink:0;">${formatBytes(m.file_size)}</span>
                    </div>
                    ${m.ws_subscriptions > 0 ? `<div class="muted" style="font-size:11px;">👥 ${formatCount(m.ws_subscriptions)} 订阅</div>` : ""}
                    <div style="display:flex;gap:6px;margin-top:auto;padding-top:8px;">
                      <button class="btn btn-primary btn-sm" style="flex:1;" data-cmp-act="keep_only" data-target="${esc(m.mod_key)}" data-members="${memberJson}">✓ 只留这个</button>
                      ${!isWin ? `<button class="btn btn-blue btn-sm" data-cmp-act="promote_top" data-target="${esc(m.mod_key)}" data-members="${memberJson}" title="不禁用其余项，仅将此项提到最前生效">⬆ 排最前</button>` : ""}
                      <button class="btn btn-ghost btn-sm" data-cmp-act="disable_one" data-target="${esc(m.mod_key)}" data-members="${memberJson}" title="仅关闭此项">关</button>
                    </div>
                  </div>
                </div>
              `;
            })
            .join("")}
        </div>
      </div>
    `,
  });

  dialog.addEventListener("click", async (e) => {
    const btn = e.target.closest("button[data-cmp-act]");
    if (!btn) return;
    const act = btn.dataset.cmpAct;
    const target = btn.dataset.target;
    const members = JSON.parse(btn.dataset.members || "[]");

    setLoading(true, act === "keep_only" ? "正在保留所选并关闭冲突对手..." : "正在调整状态...");
    try {
      let st;
      if (act === "disable_one") {
        st = await callApi("set_mods_enabled", [[target], false, false]);
      } else {
        st = await callApi("resolve_conflict_group", [act, members, target]);
      }
      ctx.applyState(st);
      if (act === "keep_only") {
        close();
        showToast("已只保留你选中的 Mod，冲突已全部清除！");
      } else {
        // Re-open refreshed comparison if still >= 2 active competitors
        const remaining = members.filter((k) => {
          const rm = ctx.getMod(k);
          return rm && rm.enabled && rm.conflict;
        });
        if (remaining.length >= 2) {
          openConflictCompareModal(ctx, remaining[0]);
        } else {
          close();
          showToast("冲突已解决！");
        }
      }
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      setLoading(false);
    }
  });
}

function renderConflictsTab(ctx, m, body) {
  if (!m.enabled) {
    body.innerHTML = `<div class="empty-state"><div class="empty-icon">💤</div><div>当前 Mod 未启用，不参与冲突计算</div></div>`;
    return;
  }
  if (!m.conflict) {
    body.innerHTML = `<div class="empty-state"><div class="empty-icon">✅</div><div><strong>零冲突</strong></div><div class="muted">与当前所有已启用 Mod 没有任何文件路径重叠</div></div>`;
    return;
  }

  const conf = m.conflict;
  const allKeys = [m.mod_key, ...(conf.partners || [])];
  const competitors = Array.from(new Set(allKeys))
    .map((k) => ctx.getMod(k))
    .filter((x) => x && x.enabled)
    .sort((a, b) => (a.priority_rank || 99999) - (b.priority_rank || 99999));

  const memberJson = esc(JSON.stringify(competitors.map((x) => x.mod_key)));
  const files = conf.files || [];

  body.innerHTML = `
    <div style="display:flex;flex-direction:column;gap:10px;">
      <button id="insp-open-compare" class="btn btn-primary btn-sm" style="width:100%;">
        ⛶ 弹出大图并排对比全部 ${competitors.length} 个冲突项
      </button>

      <details open>
        <summary style="cursor:pointer;font-size:12px;color:var(--text-1);font-weight:600;">
          争抢的重叠文件 (${conf.total_files})
        </summary>
        <div class="conflict-files" style="margin-top:6px;">
          ${files.map((f) => `<div>${esc(f)}</div>`).join("")}
          ${conf.truncated ? `<div class="muted">... 还有更多文件</div>` : ""}
        </div>
      </details>

      <div class="nav-label" style="padding:0;">同组全部竞争对手 (${competitors.length} 个，按优先级从高到低)</div>

      ${competitors
        .map((cm, idx) => {
          const isWin = idx === 0;
          const isSelf = cm.mod_key === m.mod_key;
          return `
            <div class="conflict-card ${isWin ? "sev-low" : "sev-high"}" style="gap:7px;">
              <div style="display:flex;gap:8px;align-items:center;">
                ${cm.thumb_url
                  ? `<img src="${esc(cm.thumb_url)}" style="width:68px;height:40px;object-fit:cover;border-radius:5px;border:1px solid var(--border);flex-shrink:0;" alt="" />`
                  : ""}
                <div style="min-width:0;flex:1;">
                  <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;margin-bottom:2px;">
                    <span class="pill ${isWin ? "pill-ok" : "pill-danger"}">
                      ${isWin ? `🏆 生效 #${cm.priority_rank}` : `⚡ 被盖 #${cm.priority_rank}`}
                    </span>
                    ${isSelf ? `<span class="pill pill-ws">当前项</span>` : ""}
                  </div>
                  <div style="font-weight:600;font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;" title="${esc(cm.display_title)}">${esc(cm.display_title)}</div>
                </div>
              </div>
              <div style="display:flex;gap:5px;flex-wrap:wrap;">
                <button class="btn btn-primary btn-xs" style="flex:1;" data-iact="keep_only" data-target="${esc(cm.mod_key)}" data-members="${memberJson}">✓ 只留这个</button>
                ${!isWin ? `<button class="btn btn-blue btn-xs" data-iact="promote_top" data-target="${esc(cm.mod_key)}" data-members="${memberJson}">⬆ 排最前</button>` : ""}
                <button class="btn btn-ghost btn-xs" data-iact="disable_one" data-target="${esc(cm.mod_key)}" data-members="${memberJson}">禁用</button>
              </div>
            </div>
          `;
        })
        .join("")}
    </div>
  `;

  body.querySelector("#insp-open-compare").addEventListener("click", () => {
    openConflictCompareModal(ctx, m.mod_key);
  });

  body.onclick = async (e) => {
    const btn = e.target.closest("button[data-iact]");
    if (!btn) return;
    const act = btn.dataset.iact;
    const target = btn.dataset.target;
    const members = JSON.parse(btn.dataset.members || "[]");
    setLoading(true, "正在处理冲突...");
    try {
      let st;
      if (act === "disable_one") {
        st = await callApi("set_mods_enabled", [[target], false, false]);
      } else {
        st = await callApi("resolve_conflict_group", [act, members, target]);
      }
      ctx.applyState(st);
      showToast(act === "keep_only" ? "已只保留所选 Mod，同组冲突已清除！" : "冲突处理已生效");
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      setLoading(false);
    }
  };
}

async function renderFilesTab(ctx, m, body) {
  body.innerHTML = `<div class="empty-state"><div class="loading-spinner"></div><div>正在读取 VPK 目录树...</div></div>`;
  try {
    let data = inspectCache.get(m.mod_key);
    if (!data) {
      data = await callApi("inspect_mod", [m.mod_key]);
      inspectCache.set(m.mod_key, data);
    }

    body.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
        <span class="pill pill-cat">VPK v${data.vpk_version} · ${data.entry_count} 个文件</span>
        <input id="tree-filter" class="text-input" style="max-width:190px;height:28px;" placeholder="过滤内部路径..." />
      </div>
      <div id="vpk-tree-host" class="vpk-tree"></div>
      ${data.addoninfo_raw ? `
        <details open>
          <summary style="cursor:pointer;font-weight:600;margin-bottom:6px;">📄 addoninfo.txt 原文</summary>
          <pre class="raw-code">${esc(data.addoninfo_raw)}</pre>
        </details>` : ""}
      ${(data.missions_raw || []).map((ms) => `
        <details>
          <summary style="cursor:pointer;font-weight:600;margin-bottom:6px;">🗺 ${esc(ms.path)}</summary>
          <pre class="raw-code">${esc(ms.text)}</pre>
        </details>`).join("")}
    `;

    const host = body.querySelector("#vpk-tree-host");
    const renderTree = (filterText = "") => {
      const q = filterText.trim().toLowerCase();
      host.innerHTML = renderTreeNode(data.tree, q, 0);
    };
    renderTree("");

    body.querySelector("#tree-filter").addEventListener("input", (e) => {
      renderTree(e.target.value);
    });

    host.addEventListener("click", async (e) => {
      const btn = e.target.closest("button[data-extract]");
      if (!btn) return;
      const entryPath = btn.dataset.extract;
      try {
        const res = await callApi("extract_vpk_entry", [m.mod_key, entryPath]);
        if (!res.cancelled) {
          showToast(`已提取到 ${res.extracted_to}`);
        }
      } catch (err) {
        showToast(err.message, "error");
      }
    });
  } catch (err) {
    body.innerHTML = `<div class="empty-state"><div class="empty-icon">❌</div><div>读取 VPK 失败：${esc(err.message)}</div></div>`;
  }
}

function renderTreeNode(node, query, depth) {
  if (node.type === "file") {
    if (query && !node.norm_path.includes(query)) return "";
    return `
      <div class="tree-file">
        <span title="${esc(node.path)}" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">📄 ${esc(node.name)}</span>
        <span style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
          <span class="muted">${formatBytes(node.size)}</span>
          <button class="btn btn-ghost btn-xs" style="height:20px;padding:0 6px;" data-extract="${esc(node.path)}" title="提取单个文件">提取</button>
        </span>
      </div>
    `;
  }

  const childrenHtml = (node.children || []).map((c) => renderTreeNode(c, query, depth + 1)).filter(Boolean).join("");
  if (query && !childrenHtml) return "";

  const isOpen = depth < 2 || Boolean(query);
  return `
    <details class="tree-dir" ${isOpen ? "open" : ""}>
      <summary>📁 ${esc(node.name)} <span class="muted">(${node.file_count} · ${formatBytes(node.size)})</span></summary>
      <div class="tree-children">${childrenHtml}</div>
    </details>
  `;
}
