/**
 * Settings & Backups View:
 * - Auto-detected Steam L4D2 library picker
 * - Soft (addonlist.txt) vs Hard Isolation Vault (+ NTFS hardlink) mode
 * - addonlist.txt Read-Only lock & rolling backup restore
 * - Game launch arguments & external VPK tool config
 */

import { callApi, esc, formatBytes, formatTime, openModal, setLoading, showToast } from "./api.js";

const COMMON_LAUNCH_FLAGS = [
  { flag: "-novid", label: "跳过开场动画 (-novid)" },
  { flag: "-console", label: "启用控制台 (-console)" },
  { flag: "-high", label: "高进程优先级 (-high)" },
  { flag: "-lv", label: "低暴力 / 尸体立刻消失 (-lv)" },
  { flag: "-windowed", label: "窗口化 (-windowed)" },
  { flag: "-noborder", label: "无边框 (-noborder)" },
];

export async function renderSettingsView(ctx) {
  const host = document.getElementById("view-settings");
  const s = ctx.state.settings || {};
  const candidates = ctx.detectedInstallations || [];
  let backups = [];
  if (ctx.state.configured) {
    try {
      backups = await callApi("list_backups", []);
    } catch {
      backups = [];
    }
  }

  const activeFlags = new Set(s.launch_options || []);

  host.innerHTML = `
    <div class="page-scroll">
      <div class="page-header">
        <div>
          <div class="page-title">设置与备份管理</div>
          <div class="page-sub">自动识别多盘 Steam 库 · 支持软开关 / 同盘硬隔离双模式 · 每次改动自动滚动备份</div>
        </div>
      </div>

      <!-- 1. Game Path -->
      <div class="card">
        <div class="card-title">🎮 Left 4 Dead 2 游戏目录</div>
        ${candidates.length > 0 ? `
          <div style="display:flex;flex-direction:column;gap:6px;">
            <div class="field-label">已自动探测到本机 Steam 游戏库（点击一键切换）：</div>
            ${candidates.map((c) => {
              const isCur = (s.l4d2_dir || "").toLowerCase() === c.l4d2_dir.toLowerCase();
              return `
                <div class="candidate-item ${isCur ? "active-path" : ""}">
                  <div>
                    <div class="mono" style="font-weight:600;">${esc(c.l4d2_dir)}</div>
                    <div class="muted" style="font-size:11.5px;">
                      ${c.has_exe ? "✅ 含 left4dead2.exe" : "⚠ 未见主程序"} · ${c.vpk_count} 个 VPK 文件
                    </div>
                  </div>
                  <button class="btn btn-sm ${isCur ? "btn-primary" : "btn-secondary"}" data-pick-cand="${esc(c.l4d2_dir)}">
                    ${isCur ? "当前使用中" : "切换到此目录"}
                  </button>
                </div>
              `;
            }).join("")}
          </div>` : ""}

        <div class="field-group">
          <label class="field-label">当前目录（可指定 Left 4 Dead 2 或 left4dead2 子目录）</label>
          <div style="display:flex;gap:8px;">
            <input id="set-l4d2-dir" class="text-input mono" value="${esc(s.l4d2_dir || "")}" placeholder="例如 D:\\SteamLibrary\\steamapps\\common\\Left 4 Dead 2\\left4dead2" />
            <button id="set-browse-l4d2" class="btn btn-secondary">浏览...</button>
            <button id="set-save-l4d2" class="btn btn-primary">应用并扫描</button>
          </div>
        </div>
      </div>

      <!-- 2. Disable Mode & Vault -->
      <div class="card">
        <div class="card-title">🗄 禁用机制 & 防爆内存隔离模式</div>
        <div class="field-row">
          <label class="candidate-item" style="cursor:pointer;">
            <div>
              <div><strong>软开关模式（推荐默认）</strong></div>
              <div class="muted" style="font-size:11.5px;">仅改写 addonlist.txt 的 1/0 与排序，秒切、零文件移动、不惧占用</div>
            </div>
            <input type="radio" name="disable_mode" value="addonlist" ${s.disable_mode !== "vault" ? "checked" : ""} />
          </label>
          <label class="candidate-item" style="cursor:pointer;">
            <div>
              <div><strong>同盘硬隔离仓库模式 (Vault)</strong></div>
              <div class="muted" style="font-size:11.5px;">禁用项移出 addons/ 防止装几百个包时游戏启动闪退（同盘瞬移）</div>
            </div>
            <input type="radio" name="disable_mode" value="vault" ${s.disable_mode === "vault" ? "checked" : ""} />
          </label>
        </div>

        <div class="field-group">
          <label class="field-label">隔离仓库路径（建议与游戏同盘，实现 0 耗时瞬移 / NTFS 硬链接）</label>
          <div style="display:flex;gap:8px;">
            <input id="set-vault-dir" class="text-input mono" value="${esc(s.vault_dir || "")}" />
            <button id="set-browse-vault" class="btn btn-secondary">浏览...</button>
            <button id="set-restore-vault" class="btn btn-ghost" title="将隔离库中全部 VPK 迁回 addons/ 并设为禁用">全部迁回 addons</button>
          </div>
        </div>

        <div style="display:flex;flex-direction:column;gap:8px;">
          <label style="display:flex;align-items:center;gap:8px;cursor:pointer;">
            <input id="set-hardlink" type="checkbox" ${s.vault_use_hardlink ? "checked" : ""} />
            隔离模式启用时优先使用 <b>NTFS 硬链接</b>（0 拷贝、不占双倍磁盘，仓库保留主副本）
          </label>
          <label style="display:flex;align-items:center;gap:8px;cursor:pointer;">
            <input id="set-lock-ro" type="checkbox" ${s.lock_addonlist_readonly ? "checked" : ""} />
            每次写入后自动给 <code>addonlist.txt</code> 加上 <b>Windows 只读锁</b>（防止游戏启动打乱你的覆盖优先级）
          </label>
          <label style="display:flex;align-items:center;gap:8px;cursor:pointer;">
            <input id="set-auto-bundle" type="checkbox" ${s.auto_bundle_maps !== false ? "checked" : ""} />
            多卷地图 / 绑组 Mod 启停时自动全组联动（杜绝漏勾 Part 2 进图紫黑格子）
          </label>
        </div>
      </div>

      <!-- 3. Launch Options & External Tool -->
      <div class="card">
        <div class="card-title">🚀 游戏启动参数 & 外部工具</div>
        <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:8px;">
          ${COMMON_LAUNCH_FLAGS.map((f) => `
            <label style="display:flex;align-items:center;gap:6px;cursor:pointer;">
              <input type="checkbox" class="launch-flag-cb" value="${esc(f.flag)}" ${activeFlags.has(f.flag) ? "checked" : ""} />
              <span>${esc(f.label)}</span>
            </label>
          `).join("")}
        </div>
        <div class="field-row">
          <div class="field-group">
            <label class="field-label">额外自定义启动参数</label>
            <input id="set-custom-args" class="text-input mono" value="${esc(s.custom_launch_args || "")}" placeholder="如 -tickrate 100 +sv_consistency 0" />
          </div>
          <div class="field-group">
            <label class="field-label">外部 VPK 工具（可选，如 GCFScape.exe）</label>
            <div style="display:flex;gap:6px;">
              <input id="set-ext-tool" class="text-input mono" value="${esc(s.external_vpk_tool || "")}" placeholder="已内置文件树，可留空" />
              <button id="set-browse-tool" class="btn btn-secondary btn-sm">选择</button>
            </div>
          </div>
        </div>
        <div style="display:flex;gap:8px;">
          <button id="set-save-all" class="btn btn-primary">💾 保存以上设置</button>
          <button id="set-clean-thumbs" class="btn btn-ghost">🧹 清理孤立缩略图缓存</button>
        </div>
      </div>

      <!-- 4. Rolling Backups -->
      <div class="card">
        <div class="card-title">🕒 addonlist.txt 自动滚动备份历史 (${backups.length})</div>
        ${backups.length === 0
          ? `<div class="muted">暂无备份记录。每次修改 Mod 启停或顺序前都会自动保存一份快照。</div>`
          : `<table class="data-table">
              <thead><tr><th>备份文件名</th><th>时间</th><th>大小</th><th>操作</th></tr></thead>
              <tbody>
                ${backups.map((b) => `
                  <tr>
                    <td class="mono">${esc(b.filename)}</td>
                    <td class="mono muted">${formatTime(b.mtime)}</td>
                    <td class="mono muted">${formatBytes(b.size)}</td>
                    <td><button class="btn btn-secondary btn-xs" data-restore-bak="${esc(b.filename)}">↩ 恢复此备份</button></td>
                  </tr>
                `).join("")}
              </tbody>
            </table>`}
      </div>
    </div>
  `;

  // Candidate switchers
  host.querySelectorAll("button[data-pick-cand]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const targetDir = btn.dataset.pickCand;
      setLoading(true, "正在切换游戏目录并扫描...");
      try {
        await callApi("update_settings", [{ l4d2_dir: targetDir }]);
        const scanRes = await callApi("scan_mods", [false]);
        ctx.applyState(scanRes.state);
        showToast(`已切换目录并扫描完成（共 ${scanRes.scan_stats.total} 个 Mod）`);
        renderSettingsView(ctx);
      } catch (err) {
        showToast(err.message, "error");
      } finally {
        setLoading(false);
      }
    });
  });

  host.querySelector("#set-browse-l4d2").addEventListener("click", async () => {
    try {
      const res = await callApi("pick_folder", ["l4d2_dir"]);
      if (!res.cancelled && res.path) {
        host.querySelector("#set-l4d2-dir").value = res.settings.l4d2_dir;
        const scanRes = await callApi("scan_mods", [false]);
        ctx.applyState(scanRes.state);
        showToast("已更新游戏目录并完成扫描");
        renderSettingsView(ctx);
      }
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  host.querySelector("#set-save-l4d2").addEventListener("click", async () => {
    const val = host.querySelector("#set-l4d2-dir").value.trim();
    if (!val) return;
    setLoading(true, "正在保存目录并扫描...");
    try {
      await callApi("update_settings", [{ l4d2_dir: val }]);
      const scanRes = await callApi("scan_mods", [false]);
      ctx.applyState(scanRes.state);
      showToast(`目录已更新，扫描到 ${scanRes.scan_stats.total} 个 Mod`);
      renderSettingsView(ctx);
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      setLoading(false);
    }
  });

  host.querySelector("#set-browse-vault").addEventListener("click", async () => {
    try {
      const res = await callApi("pick_folder", ["vault_dir"]);
      if (!res.cancelled && res.path) {
        host.querySelector("#set-vault-dir").value = res.path;
        ctx.applyState(res.state);
        showToast("已更新隔离仓库路径");
      }
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  host.querySelector("#set-restore-vault").addEventListener("click", () => {
    openModal({
      title: "将隔离仓库中全部 Mod 迁回 addons/？",
      confirmText: "全部迁回",
      bodyHtml: `<p class="muted">将把隔离仓库中的所有 VPK 移回 <code>left4dead2/addons/</code>（保持禁用状态），并自动切换回软开关模式。</p>`,
      onConfirm: async () => {
        setLoading(true, "正在迁回文件...");
        try {
          const res = await callApi("restore_all_from_vault", []);
          ctx.applyState(res.state);
          showToast(`已迁回 ${res.restored} 个 Mod 文件`);
          renderSettingsView(ctx);
        } catch (err) {
          showToast(err.message, "error");
        } finally {
          setLoading(false);
        }
      },
    });
  });

  host.querySelector("#set-browse-tool").addEventListener("click", async () => {
    try {
      const res = await callApi("pick_external_tool", []);
      if (!res.cancelled && res.path) {
        host.querySelector("#set-ext-tool").value = res.path;
        ctx.applyState(res.state);
        showToast("外部工具路径已保存");
      }
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  host.querySelector("#set-save-all").addEventListener("click", async () => {
    const modeRadio = host.querySelector("input[name='disable_mode']:checked");
    const launchFlags = Array.from(host.querySelectorAll(".launch-flag-cb:checked")).map((el) => el.value);
    const patch = {
      vault_dir: host.querySelector("#set-vault-dir").value.trim(),
      disable_mode: modeRadio ? modeRadio.value : "addonlist",
      vault_use_hardlink: host.querySelector("#set-hardlink").checked,
      lock_addonlist_readonly: host.querySelector("#set-lock-ro").checked,
      auto_bundle_maps: host.querySelector("#set-auto-bundle").checked,
      launch_options: launchFlags,
      custom_launch_args: host.querySelector("#set-custom-args").value.trim(),
      external_vpk_tool: host.querySelector("#set-ext-tool").value.trim(),
    };
    try {
      const res = await callApi("update_settings", [patch]);
      ctx.applyState(res.state);
      showToast("设置已保存");
      renderSettingsView(ctx);
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  host.querySelector("#set-clean-thumbs").addEventListener("click", async () => {
    try {
      const res = await callApi("clear_stale_thumbs", []);
      showToast(`已清理 ${res.removed} 张多余缩略图缓存`);
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  host.querySelectorAll("button[data-restore-bak]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const fname = btn.dataset.restoreBak;
      openModal({
        title: `恢复备份 ${fname}？`,
        confirmText: "确认恢复",
        bodyHtml: `<p class="muted">将用该备份替换当前的 <code>addonlist.txt</code>（替换前会自动再备份一份当前状态）。</p>`,
        onConfirm: async () => {
          const st = await callApi("restore_backup", [fname]);
          ctx.applyState(st);
          showToast("addonlist.txt 已恢复");
          renderSettingsView(ctx);
        },
      });
    });
  });
}
