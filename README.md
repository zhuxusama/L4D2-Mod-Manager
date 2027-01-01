# L4D2 Mod Manager

轻量级、零侵入、自带实时文件冲突检测的 **《求生之路2》（Left 4 Dead 2）桌面模组管理器**。

基于 Python 3 标准库 + Windows 系统自带 Edge WebView2（`pywebview`）构建：**无 Node.js 构建链、无 Qt 重型运行时、无 `steam_api64.dll`、永不篡改原始 `.vpk` 文件**。

---

## 核心特性

### 1. 极致轻量 & 毫秒级扫描
- **纯 Python 只读 VPK v1/v2 解析器**：仅解析文件头目录树，不解压大体积包体；99 个 Mod（3.6 GB）首次冷扫描仅需约 **0.5 秒**，后续基于 `(mtime, size)` SQLite 增量缓存实现毫秒级启动。
- **自动多盘 Steam 探测**：读取注册表与 `libraryfolders.vdf`，自动识别并排序所有硬盘上的 L4D2 安装目录，一键切换。
- **容错 VDF / KeyValues 解析**：自动处理 `UTF-8` / `UTF-16` / `GB18030` / `Shift-JIS` 编码、多行简介与行尾注释，不截断 URL，不因老 Mod 语法不规范而崩溃。

### 2. 槽位卡片墙（衣柜换装）+ 零侵入元数据 + 多卷联动
- **官方全槽位自动归组 + 官方立绘官图（角色 / 特感 / 武器 / 补给 / UI / 喷漆）**：内置 `l4d2_mm/rules/slots.json`，自动识别 8 位生还者、9 种感染者、33 种官方枪械/近战、8 种医疗投掷以及 UI/HUD、喷漆（Sprays）、地图等全部固定槽位；支持一键从 Left 4 Dead Wiki 拉取 58 张官方高清角色/特感/武器渲染图缓存到本地，支持「官图 / 皮肤图」切换与自定义任意槽位封面。
- **单选换装防冲突**：点进任意角色或武器槽位卡片即可进入专属换装页，默认开启单选互斥模式——点击心仪皮肤自动启用并关闭同槽位其他冲突包，从源头消灭 90% 的冲突（也支持随时切换多选叠加）。
- **深色 / 浅色双主题切换**：顶部一键切换暗黑电竞风或清爽浅色卡片风。
- **永不回写 `.vpk`**：自定义标题、分类、槽位归属、多标签、星标收藏、个人备注、对抗白名单全部保存在本地 `data/manager.db`，原包始终干净。
- **多卷三方图自动联动**：自动聚合 `Part 1 / Part 2` 或工坊依赖子包，自动将纯材质分卷归入「地图战役」，勾选/取消任一卷自动同步全组，杜绝漏勾分卷导致进图紫黑格子或闪退。

### 3. 按冲突组一键消冲突 & 丝滑加载顺序防重置锁
- **视觉冲突组聚类**：不再平铺几十条两两配对，自动将争抢同一资源的 Mod 合并成带封面的冲突组，点一下「✓ 只留这个」即可解决整组冲突，或点「⬆ 排最前」实现局部覆盖。
- **纯 Pointer Events 60fps 拖拽 + 左右点击联动**：告别浏览器原生拖放卡顿，点击左侧任意 Mod 即可在右侧聚焦查看它的覆盖关系。
- **Windows 只读锁 + 自动滚动备份**：一键给 `addonlist.txt` 加只读锁防止游戏启动打乱顺序（管理器内改动时自动临时解锁 → 原子写入 → 自动重锁），每次改动自动保留最近 15 份滚动备份，随时回滚。
- **双模式禁用（软开关 / 同盘硬隔离 Vault）**：默认软开关秒切；Mod 过多时可切到同盘硬隔离仓库模式（支持零拷贝 NTFS 硬链接），移动前自动检测 `left4dead2.exe` 是否运行。

### 4. 预设方案 & 一键对抗纯净模式
- 支持全局预设、**「保留当前地图」局部预设**、单分类预设，以及 JSON 导入/导出。
- **对抗 / 官服纯净模式**：进官服对抗或写实（`sv_consistency`）前一键快照当前 Mod 及顺序并切到无脚本白名单，打完一键无损还原。

