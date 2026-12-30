import { computed, inject, onBeforeUnmount, onMounted, provide, reactive, ref, shallowRef, watch, type InjectionKey } from 'vue'
import { t } from '../i18n'
import { configureRates, formatCompactCurrencyFromUsd, formatCompactTokens, formatCurrencyFromUsd } from '../presentation/amounts'
import { interfaceLocale } from '../presentation/language'
import { DEFAULT_DASHBOARD_INTERFACE_FONT, resolveEffectiveFontSettings, shouldReduceMotion } from '../presentation/fonts'
import { themeCssVarEntries } from '../presentation/palette'
import { mount as mountSelects } from '../presentation/selects'
import { type LiveRate } from '../tokenRate'
import { overviewDay } from '../overview'
import { groupSessions, sessionExpiry, type SessionGroup } from './sessions'
import { createBridge, type DashboardFeedback, type DashboardSettings, type MonitorData } from './bridge'
import labels from './labels.json'
import type { Axis,DayRow } from './series'

export type Stats = MonitorData['stats']
export type Period = Stats['periods'][string]
export type Session = Period['sessions'][string]
export type Device = Stats['devices'][number]
export type Account = Stats['limits']['providers'][number]
export type Tab = 'activity' | 'trends'
export type Detail = { kind:'machine'|'workspace'|'session'|'model'|'tool'|'day'; id:string; axis?:Axis; day?:DayRow }
export const manualPeriods = ['today','yesterday','week','last7','last30','month','allTime']
// 仅保留界面正在使用的译文。来源为 Token Monitor v0.111.0，MIT，见 third_party/token-monitor/LICENSE。
const languages = ['zh-CN','en','zh-TW','ja','ko','es','pt-BR']

function applyAppearance(config: DashboardSettings) {
  const root = document.documentElement
  const context = config.fontContext
  const fonts = resolveEffectiveFontSettings({
    interfaceFontFamily: String(config.interfaceFontFamily || ''),
    displayFontFamily: String(config.displayFontFamily || ''),
  }, {...context,preferredLanguages:[...navigator.languages],interfaceDefault:DEFAULT_DASHBOARD_INTERFACE_FONT})
  root.lang = context.locale
  root.dataset.reduceMotion = config.reduceMotion
  const css = root.style
  const {frosted, glassOpacity, glassBlur} = config
  for (const {name,value} of themeCssVarEntries(config.themeColors,frosted ?? undefined)) {
    if (value==null) css.removeProperty(name)
    else css.setProperty(name,value)
  }
  css.setProperty('--ui-font', fonts.interfaceFont)
  css.setProperty('--display-font', fonts.displayFont)
  if (frosted) {
    root.dataset.frosted = frosted.dark ? 'dark' : 'light'
    css.setProperty('--surface-alpha', String(frosted.alpha))
  } else {
    delete root.dataset.frosted
    css.removeProperty('--surface-alpha')
  }
  const level = frosted ? 0 : glassBlur/100
  css.setProperty('--glass-alpha',frosted?'var(--surface-alpha)':(glassOpacity/100).toFixed(2))
  css.setProperty('--line-alpha',(.10+.09*level).toFixed(3))
  css.setProperty('--line-strong-alpha',(.18+.14*level).toFixed(3))
  css.setProperty('--control-alpha',(.03+.045*level).toFixed(3))
  const solid = root.dataset.backdrop === 'solid'
  for (const node of [root,document.body]) node.classList.toggle('native-material-opaque',solid)
  configureRates(config.currencyRatesEffective as Record<string,number>)
}

