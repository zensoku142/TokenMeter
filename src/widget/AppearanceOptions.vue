<script setup lang="ts">
import { computed, nextTick, reactive, ref } from 'vue'
import { defaultMotionReduction } from '../appearance'
import { imageError, loadBackground, wallpaper } from '../background'
import { nativeMaterial } from '../state'
import { t } from '../i18n'
import { fontFamilyForPreset, normalizeFontFamily, presetForFontFamily } from '../presentation/fonts'
import { supportsLocalizedCompactTokenUnits } from '../presentation/amounts'
import { useSettings } from './preferences'
import SurfaceLevel from './SurfaceLevel.vue'
import AppearanceSlider from './AppearanceSlider.vue'
import ThemeOptions from './ThemeOptions.vue'

const { label, api, options, patch, input } = useSettings()
const text = (key:string) => label('appearance.'+key)
const reset = t('恢复默认值')
const styles = { acrylic:'Acrylic',accent:'Accent',frosted:'Frosted',mica:'Mica','mica-alt':'MicaAlt' }
const special = computed(() => !!options.value!.frosted || nativeMaterial.value === 'basic')
const note = computed(() => {
  const o = options.value!
  if (o.windowsBackdrop.startsWith('mica')) return text('windowsBackdropMicaNote')
  return o.windowsBackdropFallback ? text('windowsBackdropFallback') : ''
})
const legacy = ref(false)
const imageFailed = ref(false)
const imageStatus = computed(() => text(imageFailed.value || imageError.value ? 'backgroundImageError' :
  wallpaper.value ? 'backgroundImageActive' : 'backgroundImageNone'))
async function changeImage(clear = false) {
  try {
    if (clear) {
      await api.value!.clearBackgroundImage()
      await loadBackground(false)
    } else {
      const result = await api.value!.chooseBackgroundImage()
      if (!result.bytes) return
      await loadBackground(true, result.bytes)
    }
    imageFailed.value = false
  } catch {
    // 图片校验失败时保留上次成功解码的图片，管理页也使用这份背景。
    imageFailed.value = true
  }
}
const roles = ['interface', 'display'] as const
type Role = typeof roles[number]
const families = { interface:'interfaceFontFamily',display:'displayFontFamily' } as const
const presets = { follow:'Follow',app:'App',system:'System',mono:'Mono',custom:'Custom' }
const editing = reactive({ interface:false, display:false })
const preview = reactive({ interface:'', display:'' })
const family = (role:Role) => options.value![families[role]]
const preset = (role:Role) => editing[role] ? 'custom' : presetForFontFamily(family(role), role)
async function changeFont(role:Role, kind:string, name='') {
  if (kind === 'custom' && !name) {
    editing[role] = true
    preview[role] = ''
    await nextTick()
    document.getElementById(role+'FontInput')?.focus()
    return
  }
  editing[role] = false
  await patch({[families[role]]:fontFamilyForPreset(kind,name,role)})
}
function submitFont(role:Role, event:Event) {
  const field = event.target as HTMLInputElement
  const value = normalizeFontFamily(field.value)
  if (value) void changeFont(role,'custom',value)
  else {
    editing[role] = false
    field.value = family(role)
  }
}
</script>

