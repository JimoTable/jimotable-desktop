# JimoTable Design System (`DESIGN.md`)

> `jimotable-desktop` 所有桌面壳层、数据工作区、抽屉与弹窗的唯一视觉与交互事实来源。本设计系统在 JimoTable 数据表设计语言基础上，针对本地桌面应用（免登录 + MCP + 局域网共享）专门定制。

## 1. 产品语境与气质

- **产品定位**：面向开发者、业务配置人员与本地 AI 智能体（MCP）的高密度本地数据表桌面客户端。
- **核心任务**：开箱即用地管理本地 Base（库）、数据表、自定义字段、命名视图、记录、CSV/XLSX 导入导出、回收站，以及一键向本机 AI 工具暴露 MCP 与局域网 API。
- **设计方向**：克制、清晰、数据优先、零营销噪音。**统一采用内置的双模中性灰阶色彩体系**（Light/Dark 双模 + `color-mix` 语义派生 + WCAG 对比度门禁），结合 Arco Design Vue 组件语义承载高密度数据表工作区。

## 2. 核心色彩与语义 Token（双模色系与主题架构）

所有样式统一引用 `src/renderer/src/styles/tokens.css`，**严禁在 `.vue` 组件内硬编码十六进制色值**；使用 Arco 裸三元组变量（如 `--primary-6`）时必须包裹 `rgb(var(--primary-6))`。

### 2.1 JimoTable Built-in 双模标准色表

| 语义角色 | 核心 Token | `--jt-*` 别名 | Light (`:root` / `.light`) | Dark (`.dark`) | 用途 |
|---|---|---|---|---:|---:|
| 主画布背景 | `--background` | `--jt-surface` | `#ffffff` | `#0a0a0a` | 工作区背景、表格单元格 |
| 卡片 / 浮层 | `--card` / `--popover` | `--jt-surface-elevated` | `#ffffff` | `#171717` | 弹窗、抽屉、下拉菜单 |
| 次级 / 弱填充 | `--secondary` / `--muted` | `--jt-surface-muted` | `#f5f5f5` | `#262626` | 禁用态、代码块浅底、分组头 |
| 悬停态表面 | `--accent` | `--jt-surface-hover` | `#f5f5f5` | `#404040` | 行悬停、菜单项悬停 |
| 右侧 / 抽屉侧栏 | `--sidebar` | `--jt-surface-subtle` | `#fafafa` | `#171717` | 工具栏、抽屉分区底色 |
| 左侧工作区侧栏 | `--worktree-sidebar` | `--jt-sidebar` | `#f5f5f5` | `#2a2a2a` | 左侧 Base/数据表导航栏 |
| 选中表面 | `color-mix(in srgb, var(--callout-note) 12%, var(--background))` | `--jt-surface-selected` | 派生柔蓝 | 派生柔蓝 | 当前选中数据表、选中记录行 |
| 主文字 | `--foreground` | `--jt-text` | `#0a0a0a` | `#f0f0f0` | 标题、正文、单元格主数据 |
| 次文字 / 弱文字 | `--muted-foreground` | `--jt-text-secondary` / `--jt-text-muted` | `#696969` | `#acacac` | 字段类型说明、占位符、时间戳 |
| 主按钮 | `--primary` / `--primary-foreground` | `--jt-action` / `--jt-action-fg` | `#171717` / `#fafafa` | `#e5e5e5` / `#171717` | 主动作实心按钮 |
| 信息强调色 | `--callout-note` / `--theme-accent-foreground` | `--jt-accent` | `#0969da` / `#fafafa` | `#4493f8` / `#171717` | 链接、激活态指示、焦点强调、Arco `--primary-6` |
| 默认边框 | `--border` | `--jt-border` | `#e5e5e5` | `rgb(255 255 255 / 0.07)` | 表格网格线、顶栏/侧栏分隔线 |
| 强边框 / 输入边框 | `--input` / `--ring` | `--jt-border-strong` / `--jt-focus-ring` | `#e5e5e5` / `#a1a1a1` | `rgb(255 255 255 / 0.15)` / `#737373` | 悬浮菜单边界、输入框、焦点环 |
| 成功语义 | `--status-success` | `--jt-success` | `#147638` | `#86efac` | 本地直连、MCP 就绪、导入完成 |
| 警告语义 | `--status-warning` | `--jt-warning` | `#ca8a04` | `#eab308` | 局域网无口令裸开提示、约束提醒 |
| 危险语义 | `--destructive` / `--destructive-foreground` | `--jt-danger` / `--jt-danger-fg` | `#e40014` / `#ffffff` | `#ff6568` / `#450a0a` | 删除表/字段、清空回收站、冲突报错 |