function useDashboard() {
  const feedback = reactive<DashboardFeedback>({ error:'', label:'', busy:false, pending:'', activity:'' })
  const prefs = shallowRef<DashboardSettings>()
  const stats = shallowRef<Stats>()
  const history = shallowRef<MonitorData['history']>()
  const accounts = shallowRef<Account[]>([])
  const deviceId = ref('all')
  const period = ref('today')
  const tab = ref<Tab>('activity')
  const drawer = shallowRef<Detail>()
  const highlight=shallowRef<{axis:Axis;id:string}>()
  const shown = ref(true)
  const refreshing = ref(false)
  const saveError = ref(false)
  const shortcutError = ref(false)
  const live = shallowRef<LiveRate>()
  const lang = computed(() => interfaceLocale(prefs.value?.locale || 'zh-CN'))
  const mac = computed(() => prefs.value?.fontContext.platform==='darwin')
  const system = matchMedia('(prefers-reduced-motion: reduce)')
  const prefersReduced = ref(system.matches)
  const reduced = computed(() => !shown.value || shouldReduceMotion(prefs.value?.reduceMotion,prefersReduced.value))
  const keys = computed<string[]>(() => {
    const cfg = prefs.value
    if (!cfg) return manualPeriods
    // 手动时段始终按界面顺序显示。只有跟随主窗才读用户排序和近一年。
    const initial = cfg.periodTabOrder
    const source = !cfg.dashboardFollowPeriodTabs ? manualPeriods.filter(k=>cfg.dashboardVisiblePeriods.includes(k))
      : Array.isArray(initial) && initial.length >= 3 ? initial : ['today',cfg.periodMonthMode,'allTime']
    const result = Array.from(new Set(source)).filter((k): k is string => typeof k==='string' && (manualPeriods.includes(k)||k==='year'))
    return result.length ? result : ['today','month','allTime']
  })
  const quotaProviders = computed(() => {
    const configured=(prefs.value?.dashboardQuotaProviderOrder||'').split(',')
    const connected=new Set(accounts.value.map(a=>a.provider))
    // 未指定顺序以及多个平台额度相同时，沿用额度列表的默认顺序。
    const defaults=['claude','codex','openai','nayuto','opencode','cursor','antigravity','kimi','copilot','mimo','zai','workbuddy','qoder','deepseek','minimax','gemini','openrouter','trae']
    return [...new Set([...configured,...defaults,...connected])].filter(id=>connected.has(id))
  })
  const devices = computed(() => {
    // 旧偏好以 local 作为本机查看范围，按设备标识覆盖硬件检测值。
    const selected = (prefs.value?.deviceIconOverrides as { local?: Record<string,string> })?.local
    return (stats.value?.devices || []).map(d => {
      const kind=selected?.[d.deviceId]||d.deviceKind
      const deviceKind=['laptop','server','cloud','mini','workstation','linux'].includes(kind)?kind:'desktop'
      return deviceKind===d.deviceKind?d:{...d,deviceKind}
    })
  })
  const device = computed(() => devices.value.find(d=>d.deviceId===deviceId.value))
  const current = computed(() => (device.value || stats.value)?.periods[period.value])
  const range = computed(() => (device.value || stats.value)?.nativeRangeWindows[period.value])
  const records = computed(() => {
    const source = history.value
    if (!source || !device.value || devices.value.length===1) return source
    return source.deviceHistories?.find(h=>h.deviceId===deviceId.value)?.history
  })
  const days = computed(() => {
    const r=range.value
    return r ? (records.value?.daily || []).filter(row=>row.date>=r.start && row.date<=r.end) : []
  })
  const velocity = computed(() => device.value?.isLocal===false ? undefined : live.value)
  const clock=ref(Date.now())
  watch([current,shown],()=>{if(shown.value)clock.value=Date.now()},{flush:'sync'})
  const sessions=computed(()=>{
    const selected=current.value
    if(!selected)return []
    return groupSessions(selected,(device.value||stats.value)?.periods.allTime,
      range.value?.end===overviewDay(new Date(clock.value)),clock.value)
  })
  const running=computed(()=>sessions.value.filter(s=>s.active))
  const liveSessions=computed(()=>{
    const source=device.value||stats.value
    return period.value==='today'||!source?sessions.value:
      groupSessions(source.periods.today,source.periods.allTime,true,clock.value)
  })
  const liveCount=computed(()=>liveSessions.value.filter(row=>row.active).length)
  // 只在下一次确实有状态过期时重新归组。隐藏和卸载同时释放计时器。
  watch([sessions,liveSessions,shown],([listed,live,visible],_,invalidate)=>{
    if(!visible)return
    const now=clock.value
    let next=Infinity
    for(const list of listed===live?[listed]:[listed,live])for(const group of list)for(const row of group.rows){
      const at=sessionExpiry(row,now)
      if(at)next=Math.min(next,at)
    }
    if(next===Infinity)return
    const id=window.setTimeout(()=>{clock.value=Date.now()},Math.max(1,next-Date.now()))
    invalidate(()=>clearTimeout(id))
  })
  const busyProjects=computed(()=>{
    const counts=new Map<string,number>()
    for(const {owner} of running.value){
      const key=owner.projectLabel
      counts.set(key,(counts.get(key)||0)+1)
    }
    return counts
  })
  // 某台有用量的设备没传会话时，总数未知，不能把本机明细数量当成全部。
  const completeSessions=computed(()=>period.value!=='allTime' && (device.value?[device.value]:devices.value).every(d=>{
    const p=d.periods[period.value]
    return !(p.totalTokens || p.costUsd) || Object.keys(p.sessions).length>0
  }))
  const projects=computed(()=>Object.values(current.value?.projects||{}).sort((a,b)=>b.tokens-a.tokens))
  const sessionName=(row:Session)=>prefs.value?.sessionTitlesEnabled!==false?row.title
    :row.projectLabel || row.latestModel || word('topology.generalWorkspace')
  const title=(row:SessionGroup)=>row.review?word('sessions.backgroundReviews'):sessionName(row.owner)
  const groupHint=(group:SessionGroup)=>group.review?word('sessions.backgroundReviewCount',{count:group.rows.length})
    :group.rows.length>1?word('sessions.subagentCount',{count:group.rows.length-1}):''
  const canUseDetails = computed(() => !device.value || device.value.isLocal)
  function word(id:string,args:Record<string,string|number>={}) {
    if (id==='period.year') return prefs.value?.periodYearLabel || t('近一年')
    const row = labels[id as keyof typeof labels]
    const value = row?.[languages.indexOf(lang.value)] || row?.[1] || t(id)
    return value.replace(/\{(\w+)\}/g,(_,name)=>String(args[name]??''))
  }
  function compact(n:number) { return formatCompactTokens(n,String(prefs.value?.compactTokenUnits || 'localized'),lang.value) }
  function money(n:number,short=false) {
    const p=prefs.value
    const currency=String(p?.currency || 'USD')
    return short ? formatCompactCurrencyFromUsd(n,currency,String(p?.compactTokenUnits||'localized'),lang.value)
      : formatCurrencyFromUsd(n,currency)
  }
  function minutes(ms:number|null|undefined) {
    if (ms==null) return '—'
    const n=Math.max(0,Math.round(ms/60000))
    return n>=60? Math.floor(n/60)+'h '+n%60+'m' : n+'m'
  }

  let bridge: ReturnType<typeof createBridge>
  let selects: ReturnType<typeof mountSelects> | undefined
  let stopped=false
  let revision=0
  let pending: MonitorData | undefined
  function apply(next: MonitorData) {
    // 首屏可预先放入缓存。后续隐藏期间的新值只保留最后一份，避免恢复时重放旧变化。
    if (!shown.value && stats.value) { pending=next; return }
    stats.value=next.stats
    history.value=next.history
    accounts.value=next.stats.limits.providers
    if (!device.value && deviceId.value!=='all') deviceId.value='all'
  }
  function setVisible(value:boolean) {
    shown.value=value
    if (value && pending) {
      apply(pending)
      pending=undefined
    }
  }
  function choose(key:string) {
    if (!keys.value.includes(key)) return
    period.value=key
    bridge.dashboard.selectPeriod(key)
  }
  function accept(next: DashboardSettings) {
    if (stopped) return
    applyAppearance(next)
    prefs.value=next
    if (!keys.value.includes(period.value)) choose(keys.value[0])
  }
  async function refresh(force=false) {
    const ticket=++revision
    if (force) refreshing.value=true
    try {
      const next=await bridge.getUsage(force)
      if (!stopped && ticket===revision) apply(next)
    } catch {
      // 数据桥已显示重试入口，后来的失败不能抹掉先前可用的完整数据。
    } finally {
      if (ticket===revision) refreshing.value=false
    }
  }
  async function save(patch:Record<string,unknown>, quick=false) {
    const error=quick ? shortcutError : saveError
    error.value=false
    try {
      // 桥在写入成功后推送已合并的设置。再次主动读取会让同一张图在一帧内重建两次。
      await bridge.updateSettings(patch)
      return true
    } catch {
      error.value=true
      return false
    }
  }
  function visibility() {
    if (!mac.value) return
    setVisible(!document.hidden)
    if (!document.hidden) void refresh()
  }
  function onMotion() { prefersReduced.value=system.matches }
  const api=()=>bridge
  watch([deviceId,period,tab],()=>{drawer.value=undefined;highlight.value=undefined})
  onMounted(async()=>{
    bridge=createBridge(feedback,setVisible)
    bridge.onSettingsPush(accept)
    bridge.onDashboardHistoryChanged(()=>void refresh())
    bridge.onDashboardLiveRates(data=>{ live.value=data })
    bridge.onStatsPush(next=>{
      accounts.value=next.limits.providers
      if (stats.value && stats.value.historyRevision===next.historyRevision) stats.value=next
    })
    document.addEventListener('visibilitychange',visibility)
    system.addEventListener('change',onMotion)
    selects=mountSelects({t:word})
    try {
      const next=await bridge.getSettings()
      if (stopped || !next) return
      accept(next)
      choose(keys.value.includes(next.defaultUsageRange)?next.defaultUsageRange:keys.value[0])
      accounts.value=bridge.dashboard.initialStats()?.limits.providers||[]
    } finally {
      if (!stopped) {
        bridge.dashboard.ready()
        void refresh()
      }
    }
  })
  onBeforeUnmount(()=>{
    stopped=true
    bridge.destroy()
    selects?.destroy()
    document.removeEventListener('visibilitychange',visibility)
    system.removeEventListener('change',onMotion)
  })
  return {api,feedback,prefs,lang,mac,stats,records,accounts,quotaProviders,devices,deviceId,device,current,period,range,days,keys,
    tab,drawer,highlight,shown,reduced,canUseDetails,velocity,refreshing,saveError,shortcutError,
    sessions,running,liveCount,projects,busyProjects,completeSessions,title,sessionName,groupHint,clock,word,compact,money,minutes,choose,refresh,save}
}

const context: InjectionKey<ReturnType<typeof useDashboard>> = Symbol('dashboard')
export function provideDashboard() {
  const state=useDashboard()
  provide(context,state)
  return state
}
export function useView() { return inject(context)! }
