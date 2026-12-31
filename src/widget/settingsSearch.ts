import { accounts, checkinAccounts, local, prefs, tasksAvailable } from '../state'
import { pageTitles, type Page } from './management'
import type { Section } from './preferences'

export type Group = Section | 'limits' | 'sync'
export interface Result {
  group: Group
  name: string
  keywords?: string[]
  target?: Page | 'updates'
  tab?: 'edgeDock' | 'floatingBubble' | 'tray'
  anchor?: string
  hint?: string
}

// 只匹配功能名和常用叫法，不读取账户名、凭据或本机路径。
function normalize(text: string) {
  return text.toLowerCase().replace(/[\s-]/g, '').replaceAll('账号', '账户')
}

export function findSettings(query: string, label: (key: string) => string) {
  const needle = normalize(query)
  if (!needle) return []
  const entries: Result[] = [
    { group:'general', name:'language.label', keywords:['sections.general', '语言', 'language'] },
    { group:'general', name:'startup.startAtLogin', keywords:['开机自启', '开机启动', '自动启动', 'autostart'] },
    { group:'general', name:'appUpdate.title', keywords:['appUpdate.check', '更新通道', '自动检查更新（每小时）', '体验版'] },
    { group:'general', name:'系统与数据', target:'system', keywords:['数据存储', '应用数据目录', '用量历史', '保留 Codex 本机日摘要', '迁移'] },
    { group:'general', name:'更新与关于', target:'updates', keywords:['来源与许可', '版本', 'GitHub'] },
    { group:'main', name:'home.limitDisplayMode', keywords:['sections.main', '主页', 'home.showLimitBars', 'home.limitAccountCount', 'home.limitDisplayMode.bars', 'limits.barsShow', 'limits.usageItems', 'home.vendorColors'] },
    { group:'main', name:'home.limitProviders', anchor:'.home-limit-providers-link', keywords:['平台排序', '额度排序', '隐藏平台'] },
    { group:'main', name:'统计范围', anchor:'#periodTabSettings', keywords:['periodRange.settingsTitle', '统计时段', '日期', '周期'] },
    { group:'main', name:'currency.label', anchor:'[data-reset-setting=currency]', keywords:['currency.rateMode', '币种', '人民币', '美元', 'CNY', 'USD'] },
    { group:'window', name:'displayModes.main', keywords:['sections.window', '始终置顶', 'windowBehavior.desktop', '主面板失去焦点时收起', '保持打开'] },
    { group:'window', name:'displayModes.edge', tab:'edgeDock', hint:'displayModes.edgeHint',
      keywords:['细环', '侧边', '贴边', '停靠位置', '细环宽度', '额度条宽度', '显示近期会话', '详情进度条', 'display.ringAutoFold', 'display.ringFoldQuota', '圆环颜色跟随主题', '周额度环逆时针', 'edge'] },
    { group:'window', name:pageTitles.rings, target:'rings',
      keywords:['细环图标', '细环排序', '细环颜色', '额度条排序', '额度条颜色', '额度条快捷入口', '更换图标', '头像'] },
    { group:'window', name:'displayModes.bubble', tab:'floatingBubble', hint:'displayModes.bubbleHint', keywords:['气泡', '悬浮窗尺寸', '悬浮球读数', '贴边自动隐藏', 'bubble'] },
    { group:'window', name:'displayModes.tray', tab:'tray', keywords:['托盘读数', '应用图标'] },
    { group:'window', name:'桌宠', target:'pets', keywords:['桌宠更新', '宠物'] },
    { group:'appearance', name:'appearance.themeTitle', keywords:['appearance.title', 'appearance.customizeTheme', 'appearance.preset.dark', 'appearance.preset.light', '深色', '浅色', '主题色'] },
    { group:'appearance', name:'appearance.group.material', anchor:'.settings-appearance-material', keywords:['appearance.backgroundImage', 'appearance.windowsBackdrop', '背景透明度', '模糊', '壁纸', 'mica', 'acrylic'] },
    { group:'appearance', name:'appearance.group.type', anchor:'.settings-appearance-type', keywords:['appearance.textSize', 'appearance.fontInterface', 'appearance.fontDisplay', '字号', '字体'] },
    { group:'appearance', name:'appearance.group.usage', anchor:'.settings-appearance-usage', keywords:['appearance.compactTotalTokens', 'appearance.compactTokenUnits', 'appearance.liveTokenRate', '速度', 'TPM', 'tok/s'] },
    { group:'appearance', name:'appearance.group.motion', anchor:'.settings-appearance-motion', keywords:['appearance.reduceMotion', 'appearance.tokenNumberAnimation', '动效'] },
    { group:'appearance', name:'appearance.vendorTitle', anchor:'#themeVendorToggle', keywords:['品牌颜色'] },
    { group:'appearance', name:'advanced.title', anchor:'#appearanceLegacyToggle', keywords:['appearance.toolIcons', 'appearance.swapSettingsRefresh'] },
    { group:'tools', name:'本机用量', keywords:['collection.usageCollection', 'tools.search', '追踪', ...Object.values(local)] },
    { group:'tools', name:'fullScan.title', anchor:'.usage-collection-settings', keywords:['重新扫描', '全量扫描'] },
    { group:'limits', name:'额度账户', target:'platforms', keywords:['账户连接', '编辑账户', '显示并自动刷新', '删除连接', '登录'] },
    { group:'limits', name:'添加账户', target:'add', keywords:['添加连接', '选择平台', '授权'] },
    { group:'limits', name:'管理多账户', target:'multi', keywords:['添加另一个账户', '第二个账户', 'CC Switch'] },
    { group:'limits', name:'刷新与提醒', target:'collection', keywords:['刷新间隔', '低额度提醒', '剩余额度阈值（%）', '静默时段', 'Codex 公开重置提醒', '显示额度消耗预测', '通知'] },
    { group:'limits', name:'定时签到', target:'platforms', keywords:['自动签到', '签到时间', '积分'], hint: checkinAccounts.value.length ? undefined : 'settings.checkinHint' },
    { group:'sync', name:'多设备同步', target:'sync', keywords:['Hub 地址', '同步密钥', '设备名称', '局域网'] },
  ]
  if (tasksAvailable) entries.push({ group:'window', name:'任务监控', target:'tasks', keywords:['审批提醒', '完成通知', '安装扩展', 'Hooks'] })
  if (Object.keys(prefs.value.roots).length) entries.push({ group:'tools', name:'本机日志目录', anchor:'.roots', keywords:['日志路径', '日志文件夹'] })
  if (accounts.value.some(a => a.provider === 'deepseek')) entries.push({ group:'limits', name:'DeepSeek 峰谷提示', target:'collection', keywords:['高峰时段'] })
  return entries.filter(item => [item.name, ...item.keywords ?? []].some(key => normalize(label(key)).includes(needle)))
    .sort((a, b) => Number(normalize(label(b.name)).includes(needle)) - Number(normalize(label(a.name)).includes(needle)))
}
