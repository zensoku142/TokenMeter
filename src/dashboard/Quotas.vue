<script setup lang="ts">
import { brandMark } from '../presentation/marks'
import { createHomeLimitMotion } from '../presentation/meters'
import { computed, onBeforeUnmount, onBeforeUpdate, onMounted, onUpdated, ref, watch } from 'vue'
import { quotaRows } from '../presentation/quotas'
import { brands } from '../presentation/brandColors'
import { visibleColor } from './topology'
import { displayNames } from '../widget/providerNames'
import { useView } from './view'

const {accounts,quotaProviders,word,prefs,lang,shown,reduced,tab,canUseDetails}=useView()
const list = ref<HTMLElement>()
const motion = createHomeLimitMotion({
  formatPercent: value => Math.round(value) + '%',
  numberMode: () => String(prefs.value?.tokenNumberAnimation || 'roll'),
  prefersReducedMotion: () => reduced.value || tab.value !== 'activity',
})
let previous: ReturnType<typeof motion.capture> | undefined
// 复用小窗的剩余量、重置和数字插值。先读上一帧，更新后按账户和额度窗口配对。
onBeforeUpdate(() => {
  previous = list.value && !reduced.value ? motion.capture(list.value) : undefined
})
function animateRows() {
  const el = list.value
  if (el) motion.animate(el, previous, {entry: !previous?.size})
  previous = undefined
}
onMounted(animateRows)
onUpdated(animateRows)
watch([reduced,tab], () => {
  if (!reduced.value && tab.value === 'activity') return
  motion.settle()
  list.value?.getAnimations({subtree:true}).forEach(a => a.cancel())
})
onBeforeUnmount(() => motion.settle())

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
const rows=computed(()=>{
  // 同步包只有用量。单独看远端设备时不可挂上本机的额度账户。
  if(!canUseDetails.value)return []
  const options=prefs.value
  const order=quotaProviders.value
  const colors=options?.vendorColors as Record<string,string>|undefined
  const siblings=new Map<string,number>()
  for(const a of accounts.value)siblings.set(a.provider,(siblings.get(a.provider)||0)+1)
  return accounts.value.map(a=>{
    const id=a.provider
    const name=displayNames[id]||id
    const suffix=a.accountName
    const title=!suffix||siblings.get(id)===1?name:options?.showHomeLimitProviderNames || !options?.showToolIcons?name+' · '+suffix:suffix
    const color=visibleColor(colors?.[id]||brands[id]?.color||brands.default.color)
    const windows=quotaRows(a,lang.value,options?.limitProviderHiddenItems,used.value,now.value)
    const label=(a.planLabel||suffix||'').trim()
    const plan=label.includes('@')?'':label.replace(/^[a-z]/,c=>c.toUpperCase())
    return {id,title,color,key:a.accountKey,plan,windows,
      level:Math.min(...windows.map(w=>w.remaining??100)),rank:order.indexOf(id)}
  }).filter(a=>a.windows.length).sort((a,b)=>{
    // 用户指定排序后，同一平台的多个连接保持账户列表顺序；否则最低余额优先。
    return (options?.dashboardQuotaProviderOrder ? 0 : a.level-b.level) || a.rank-b.rank
  }).slice(0,24)
})
</script>
<template>
  <section id="dashQuotasCard" class="dash-glass-card dash-quotas-col home-module-limits">
    <div class="dash-section-head">
      <h2 class="dash-section-title">{{ word('home.limits') }}</h2>
      <span id="dashQuotasCount" class="dash-surface-sub">{{ word(!rows.length?'quotas.empty':used?'settings.limits.barsUsed':'settings.limits.barsRemaining') }}</span>
    </div>
    <div class="dash-quotas-viewport">
      <div id="dashQuotas" ref="list" class="home-module-body dash-quotas-list">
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
            <!-- 小窗的图标开关只影响这里的账户标题，图标列始终存在。 -->
            <span aria-hidden="true" class="home-list-mark row-icon limit-icon" v-bind="brandMark(row.id,'limit')"></span>
            <span class="home-list-name">{{ row.title }}</span><span v-if="row.plan" class="home-limit-plan">{{ row.plan }}</span>
          </div>
          <div class="home-limit-windows">
            <div v-for="(w,i) of row.windows" :key="i" class="home-limit-window"
              :data-limit-motion-key="[row.key,row.title,w.key].join('\0')"
              :data-limit-remaining-percent="w.remaining" :data-limit-reset-at="w.reset"
              :class="{'is-untouched':w.remaining!=null&&w.remaining>=99.5,'is-low':prefs?.dashboardHighlightLowLimits&&w.remaining!=null&&w.remaining>0&&w.remaining<20,
                'is-exhausted':prefs?.dashboardHighlightLowLimits&&w.remaining===0,'is-value':w.percent==null}">
              <span class="home-limit-window-label">{{ w.title }}</span>
              <span class="home-limit-reset">{{ w.countdown }}</span>
              <template v-if="w.percent!=null">
                <span class="home-limit-track" :class="{'has-pace':w.pace!=null}" :data-limit-fill="w.percent.toFixed(1)"
                  :style="{'--home-limit-fill':w.percent.toFixed(1)+'%', '--home-limit-pace':w.pace==null?undefined:w.pace.toFixed(1)+'%'}">
                  <span class="home-limit-meter"><span class="home-limit-ghost" /><span class="home-limit-fill" /></span>
                  <span class="home-limit-tip" aria-hidden="true" />
                  <span v-if="w.pace!=null" class="home-limit-pace" aria-hidden="true"></span>
                </span>
              </template>
              <span class="home-list-value" :data-limit-motion-value="w.percent==null?undefined:Math.round(w.percent)"
                :data-limit-motion-text="w.percent==null?undefined:w.value">{{ w.value }}</span>
            </div>
          </div>
        </article>
      </div>
    </div>
  </section>
</template>
