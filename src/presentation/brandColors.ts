// 用户保存的厂商配色按原有 ID 和显示顺序读取。默认色与标签来自 v0.111.0 界面，许可见 third_party/token-monitor。
export const brands: Record<string, { name: string; color: string }> = {
  'claude': { name: 'Claude', color: '#cc7c5e' },
  'codex': { name: 'Codex', color: '#49a3b0' },
  'openai': { name: 'OpenAI API', color: '#49a3b0' },
  'opencode': { name: 'OpenCode', color: '#000000' },
  'hermes': { name: 'Hermes Agent', color: '#d4af37' },
  'openclaw': { name: 'OpenClaw', color: '#ff4d4d' },
  'cursor': { name: 'Cursor', color: '#000000' },
  'antigravity': { name: 'Antigravity', color: '#4285f4' },
  'gemini': { name: 'Gemini', color: '#4285f4' },
  'cline': { name: 'Cline', color: '#9d4edd' },
  'amp': { name: 'Amp', color: '#f34e3f' },
  'droid': { name: 'Factory Droid', color: '#000000' },
  'kimi': { name: 'Kimi', color: '#16191e' },
  'qwen': { name: 'Qwen', color: '#615ced' },
  'grok': { name: 'Grok Build', color: '#000000' },
  'copilot': { name: 'GitHub Copilot', color: '#000000' },
  'pi': { name: 'Pi', color: '#000000' },
  'omp': { name: 'Oh My Pi', color: '#ed4abf' },
  'senpi': { name: 'OmO Native', color: '#00d4ff' },
  'goose': { name: 'Goose', color: '#ffffff' },
  'zed': { name: 'Zed', color: '#4173e7' },
  'kilo': { name: 'Kilo', color: '#f8f676' },
  'commandcode': { name: 'Command Code', color: '#8c4edd' },
  'mimo': { name: 'Xiaomi MiMo', color: '#000000' },
  'muse': { name: 'Muse Code', color: '#0866ff' },
  'zcode': { name: 'ZCode', color: '#000000' },
  'kiro': { name: 'Kiro', color: '#9046ff' },
  'codebuddy': { name: 'CodeBuddy', color: '#6c4dff' },
  'workbuddy': { name: 'WorkBuddy', color: '#0dc8a5' },
  'proma': { name: 'Proma', color: '#000000' },
  'catpaw': { name: 'CatPaw', color: '#00ffa2' },
  'qoder': { name: 'Qoder', color: '#2adb5c' },
  'qodercn': { name: 'Qoder CN', color: '#2adb5c' },
  'reasonix': { name: 'Reasonix', color: '#4d6bfe' },
  'dsh': { name: 'DeepSeek Harness', color: '#4d6bfe' },
  'cherrystudio': { name: 'Cherry Studio', color: '#ea5e5d' },
  'lmstudio': { name: 'LM Studio', color: '#6c5ce7' },
  'unsloth': { name: 'Unsloth', color: '#40b85a' },
  'devin': { name: 'Devin', color: '#000000' },
  'fx': { name: 'fx', color: '#000000' },
  'mcode': { name: 'MiniMax Code', color: '#f23f5d' },
  'mistral': { name: 'Mistral Vibe', color: '#fa520f' },
  'prime-agent': { name: 'Prime Agent', color: '#000000' },
  'jcode': { name: 'Jcode', color: '#000000' },
  'junie': { name: 'Junie', color: '#47e054' },
  'opencodereview': { name: 'OpenCodeReview', color: '#2bde5e' },
  'openrouter': { name: 'OpenRouter', color: '#6566f1' },
  'deepseek': { name: 'DeepSeek', color: '#4d6bfe' },
  'ernie': { name: 'ERNIE', color: '#167adf' },
  'xai': { name: 'xAI', color: '#000000' },
  'meta': { name: 'Meta', color: '#1d65c1' },
  'moonshot': { name: 'Moonshot', color: '#16191e' },
  'zai': { name: 'GLM', color: '#000000' },
  'zaiteam': { name: 'GLM Team', color: '#000000' },
  'cohere': { name: 'Cohere', color: '#39594d' },
  'xiaomi': { name: 'Xiaomi', color: '#000000' },
  'minimax': { name: 'MiniMax', color: '#f23f5d' },
  'doubao': { name: 'Doubao', color: '#1e37fc' },
  'hunyuan': { name: 'Hunyuan', color: '#0053e0' },
  'volcengine': { name: 'Volcengine', color: '#006eff' },
  'ollama': { name: 'Ollama', color: '#888888' },
  'trae': { name: 'Trae CN', color: '#32f08c' },
  'alibaba': { name: 'Alibaba Cloud', color: '#615ced' },
  'stepfun': { name: 'StepFun', color: '#000000' },
  'nvidia': { name: 'NVIDIA', color: '#74b71b' },
  'thinkingmachines': { name: 'Thinking Machines', color: '#000000' },
  'typesafe': { name: 'TypeSafe', color: '#000000' },
  'notion': { name: 'Notion AI', color: '#ffffff' },
  'manus': { name: 'Manus', color: '#ffffff' },
  'hark': { name: 'Hark', color: '#1c1c1c' },
  'opendesign': { name: 'OpenDesign', color: '#ffffff' },
  'thirdparty': { name: 'Third-party APIs', color: '#8090a6' },
  'default': { name: '其他工具', color: '#6ab4f0' },
}