> 状态浅底与边框统一由 `color-mix(in srgb, <semantic> 10%, transparent)`（背景）与 `25%`（边框）派生；毛玻璃浮层使用 `--floating-surface` 与 `--dialog-surface`。

### 2.2 主体色系调控架构（双槽位预设与运行时门禁）
1. **三态主题模式**：`system` / `light` / `dark`，通过 `document-theme.ts` 切换 `document.documentElement` 的 `.dark`/`.light` 与 `color-scheme`（同步设置/移除 `body[arco-theme='dark']`），切换瞬间加 `.theme-transition-disabled` 并延后两帧恢复以消除过渡闪烁。
2. **双槽位预设 + `color-mix` 自动派生**：`lightThemeId` 与 `darkThemeId` 独立配置（内置 `JimoTable Light` / `JimoTable Dark` + 少量精选高可读预设）；预设仅需提供 `--background` 与 `--foreground`（及可选强调色），其余表面/边框/悬停色由 `theme-token-derivation.ts` 按统一的 `color-mix` 派生规则自动生成。
3. **运行时 WCAG 对比度门禁**：任何预设或派生 Token 写入 `:root` 前必须通过 `theme-contrast-guard.ts` 校验（正文对 `>= 4.5:1`、焦点环 `>= 2:1`、边框透明度下限），不合规 Token 自动回退至 JimoTable Built-in 安全值。
4. **左侧栏可选着色**：`BaseSidebar` 支持 `leftSidebarAppearanceMode`（`default` / `tinted`），在 `tinted` 模式下按自定义颜色与透明度混入 `var(--background)`。
5. **首屏缓存防闪烁**：将最后应用的有效主题 Token 缓存至 `localStorage`，启动首帧渲染前同步恢复。

### 2.3 色彩纪律
1. 同一视图区域最多 **1 个主实心按钮（`--primary`）**，其余操作使用次级按钮或文字按钮。
2. 行 hover 使用 `--accent`（或 `--jt-surface-hover`），行选中（Selected）使用 `--jt-surface-selected`，确保 hover 与选中在 Light/Dark 及所有预设下清晰可辨。
3. 所有状态指示（如 MCP 就绪、LAN 开启）必须**同时具备圆点/图标 + 文字**，禁止仅靠颜色表达状态。

## 3. 字体、排版与统一尺度

- **界面与数据字体**：`Inter, "PingFang SC", "Microsoft YaHei", sans-serif`；数值、行号、版本号强制开启 `font-variant-numeric: tabular-nums`。
- **代码/ID/API 地址字体**：`"JetBrains Mono", "SFMono-Regular", Consolas, monospace`。
- **单一桌面工作台尺度**：不再提供「紧凑 / 标准 / 舒适」三档密度切换，全客户端固定为同一套桌面工作台尺度（侧栏、工具栏及设置页控件高度保持一致）。侧栏折叠、表格行高与控件高度不再随偏好变化：

| 区域 | 统一尺度 |
|---|---:|
| 侧栏展开 / 折叠 | `248px` / `52px` |
| 数据工作区顶条 | `38px` |
| 工具条 | `34px` |
| 控件高度（含 Arco `size="small"`） | `28px` |
| 表格表头高度 | `32px` |
| 表格数据行高 | `32px` |

- **设置页排版节奏（`.settings-view-shell` 作用域）**：左侧设置导航 `280px`、右侧面包屑顶栏 `48px`、内容列 `max-width: 784px` 居中、内容区 `padding: 24px 32px 96px`、分组间距 `24px`；分组标题 `15px` semibold、行标签 `14px`、辅助说明 `12.5px`，设置行最小高度 `44px`、上下内边距 `9px`。

## 4. 本地客户端专属壳层设计（Desktop Shell & Local Access UX）

本地客户端**彻底移除登录页、租户切换、配额进度条、Operator 台与 Webhook/Pipeline 菜单**，采用极简三区骨架：

