<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { formatCurrencyAmount } from '../presentation/amounts'
import { providerColors } from '../metrics'
import { displayNames } from '../widget/providerNames'
import { visibleQuota } from '../widget/display'
import { useView, type Account } from './view'

const {accounts,word,prefs,shown,canUseDetails}=useView()
const now=ref(Date.now())
const used=computed(()=>!!prefs.value?.showLimitUsed)
let minute:number|undefined
watch(shown,visible=>{
  clearInterval(minute)
  if(!visible)return
  now.value=Date.now()
  minute=window.setInterval(()=>{now.value=Date.now()},60_000)
},{immediate:true})
onBeforeUnmount(()=>clearInterval(minute))
function countdown(ms:number) {
  const minutes=Math.max(0,Math.round(ms/60000))
  const hours=Math.floor(minutes/60)
  if(hours>=24)return Math.floor(hours/24)+'d '+hours%24+'h'
  if(hours)return hours+'h '+minutes%60+'m'
  return minutes?minutes+'m':'<1m'
}
function metrics(account:Account) {
  const provider=account.provider
  const show=visibleQuota(prefs.value?.limitProviderHiddenItems,provider)
  return account.windows.flatMap(w=>{
    const kind=String(w.kind||'')
    const label=String(w.label||'')
    if(!show({kind,label,metric:w.metric}))return []
    const remaining=w.remainingPercent==null?undefined:Number(w.remainingPercent)
    const percent=remaining==null?undefined:used.value?100-remaining:remaining
    const left=w.resetsAt?Date.parse(String(w.resetsAt))-now.value:0
    const minutes=Number(w.windowMinutes)
    const ratio=left/(minutes*60000)
    const pace=ratio>0&&ratio<=1?(used.value?1-ratio:ratio)*100:undefined
    const value=w.metric==='credits'?formatCurrencyAmount(Number(w.remaining),String(w.currency))
      :percent==null?String(w.value??'—'):Math.round(percent)+'%'
    return [{label,percent,value,reset:left>0?countdown(left):'',remaining,pace,
      alert:prefs.value?.dashboardHighlightLowLimits && remaining!=null && remaining<20}]
  })
}
const rows=computed(()=>{
  // 同步包只有用量。单独看远端设备时不可挂上本机的额度账户。
  if(!canUseDetails.value)return []
  const options=prefs.value
  const order=(options?.dashboardQuotaProviderOrder||'').split(',').filter(Boolean)
  const colors=options?.vendorColors as Record<string,string>|undefined
  const siblings=new Map<string,number>()
  for(const a of accounts.value)siblings.set(a.provider,(siblings.get(a.provider)||0)+1)
  return accounts.value.map(a=>{
    const id=a.provider
    const name=displayNames[id]||id
    const suffix=a.accountName
    const title=!suffix||siblings.get(id)===1?name:options?.showHomeLimitProviderNames || !options?.showToolIcons?name+' · '+suffix:suffix
    const color=colors?.[id]||providerColors[id]||'var(--accent)'
    const windows=metrics(a)
    return {id,title,color,key:a.accountKey,plan:a.planLabel,windows,
      level:Math.min(...windows.map(w=>w.remaining===100?101:w.remaining??100)),rank:order.includes(id)?order.indexOf(id):order.length}
  }).filter(a=>a.windows.length).sort((a,b)=>a.rank-b.rank||a.level-b.level)
})
</script>
<template>
  <section id="dashQuotasCard" class="dash-glass-card dash-quotas-col home-module-limits">
    <div class="dash-section-head">
      <h2 class="dash-section-title">{{ word('home.limits') }}</h2>
      <span id="dashQuotasCount" class="dash-surface-sub">{{ word(!rows.length?'quotas.empty':used?'settings.limits.barsUsed':'settings.limits.barsRemaining') }}</span>
    </div>
    <div class="dash-quotas-viewport">
      <div id="dashQuotas" class="home-module-body dash-quotas-list">
        <div v-if="!rows.length" class="dash-ghost-list dash-ghost-list--quotas" aria-hidden="true">
          <div v-for="i in 3" :key="i" class="home-limit-account is-ghost">
            <div class="home-limit-account-head"><i class="ghost-fill"/><span class="home-list-name"><i class="ghost-bar"/></span></div>
            <div class="home-limit-windows"><div class="home-limit-window">
              <span class="home-limit-window-label"><i class="ghost-bar"/></span>
              <span class="home-limit-reset"></span><span class="home-limit-track"></span><span class="home-list-value"><i class="ghost-bar"/></span>
            </div></div>
          </div>
        </div>
        <article v-for="row of rows" :key="row.key" class="home-limit-account" :data-provider="row.id" :style="{'--provider':row.color}">
          <div class="home-limit-account-head">
            <span v-if="prefs?.showToolIcons!==false" class="home-list-mark row-icon limit-icon" :class="'row-icon-'+row.id"></span>
            <span class="home-list-name">{{ row.title }}</span><span v-if="row.plan" class="home-limit-plan">{{ row.plan }}</span>
          </div>
          <div class="home-limit-windows">
            <div v-for="(w,i) of row.windows" :key="i" class="home-limit-window"
              :class="{'is-untouched':w.remaining===100,'is-alert':w.alert,'is-empty':w.alert&&!w.remaining,'is-value':w.percent==null}">
              <span class="home-limit-window-label">{{ w.label }}</span>
              <template v-if="w.percent!=null">
                <span class="home-limit-reset">{{ w.reset }}</span>
                <span class="home-limit-track" :class="{'has-pace':w.pace!=null}" :style="{'--fraction':w.percent+'%'}">
                  <span class="home-limit-meter"><span class="home-limit-fill" /></span>
                  <span class="home-limit-tip" aria-hidden="true" />
                  <span v-if="w.pace!=null" class="home-limit-pace" :style="{left:w.pace+'%'}"></span>
                </span>
              </template>
              <span class="home-list-value">{{ w.value }}</span>
            </div>
          </div>
        </article>
      </div>
    </div>
  </section>
</template>