<template>
  <ThemeOptions />
  <div class="settings-subgroup settings-appearance-material">
    <div class="settings-group-header"><span>{{ text('group.material') }}</span></div>
    <div class="settings-item" data-reset-setting="systemGlass">
      <span class="settings-item-text">
        <span id="windowGlassEffectLabel" class="settings-item-title">{{ text('systemGlass') }}</span>
        <button v-show="!options!.systemGlass" class="settings-reset-button" :aria-label="reset" @click="patch({systemGlass:true})" />
      </span>
      <div class="inline-options" role="radiogroup" aria-labelledby="windowGlassEffectLabel">
        <label v-for="mode in ['system','off']" :key="mode" class="inline-option" :class="{selected:options!.systemGlass===(mode==='system')}">
          <input type="radio" name="systemGlassOption" :value="mode" :checked="options!.systemGlass===(mode==='system')"
            @change="patch({systemGlass:mode==='system'})" />
          <span>{{ text(mode==='system'?'glassEffectSystem':'glassEffectTransparent') }}</span>
        </label>
      </div>
    </div>
    <div v-show="options!.systemGlass" id="windowsBackdropRow" class="settings-item" data-reset-setting="windowsBackdrop">
      <span class="settings-item-text">
        <label class="settings-item-title" for="windowsBackdropInput">{{ text('windowsBackdrop') }}</label>
        <button v-show="options!.windowsBackdrop!=='acrylic'" class="settings-reset-button" :aria-label="reset" @click="patch({windowsBackdrop:'acrylic'})" />
      </span>
      <select id="windowsBackdropInput" :value="options!.windowsBackdrop" @change="input($event,'windowsBackdrop')">
        <option v-for="(suffix,key) in styles" :key="key" :value="key"
          :data-tm-select-description="key==='accent' ? text('windowsBackdropNote') : key.startsWith('mica') ? text('windowsBackdropMicaNote') : undefined">
          {{ text('windowsBackdrop'+suffix) }}
        </option>
      </select>
      <span v-show="note" class="settings-note settings-item-desc" id="windowsBackdropNote">{{ note }}</span>
    </div>
    <SurfaceLevel v-show="special" />
    <AppearanceSlider v-show="!special" field="glassOpacity" id="glassOpacityRow" />
    <AppearanceSlider v-show="!special" field="glassBlur" />
    <div class="settings-item background-image-setting">
      <span class="settings-item-text">
        <span class="settings-item-title">{{ text('backgroundImage') }}</span>
        <span id="backgroundImageStatus" class="settings-note settings-item-desc" role="status" :class="{error:imageFailed}">{{ imageStatus }}</span>
      </span>
      <div class="background-image-actions">
        <button id="chooseBackgroundImageButton" @click="changeImage()">{{ text('backgroundImageChoose') }}</button>
        <button v-show="wallpaper || imageError" id="clearBackgroundImageButton" @click="changeImage(true)">{{ text('backgroundImageClear') }}</button>
      </div>
    </div>
    <AppearanceSlider v-show="wallpaper" field="backgroundImageOpacity" />
  </div>
  <div class="settings-subgroup settings-appearance-type">
    <div class="settings-group-header"><span>{{ text('group.type') }}</span></div>
    <div class="settings-item" data-reset-setting="textSize">
      <span class="settings-item-text">
        <label for="textSizeInput" class="settings-item-title">{{ text('textSize') }}</label>
        <button v-show="options!.textSize!=='standard'" class="settings-reset-button" :aria-label="reset" @click="patch({textSize:'standard'})" />
      </span>
      <select id="textSizeInput" :value="options!.textSize" @change="input($event,'textSize')">
        <option v-for="size in ['Standard','Larger','Largest']" :key="size" :value="size.toLowerCase()">{{ text('textSize'+size) }}</option>
      </select>
      <span class="settings-note settings-item-desc" id="textSizeNote">{{ text('textSizeNote') }}</span>
    </div>
    <AppearanceSlider field="zoomFactor" />
    <div v-for="role in roles" :key="role" class="settings-font-field" :data-reset-setting="families[role]">
      <span class="settings-reset-heading">
        <label :for="role+'FontPreset'" class="settings-item-title">{{ text(role==='display'?'fontDisplay':'fontInterface') }}</label>
        <button v-show="presetForFontFamily(family(role),role)!=='app'" class="settings-reset-button" :aria-label="text('resetFont')" @click="changeFont(role,'app')" />
      </span>
      <div class="settings-font-input-row">
        <select :id="role+'FontPreset'" :value="preset(role)" @change="changeFont(role, ($event.target as HTMLSelectElement).value)">
          <template v-for="(suffix,key) in presets" :key="key">
            <option v-if="key!=='follow' || role==='display'" :value="key" :data-tm-select-description="text('fontPreset'+suffix+'Desc')">
              {{ text('fontPreset'+suffix) }}
            </option>
          </template>
        </select>
      </div>
      <div v-if="preset(role)==='custom'" :id="role+'FontCustomRow'" class="settings-font-custom-row">
        <label :for="role+'FontInput'">{{ text('fontCustomLabel') }}</label>
        <input :id="role+'FontInput'" type="text" maxlength="160" :placeholder="text('fontPlaceholder')"
          :value="editing[role]?'':family(role)" @change="submitFont(role,$event)"
          @input="preview[role]=normalizeFontFamily(($event.target as HTMLInputElement).value)"
          @keydown.enter="($event.target as HTMLInputElement).blur()" />
        <div class="settings-font-preview">
          <span>{{ text('fontPreview') }}</span>
          <span :id="role+'FontPreview'" :style="{fontFamily:preview[role] || family(role)}">Aa 中文 0123</span>
        </div>
      </div>
    </div>
  </div>
  <div class="settings-subgroup settings-appearance-usage">
    <div class="settings-group-header"><span>{{ text('group.usage') }}</span></div>
    <label class="settings-item checkbox-label">
      <span class="settings-item-text">{{ text('compactTotalTokens') }}</span>
      <input id="showCompactTotalTokensInput" type="checkbox" :checked="options!.showCompactTotalTokens" @change="input($event,'showCompactTotalTokens')" />
    </label>
    <div v-if="supportsLocalizedCompactTokenUnits(options!.locale)" class="settings-item" id="compactTokenUnitsRow" data-reset-setting="compactTokenUnits">
      <span class="settings-item-text">
        <label for="compactTokenUnitsInput">{{ text('compactTokenUnits') }}</label>
        <button v-show="options!.compactTokenUnits!=='localized'" class="settings-reset-button" :aria-label="reset" @click="patch({compactTokenUnits:'localized'})" />
      </span>
      <select id="compactTokenUnitsInput" :value="options!.compactTokenUnits" @change="input($event,'compactTokenUnits')">
        <option value="western">{{ text('compactTokenUnitsWestern') }}</option>
        <option value="localized">{{ text('compactTokenUnitsLocalized') }}</option>
      </select>
    </div>
    <label class="settings-item checkbox-label">
      <span class="settings-item-text">{{ text('liveTokenRate') }}</span>
      <input id="showLiveTokenRateInput" type="checkbox" :checked="options!.showLiveTokenRate" @change="input($event,'showLiveTokenRate')" />
      <span class="settings-note settings-item-desc" id="showLiveTokenRateNote">{{ text('liveTokenRateNote') }}</span>
    </label>
  </div>
  <div class="settings-subgroup settings-appearance-motion">
    <div class="settings-group-header"><span>{{ text('group.motion') }}</span></div>
    <div class="settings-item" data-reset-setting="reduceMotion">
      <span class="settings-item-text">
        <span class="settings-item-title" id="reduceMotionLabel">{{ text('reduceMotion') }}</span>
        <button v-show="options!.reduceMotion!==defaultMotionReduction" class="settings-reset-button" :aria-label="reset"
          @click="patch({reduceMotion:defaultMotionReduction})" />
      </span>
      <div class="inline-options" role="radiogroup" aria-labelledby="reduceMotionLabel">
        <label v-for="kind in ['system','on','off']" :key="kind" class="inline-option" :class="{selected:options!.reduceMotion===kind}">
          <input type="radio" name="reduceMotionOption" :checked="options!.reduceMotion===kind" :value="kind" @change="input($event,'reduceMotion')" />
          <span>{{ text('motion.'+kind) }}</span>
        </label>
      </div>
      <span class="settings-note settings-item-desc">{{ text('reduceMotionNote') }}</span>
    </div>
    <div class="settings-item" data-reset-setting="tokenNumberAnimation">
      <span class="settings-item-text">
        <label for="tokenNumberAnimationInput">{{ text('tokenNumberAnimation') }}</label>
        <button v-show="options!.tokenNumberAnimation!=='roll'" class="settings-reset-button" :aria-label="reset" @click="patch({tokenNumberAnimation:'roll'})" />
      </span>
      <select id="tokenNumberAnimationInput" :value="options!.tokenNumberAnimation" @change="input($event,'tokenNumberAnimation')">
        <option v-for="type in ['roll','count']" :key="type" :value="type">{{ text('tokenNumberAnimation.'+type) }}</option>
      </select>
    </div>
  </div>
  <ThemeOptions vendors />
  <div id="appearanceLegacyGroup" class="settings-subgroup">
    <button id="appearanceLegacyToggle" class="settings-group-header cursor-settings-toggle" :aria-expanded="legacy"
      aria-controls="appearanceLegacyDetails" @click="legacy=!legacy">
      <span>{{ label('advanced.title') }}</span><span class="cursor-disclosure-icon"></span>
    </button>
    <div id="appearanceLegacyDetails" class="cursor-settings-details" :inert="!legacy" :aria-hidden="!legacy">
      <div>
      <label class="settings-item checkbox-label">
        <span class="settings-item-text">{{ text('swapSettingsRefresh') }}</span>
        <input id="swapSettingsRefreshInput" type="checkbox" :checked="options!.settingsInTitlebar" @change="input($event,'settingsInTitlebar')" />
      </label>
      <label class="settings-item checkbox-label">
        <span class="settings-item-text">{{ text('toolIcons') }}</span>
        <input id="toolIconsInput" type="checkbox" :checked="options!.showToolIcons" @change="input($event,'showToolIcons')" />
      </label>
      </div>
    </div>
  </div>
</template>