### 4.1 全高三段式工作台
- 应用最顶部为 **38px `AppTitlebar`**：`--sidebar` 背景、1px `--border` 底边、整栏可拖拽窗口；非 macOS 使用无边框窗口，macOS 使用 `hiddenInset`。左区为单色像素 `J` 标识（`JimoLogoMark`，16px，`fill="currentColor"`，继承 `--foreground` 并保持 72% 不透明度）、`⋯` 应用菜单、`◧` 完全隐藏左栏（`Ctrl+B`）；中区为 `Base / Table` 上下文与 `Ctrl+K` 命令入口；右区为 `◨` 检查器开关及 Electron 非 macOS 窗口的最小化/最大化/关闭。
- `⋯` 菜单收纳新建 Base、设置、命令面板、导出/恢复备份、重新加载、开发者工具与退出；所有交互元素均为 `-webkit-app-region: no-drag`。
- **品牌标识双轨制**：外部图标保留 JimoTable 品牌色 —— Electron 打包与运行期窗口/Dock 图标（`resources/icon.png`、`resources/icon.ico`）、Linux/Windows 系统托盘（`resources/tray/jimo-tray.png`）以及桌面/LAN Web favicon（`src/renderer/src/assets/favicon.svg`）均为 `#165DFF` 蓝色圆角方块 + `#FFFFFF` 白色像素块 `J`；macOS 菜单栏使用透明底纯黑 `jimo-trayTemplate.png` / `@2x` Template 图标。应用内仅 `AppTitlebar` 使用 `JimoLogoMark`，渲染剥离色底的 8 块像素 `J` 字形，以 `fill="currentColor"` 与语义 Token（`--foreground`）单色呈现，随 Light/Dark 与自定义主题预设自动适配；左栏不再重复品牌标识，`.vue` 文件内零硬编码色值。
- 左栏宽度 `200–420px`（默认 248）、右检查器 `280–560px`（默认 340），以 5px 热区 + 1px 细线拖拽；双击恢复默认，键盘左右键 ±16px；宽度持久化到 `jt-left-sidebar-width` / `jt-right-inspector-width`，中央画布最小 `360px`，拖拽期间禁用文本选择。
- 桌面壳层取消独立顶部通栏，改为 **全高左栏 + 中央数据画布 + 右侧常驻检查器**：左栏展开 `248px`、折叠 `52px`，右栏固定 `340px` 且以 `1px solid var(--border)` 分隔；中央主画布 `flex: 1; min-width: 0`。
- 隐藏 Linux/Windows 原生菜单栏（`autoHideMenuBar` + `setMenuBarVisibility(false)`），保留渲染进程快捷键。
- 右侧检查器顶部为 `38px` 两段 Tab：`记录 / 字段`；打开时无遮罩、不阻塞中央表格，切换行时记录段同步更新。窄屏 `< 1080px` 自动改为右侧浮层覆盖。MCP、局域网与存储等接入配置已全部收口至全页设置视图。
- 左栏底部设置与帮助按钮、`AppTitlebar` 的 `◧`（`Ctrl+B`）与 `Ctrl+\ / ⌘\` 分别用于隐藏左栏、切换检查器与进入设置；检查器展开态持久化到 `localStorage`。
- 侧栏顶区（对齐标准侧栏导航布局，`padding: 8px 8px 6px`、`gap: 6px`）：顶部为全宽 `30px` 搜索入口按钮 —— `15px` `search` 图标（72% 不透明度）+ `搜索` 文案 + 仅在 hover/focus 显现的 `Ctrl+K / ⌘K` 键帽，背景与文字均以 `color-mix()` 从 `--worktree-sidebar-foreground` 派生，唯一负责唤起命令面板；折叠态（`52px`）收敛为居中图标按钮。其下为 Base 切换器，提供新建、重命名、删除、导出/恢复 `.jimo.sqlite` 备份；侧栏内不再出现重复的 `JimoTable` 品牌行、品牌徽标与折叠按钮。
- 侧栏 `表` 分区：11px semibold 中文分类标题（`letter-spacing: 0.02em`，无 uppercase 变换）、行内搜索、30px 紧凑表行；当前表使用 `--worktree-sidebar-accent` + 左侧 2px `--primary` 指示条，更多操作仅在 hover/focus 时出现。
- 侧栏 `工作区` 分区：以 `--worktree-sidebar-section-divider` 分隔，提供导入导出与回收站入口。
- 侧栏底部单行工具栏（对齐标准侧栏底部工具栏布局）：左侧 `24×24` Ghost 设置齿轮按钮（Tooltip 展示 `设置` 与平台快捷键 `⌘,` / `Ctrl+,`），展开态追加 `?` 帮助与快捷键 Popover（命令面板、设置、检查器快捷键 + 版本号 + 打开完整设置入口）；右侧轻量运行状态胶囊（`7px` 状态点 + `:18420` / `LAN :18420`，点击深链进入设置页「局域网与 API」分区）。折叠态（`52px`）仅居中展示设置按钮，保持 24px 点击热区与可见焦点环。

### 4.2 单色克制主画布
- 数据工作区顶条高度固定 `38px`、水平内边距 `12px`：左侧 `Base / Table` 与柔和记录数胶囊，右侧紧凑视图胶囊、`+ 字段` outline、唯一 `+ 新建` primary 与 `◫` 检查器开关；动作控件 `26px`、字体 `12px`。
- 工具条固定 `34px`：`210px` 紧凑搜索（200ms 防抖、Enter 立即、`×` 清空） + `1px × 14px` 分隔线 + `筛选/排序/分组/字段` ghost 按钮；激活条件以柔和 `--accent` + 数量标记；最右侧 `↻` ghost 刷新，无亮蓝文字。
- 单选/多选改为中性圆点胶囊（20px 高、`--border`、6px 低饱和语义色点）；关联/附件改为 `--secondary` 单色实体芯片，禁止整格高饱和色块。
- 底部分页 `28px`：左侧 `1–100 / 103 条`，右侧 `SQLite WAL`、原生紧凑每页选择器（72–92px）与 `‹ 1 / 2 ›` ghost 分页，不使用 Arco select。
- 默认 HTTP 端口 `18420`；首次启动端口占用自动顺延，运行中手动切换保持失败回滚。

### 4.3 数据工作区页面固定顺序
严格保持自上而下 6 层结构，禁止跨页面改变顺序：
1. `WorkspaceHeader`：当前表名（可内联改名）、记录计数、主动作（`+ 新增记录`、`+ 新增字段`）。
2. `ViewTabs`：默认表格视图 + 用户保存的命名视图标签页（`+ 保存当前视图`）。
3. `WorkspaceToolbar`：关键字搜索、筛选器（Filter Builder）、排序器（Sort Builder）、分组（Group By）、字段显隐（Hide Fields）。
4. `SelectionBar`：勾选记录行时原位替换工具栏（显示已选 N 条、批量删除）。
5. `DataGrid`：固定表头（Sticky Header）、首列复选+行号+展开详情按钮、单元格双击/回车行内编辑、列宽拖拽调整。
6. `StatusBar`：分页/游标导航、底部轻量状态反馈（如保存耗时、SQLite WAL 状态）。

### 4.4 全页设置视图（`SettingsView`，统一设置页骨架）

所有设置入口（侧栏底部齿轮、运行状态胶囊、`Ctrl+,` / `⌘,`、命令面板）统一收口到全页设置视图，不再保留任何侧滑接入抽屉：

- **骨架**：`.settings-view-shell` 全屏两栏，左侧 `SettingsSidebar`（`280px`、`--worktree-sidebar` 背景、继承左侧栏着色 `leftSidebarStyleVars`），右侧主内容列（`--background`）。
- **左侧导航**：顶部 `48px` 全宽 Ghost「← 返回工作区」按钮，其底边与右侧 `48px` 面包屑顶栏齐平；下方即时搜索框（`搜索设置`，支持 `↑/↓/Enter` 跳转，`Esc` 先清空查询再退出）；查询为空时展示分组导航（`11px` uppercase `0.14em` 分组标题 + `13px` 分区行：外观、通用与桌面、AI 智能体 MCP、局域网与 API、数据与存储），查询非空时切换为可检索设置项列表（标题、说明、分区徽标）。
- **右侧顶栏**：`SettingsHeader` 固定 `48px`，左侧面包屑 `设置 / <当前分区>`，右侧 `32×32` Ghost `×`（`aria-label="关闭设置"`）。
- **内容列**：居中 `max-width: 784px`、`padding: 24px 32px 96px`、分组间距 `24px`；分组统一使用 `SettingsGroup`（标题位于卡片外，卡片 `12px` 圆角 + 1px `--border` + `--jt-shadow-low` + `color-mix` 背景，行间 1px 细分隔线）与 `SettingsRow`（最小高度 `44px`），不再使用散落的本地内边距。
- **分区内容**：
  1. **外观**：主题模式（跟随系统 / 浅色 / 深色，`SettingsSegmentedControl` 支持方向键漫游）、浅色与深色独立预设槽位色块选择、左侧边栏默认灰阶 / 自定义着色（取色器 + 色值 + `4%–36%` 混入强度滑块）。
  2. **通用与桌面**：关闭窗口最小化到系统托盘、导出工作区备份、从备份恢复（Electron 原生保存/打开框，浏览器回退为内联路径输入）、只读快捷键速查表。
  3. **AI 智能体 MCP**：MCP 接入方式分段选择（`Streamable HTTP（推荐）` / `本地 stdio`，默认取运行环境推荐值）；Claude Code / Codex / Cursor / OpenCode / Antigravity 检测列表（`已配置 · HTTP` / `已配置 · stdio` / `未配置`，未配置可一键注入，已配置可移除或切换为当前传输方式）；AppImage 临时挂载路径与 HTTP 端点未启用时展示黄色提示条；Streamable HTTP MCP 端点开关、`stdio` 与 `Streamable HTTP` 双 Tab JSON 片段 + 复制。
  4. **局域网与 API**：监听端口（`1024–65535` + 应用端口，端口冲突时展示后端回滚报错）、局域网共享开关、Access Key 开关与口令复制/重新生成（关闭口令时展示黄色安全提示条）、REST / OpenAPI / 局域网工作台地址复制。
  5. **数据与存储**：本地数据目录（复制 + Electron 打开目录）、SQLite 数据库文件、本地附件目录、运行环境（版本 / PID / 绑定监听地址）。
- **反馈与跳转**：远端局域网视图顶部展示只读提示条；分区内联成功/错误提示；搜索跳转自动滚动到锚点并播放短暂高亮。


### 4.5 全局命令面板（`CommandPaletteModal`）
- `Ctrl+K`（Linux/Windows）或 `⌘K`（macOS）打开，Esc 关闭。
- 支持模糊检索并回车执行：切换 Base/数据表/命名视图、新建 Base/数据表/记录、打开设置（含外观、MCP、局域网、存储分区深链）、切换导入导出/回收站、切换浅色/深色/跟随系统主题。
- 不再提供任何密度切换命令；设置相关命令统一触发 `{ kind: 'open-settings', section }`。
- 方向键移动选择，选中项使用 `--primary` 混色底 + 2px 左侧指示条，在 Light/Dark 下均保持高对比度。


### 4.6 右侧检查器排版与 14 类型字段控件
- 检查器内容统一 `padding: 14px 16px`；字段名 12px / 500 / `--foreground`，类型 11px mono / `--muted-foreground`；`.field-heading` 使用 `align-items: baseline` 两端对齐。
- 所有输入（Arco input/select/date-picker 与原生 input/textarea）统一 `--background`、1px `--border`、6px 圆角，focus 使用 `--ring`，文字左侧内边距 10px，字号 13px、行高 20px、`tabular-nums`。
- 全 14 种字段不再退化为裸文本：单选/多选为带 6px 色点的下拉，日期/时间为日期选择器，数值为 number 输入，URL/邮箱带外链动作，长文本/JSON 使用 textarea（Markdown/格式化），关联/附件使用专用选择器与上传预览；表格行内单选即选即存、多选失焦提交、日期/时间使用原生紧凑选择器、长文本/JSON/关联/附件双击进入右侧面板。

## 5. 可访问性与键盘体验
- 所有按钮、菜单、单元格焦点具备可见 `:focus-visible`（`--jt-focus-ring`）。
- 表格支持方向键移动焦点、`Enter` 进入编辑、`Escape` 取消编辑、`Space` 展开行详情抽屉。
- 图标按钮必须提供 `aria-label` 与 Tooltip。
