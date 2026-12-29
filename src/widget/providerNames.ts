import { providers } from '../state'

// 账户连接页按产品命名，额度显示沿用原有的平台标签。
export const displayNames: Record<string, string> = {
  ...providers, claude: 'Claude', gemini: 'Gemini', antigravity: 'Antigravity', mimo: 'Xiaomi MiMo', trae: 'Trae CN', qoder: 'Qoder',
}
