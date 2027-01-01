import type { SettingsSectionId } from '../../stores/workspace-store'

export type SettingsSectionIcon = 'palette' | 'sliders' | 'cpu' | 'network' | 'hard-drive'

export interface SettingsNavSection {
  id: SettingsSectionId
  title: string
  description: string
  icon: SettingsSectionIcon
}

export interface SettingsNavGroup {
  id: string
  label: string
  sections: SettingsNavSection[]
}

export interface SettingsCatalogItem {
  key: string
  sectionId: SettingsSectionId
  anchorId: string
  /** Stable target used when the anchor's row is hidden behind another setting. */
  fallbackAnchorId?: string
  title: string
  description: string
  keywords: string
}

export const SETTINGS_NAV_GROUPS: readonly SettingsNavGroup[] = [
  {
    id: 'general',
    label: '通用',
    sections: [
      {
        id: 'appearance',
        title: '外观',
        description: '主题模式、预设与侧边栏配色',
        icon: 'palette',
      },
      {
        id: 'general',
        title: '通用与桌面',
        description: '桌面行为、工作区备份与快捷键',
        icon: 'sliders',
      },
    ],
  },
  {
    id: 'connectivity',
    label: '接入与网络',
    sections: [
      {
        id: 'mcp',
        title: 'AI 智能体 MCP',
        description: '本机客户端一键接入与协议配置',
        icon: 'cpu',
      },
      {
        id: 'network',
        title: '局域网与 API',
        description: '监听端口、局域网共享与访问口令',
        icon: 'network',
      },
    ],
  },
  {
    id: 'storage',
    label: '数据与关于',
    sections: [
      {
        id: 'storage',
        title: '数据与存储',
        description: '本地数据目录与运行环境',
        icon: 'hard-drive',
      },
    ],
  },
]

const SETTINGS_SECTIONS: readonly SettingsNavSection[] = SETTINGS_NAV_GROUPS.flatMap(
  (group) => group.sections
)

export function settingsSectionById(sectionId: SettingsSectionId): SettingsNavSection {
  return SETTINGS_SECTIONS.find((section) => section.id === sectionId) ?? SETTINGS_SECTIONS[0]!
}