// 采集来源与模型品牌分开识别，避免把第三方客户端的图标误用于模型。
const companies:[string,RegExp][]=[
  ['cursor',/^(cursor-)?auto$/],['ernie',/(^|\/)ernie($|[-_.:\s])/],
  ['claude',/sonnet|opus|haiku|claude|anthropic/],
  ['codex',/gpt|codex|openai|^o[134]($|-)|o[134]-(?:mini|pro|preview)/],
  ['gemini',/gemini|google|gemma/],['xai',/grok|xai/],['deepseek',/deepseek/],
  ['nvidia',/nvidia|nemotron/],['meta',/llama|meta|\bmuse-(spark|wonder|glimmer|image|voice)\b/],
  ['mistral',/mistral|codestral|mixtral/],['qwen',/qwen|qwq|qmodel|qvq/],
  ['kimi',/moonshot|kimi|k2d6-agent|(?:^|[^a-z0-9])k[23](?:$|[^a-z0-9])/],
  ['zai',/zhipu|z\.ai|\bzai\b|\bglm-|chatglm/],['cohere',/command-r|cohere/],
  ['xiaomi',/xiaomi|mimo/],['minimax',/minimax|\babab/],['doubao',/doubao|\bseed(?:$|-)/],
  ['stepfun',/stepfun|step-/],['hunyuan',/hunyuan|hy\d/],['devin',/devin|cognition|^swe[_-]/],
  ['thinkingmachines',/thinking[ -]?machines|inkling/],['opencode',/^big-pickle$/],
]
export function modelBrand(name: string) {
  const id = name.toLowerCase()
  return companies.find(([,test]) => test.test(id))?.[0]
}

// Gemini CLI 用工具专色。模型和额度仍遵循用户保存的 Gemini 配色。
export function clientColor(id: string, custom?: Record<string,string>) {
  return id === 'gemini' ? '#1e1e2e' : custom?.[id] || brands[id]?.color || brands.default.color
}

export function visibleColor(color:string){
  if(!/^#[a-f\d]{6}$/i.test(color))return color
  const n=parseInt(color.slice(1),16)
  const rgb=[n>>16,n>>8&255,n&255]
  if(rgb[0]*.2126+rgb[1]*.7152+rgb[2]*.0722>=42)return color
  return 'rgb('+rgb.map(v=>Math.round(v*.38+127.1)).join(', ')+')'
}