### 5. 工坊合集选装商城、开黑对齐、内置查包与健康体检
- **创意工坊合集自由选装商城**：支持解析上百项超大合集与嵌套子合集、自动屏蔽已下架死链、按角色/武器官方标签与关键词逛选高清封面；勾选心仪 Mod 后支持**一键从 Steam 官方 CDN 流式直下安装到 `addons/ws_<id>.vpk`**（实时进度条 + 防 Steam 误删 + 默认先不启用去衣柜换装防冲突），同时支持一键直唤 Steam 客户端打开订阅。
- **零 DLL 自动同步 Steam 创意工坊**：启动时自动后台拉取工坊原名、清洗 BBCode 简介、订阅/收藏数、更新时间与已下架绝版标记，并自动解析 VPK 内部文件生成中文「实际修改内容」摘要。
- **开黑好友清单分享与对齐**：一键导出紧凑分享码（`L4D2MM1:...`）和带工坊直链的 Markdown；粘贴好友清单即可 10 秒比对差异并一键启用共同 Mod 或直达订阅缺失项。
- **内置 VPK 文件树浏览器**：无需 GCFScape 即可浏览内部目录结构、搜索路径、查看 `addoninfo.txt` / `missions/*.txt` 原文并提取任意单文件。
- **Mod 库健康体检**：一键清理 `addonlist.txt` 孤儿残留、基于结构内容指纹揪出工坊与本地重复 VPK、排查损坏包与高危脚本、查看磁盘占用 TOP 25。
- **拖放即装 & 地图直连启动**：将 `.vpk` / `.zip`（装 `py7zr` 后支持 `.7z`）直接拖进窗口自动安装；三方地图支持一键启动 L4D2 并直进指定章节（`+map <chapter>`）。

---

## 快速开始

### 环境要求
- Windows 10 / 11（内置 Microsoft Edge WebView2 运行时）
- Python 3.10+

### 安装并运行
```bash
git clone https://github.com/zhuxusama/L4D2-Mod-Manager.git
cd L4D2-Mod-Manager
pip install -r requirements.txt
python app.py
```

也可以直接双击根目录下的 [`run.bat`](run.bat) 启动。

### 其他运行模式
```bash
# 使用默认浏览器打开（不依赖桌面窗口）
python app.py --web

# 开启 WebView 开发者工具调试界面
python app.py --debug

# 运行单元测试与端到端集成测试
python -m pytest -v
```

### 打包便携版 EXE（可选）
```bash
pip install pyinstaller
python build_exe.py
```
生成结果位于 `dist/L4D2-Mod-Manager/`。

---

## 项目结构

```text
L4D2-Mod-Manager/
├── app.py                   # 桌面入口（pywebview 窗口 + 原生文件拖放）
├── run.bat                  # Windows 一键启动脚本
├── build_exe.py             # PyInstaller 便携打包脚本
├── l4d2_mm/
│   ├── config.py            # Steam/L4D2 多盘自动发现与路径配置
│   ├── db.py                # SQLite 持久化层（元数据/文件树/工坊缓存/预设）
│   ├── service.py           # 无 GUI 依赖的高层业务编排层
│   ├── server.py            # 仅绑定 127.0.0.1 的本地静态资源与缩略图服务
│   ├── api/bridge.py        # pywebview JsBridge & 原生对话框封装
│   ├── core/                # 纯标准库核心引擎（零 GUI 依赖）
│   │   ├── vpk_reader.py    # VPK v1/v2 只读二进制解析与内容指纹
│   │   ├── vdf_parser.py    # 多编码容错 KeyValues/VDF 解析与序列化
│   │   ├── scanner.py       # 增量扫描、封面缩略图与战役章节解析
│   │   ├── classifier.py    # 规则驱动自动分类与多卷地图聚合
│   │   ├── conflicts.py     # 倒排索引实时文件冲突检测
│   │   ├── addonlist.py     # addonlist.txt 原子读写、只读锁与滚动备份
│   │   ├── vault.py         # 同盘硬隔离仓库（原子移动/NTFS 硬链接）
│   │   ├── profiles.py      # 预设方案、对抗纯净模式、开黑分享与比对
│   │   ├── workshop.py      # Steam 公开 Web API 同步与合集解析
│   │   ├── diagnostics.py   # 体检（孤儿/查重/坏包/脚本风险/体积排行）
│   │   └── launcher.py      # L4D2 快捷启动与拖放导入解包
│   ├── rules/categories.json
│   └── ui/                  # 零构建纯原生 HTML5 + CSS3 + ES Modules 界面
└── tests/                   # 合成 VPK/VDF 样本单元测试 & 全链路集成测试
```

---

## 开源协议

本项目基于 [MIT License](LICENSE) 开源。