export const SETTINGS_CATALOG_ITEMS: readonly SettingsCatalogItem[] = [
  {
    key: 'theme-mode',
    sectionId: 'appearance',
    anchorId: 'setting-theme-mode',
    title: '主题模式',
    description: '跟随系统、浅色或深色',
    keywords: 'theme mode system light dark 主题 模式 跟随系统 浅色 深色',
  },
  {
    key: 'light-theme',
    sectionId: 'appearance',
    anchorId: 'setting-light-theme',
    title: '浅色主题',
    description: '选择浅色模式下的配色预设',
    keywords: 'light theme preset 浅色 主题 预设 配色',
  },
  {
    key: 'dark-theme',
    sectionId: 'appearance',
    anchorId: 'setting-dark-theme',
    title: '深色主题',
    description: '选择深色模式下的配色预设',
    keywords: 'dark theme preset 深色 主题 预设 配色',
  },
  {
    key: 'left-sidebar-mode',
    sectionId: 'appearance',
    anchorId: 'setting-left-sidebar-mode',
    title: '左侧边栏外观',
    description: '默认灰阶或自定义着色',
    keywords: 'sidebar appearance tint 左侧 侧栏 外观 着色',
  },
  {
    key: 'left-sidebar-tint',
    sectionId: 'appearance',
    anchorId: 'setting-left-sidebar-tint',
    fallbackAnchorId: 'setting-left-sidebar-mode',
    title: '侧栏主色调',
    description: '自定义着色模式下的侧边栏颜色',
    keywords: 'sidebar tint color 侧栏 主色调 颜色',
  },
  {
    key: 'left-sidebar-opacity',
    sectionId: 'appearance',
    anchorId: 'setting-left-sidebar-opacity',
    fallbackAnchorId: 'setting-left-sidebar-mode',
    title: '混入强度',
    description: '侧边栏着色的混合百分比',
    keywords: 'sidebar tint opacity 侧栏 混入 强度 百分比',
  },
  {
    key: 'tray-keep-alive',
    sectionId: 'general',
    anchorId: 'setting-tray-keep-alive',
    title: '关闭窗口时最小化到系统托盘',
    description: '让后台服务在关闭窗口后继续运行',
    keywords: 'tray keep alive window close 托盘 最小化 后台',
  },
  {
    key: 'sidebar-templates-entry',
    sectionId: 'general',
    anchorId: 'setting-sidebar-templates-entry',
    title: '在左侧菜单栏显示模板库入口',
    description: '关闭后仅隐藏左侧菜单栏中的模板库入口，新建 Base 时仍可选择内置场景模板',
    keywords: 'sidebar templates entry show hide 左侧 菜单栏 侧栏 模板库 模板 入口 显示 隐藏',
  },
  {
    key: 'workspace-backup',
    sectionId: 'general',
    anchorId: 'setting-export-backup',
    title: '导出工作区备份',
    description: '导出独立的 SQLite 快照文件',
    keywords: 'export backup sqlite 导出 备份 快照',
  },
  {
    key: 'workspace-restore',
    sectionId: 'general',
    anchorId: 'setting-import-backup',
    title: '从备份恢复',
    description: '用快照恢复当前工作区并保留回滚副本',
    keywords: 'import restore backup 恢复 备份 回滚',
  },
  {
    key: 'keyboard-shortcuts',
    sectionId: 'general',
    anchorId: 'settings-group-shortcuts',
    title: '键盘快捷键',
    description: '命令面板、设置与检查器快捷键',
    keywords: 'shortcut keyboard 快捷键 键盘 命令面板',
  },
  {
    key: 'mcp-clients',
    sectionId: 'mcp',
    anchorId: 'settings-group-mcp-clients',
    title: '本机 AI 客户端一键接入',
    description: 'Claude Code、Codex、Cursor 及通义千问、Kimi、DeepSeek 等客户端配置',
    keywords:
      'mcp claude codex cursor opencode antigravity qwen kimi deepseek dsh trae qoder codebuddy iflow openclaw workbuddy 通义千问 月之暗面 心流 一键接入 客户端',
  },
  {
    key: 'mcp-office',
    sectionId: 'mcp',
    anchorId: 'settings-group-mcp-office',
    title: '国内办公智能体快捷接入',
    description: '豆包办公、千问办公（QwenWork）快速接入配置',
    keywords:
      'mcp 豆包 豆包办公 doubao 千问办公 qwenwork qoderwork 办公 连接器 streamable-http',
  },
  {
    key: 'mcp-http',
    sectionId: 'mcp',
    anchorId: 'setting-mcp-http',
    title: '启用 Streamable HTTP MCP 端点',
    description: '通过 HTTP 暴露 MCP 服务',
    keywords: 'mcp http streamable endpoint 端点 协议',
  },
  {
    key: 'mcp-snippet',
    sectionId: 'mcp',
    anchorId: 'setting-mcp-snippet',
    title: 'MCP 手动配置',
    description: 'stdio 与 Streamable HTTP 配置片段',
    keywords: 'mcp json stdio http snippet 配置 片段',
  },
  {
    key: 'http-port',
    sectionId: 'network',
    anchorId: 'setting-http-port',
    title: '监听端口',
    description: '本地 HTTP 服务监听端口',
    keywords: 'port http listen 端口 监听',
  },
  {
    key: 'lan-enabled',
    sectionId: 'network',
    anchorId: 'setting-lan-enabled',
    title: '允许局域网设备访问',
    description: '绑定 0.0.0.0 供同一局域网访问',
    keywords: 'lan network share 局域网 共享 访问',
  },
  {
    key: 'lan-access-key',
    sectionId: 'network',
    anchorId: 'setting-lan-access-key',
    fallbackAnchorId: 'setting-lan-enabled',
    title: '静态访问口令',
    description: '局域网请求的 Access Key 保护',
    keywords: 'lan access key password 口令 访问 保护 安全',
  },
  {
    key: 'quick-links',
    sectionId: 'network',
    anchorId: 'settings-group-quick-links',
    title: '快捷访问地址',
    description: 'REST、OpenAPI 与局域网工作台地址',
    keywords: 'api rest openapi url 地址 链接 工作台',
  },
  {
    key: 'data-directory',
    sectionId: 'storage',
    anchorId: 'setting-data-directory',
    title: '本地数据目录',
    description: '当前客户端使用的本地数据目录',
    keywords: 'data directory folder 数据 目录 路径',
  },
  {
    key: 'sqlite-path',
    sectionId: 'storage',
    anchorId: 'setting-sqlite-path',
    title: 'SQLite 数据库文件',
    description: '工作区 SQLite 数据库位置',
    keywords: 'sqlite database file 数据库 文件 路径',
  },
  {
    key: 'attachments-directory',
    sectionId: 'storage',
    anchorId: 'setting-attachments-directory',
    title: '本地附件目录',
    description: '附件与文件字段的存储位置',
    keywords: 'attachments files 附件 目录 文件',
  },
  {
    key: 'storage-maintenance',
    sectionId: 'storage',
    anchorId: 'settings-group-storage-maintenance',
    title: '空间占用与维护',
    description: '查看数据库与附件占用、清理孤儿附件并压缩数据库',
    keywords: 'storage maintenance vacuum orphan attachment cleanup 空间 占用 维护 清理 孤儿 附件 压缩 数据库',
  },
  {
    key: 'runtime-environment',
    sectionId: 'storage',
    anchorId: 'settings-group-runtime',
    title: '运行环境',
    description: '客户端版本、后台进程与监听地址',
    keywords: 'version pid runtime environment 版本 进程 监听 环境',
  },
]

export function searchSettingsCatalog(query: string): SettingsCatalogItem[] {
  const term = query.trim().toLowerCase()
  if (term.length === 0) {
    return []
  }
  return SETTINGS_CATALOG_ITEMS.map((item) => ({
    item,
    rank: `${item.title} ${item.description} ${item.keywords}`.toLowerCase().indexOf(term),
  }))
    .filter((entry) => entry.rank >= 0)
    .sort(
      (left, right) => left.rank - right.rank || left.item.title.localeCompare(right.item.title)
    )
    .slice(0, 12)
    .map((entry) => entry.item)
}
