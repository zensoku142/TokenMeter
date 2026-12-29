<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { t } from '../i18n'
import { dark } from '../state'
import { brands } from '../presentation/brandColors'
import { type Palette } from '../appearance'
import { decodeThemeCode, encodeThemeCode, mergeThemeColors, palettes } from '../presentation/palette'
import { colorPicker } from './bridge'
import { useSettings } from './preferences'

const props = defineProps<{ vendors?: boolean }>()
const { label, options, patch, api } = useSettings()
const title = (id: string) => label('appearance.' + id)
const colors = computed(() => options.value!.themeColors)
const selected = computed(() => {
  if (options.value!.macGlassFollowSystem) return 'system'
  const preset = options.value!.themeBase
  const spec = palettes[preset === 'default' ? 'classic' : preset as 'light' | 'dark']
  return spec && Object.entries(spec).every(([k,v]) => colors.value[k as keyof Palette].toLowerCase() === v) ? preset : ''
})
const base = computed(() => {
  const theme = options.value!.themeBase
  if (theme === 'default') return palettes.classic
  return palettes[theme === 'system' ? (dark.value ? 'dark' : 'light') : theme === 'dark' ? 'dark' : 'light']
})
const expanded = ref(false)
const opened = ref(false)
const code = ref('')
const status = ref('')
const id = computed(() => props.vendors ? 'themeVendor' : 'themeAdvanced')
const swatches = computed(() => props.vendors ? Object.keys(brands) : ['bg','text','muted','accent','chart'])
function displayName(key: string) {
  if (!props.vendors) return title('color.' + key)
  return key === 'default' ? title('vendorDefault') : brands[key].name
}
function current(key: string) {
  if (!props.vendors) return colors.value[key as keyof Palette]
  return options.value!.vendorColors?.[key] || brands[key].color
}
function original(key: string) {
  return props.vendors ? brands[key].color : base.value[key as keyof Palette]
}
watch(() => encodeThemeCode(colors.value), value => { code.value = value }, { immediate: true })
// 首次打开才生成色块。关闭时保留内容高度，折叠动画才能从当前布局平滑返回。
watch(expanded, v => {
  if (v) opened.value = true
  else colorPicker.close()
})
onBeforeUnmount(() => colorPicker.close())

async function setPreset(key: string) {
  status.value = ''
  colorPicker.close()
  if (key === 'system') return patch({ macGlassFollowSystem: true })
  const theme = key === 'default' ? palettes.classic : key === 'light' ? palettes.light : palettes.dark
  return patch({ macGlassFollowSystem:false, themeBase:key, themeColors:theme })
}
function setTheme(value: Palette) {
  if (!options.value!.macGlassFollowSystem) return patch({themeColors:value})
  return patch({[dark.value ? 'macGlassDarkColors':'macGlassLightColors']:value})
}
async function applyCode() {
  const result = decodeThemeCode(code.value)
  if (!result.ok) {
    status.value = result.reason === 'unsupportedVersion' ? 'themeCodeUnsupported' : 'themeCodeInvalid'
    return
  }
  if (await setTheme(mergeThemeColors(result.colors))) {
    code.value = result.code
    status.value = 'themeCodeApplied'
  }
}
async function copy() {
  try {
    await api.value?.copyText(encodeThemeCode(colors.value))
    status.value = 'themeCodeCopied'
  } catch { status.value = 'themeCodeCopyFailed' }
}
async function paste() {
  try { code.value = await navigator.clipboard.readText() }
  catch { status.value = 'themeCodeCopyFailed'; return }
  await applyCode()
}
async function write(key: string, value: string) {
  if (!props.vendors) return setTheme({ ...colors.value, [key]: value })
  const next = { ...options.value!.vendorColors }
  if (value === original(key)) delete next[key]
  else next[key] = value
  return patch({ vendorColors:next })
}
function pick(key: string, event: MouseEvent) {
  const button = event.currentTarget as HTMLButtonElement
  colorPicker.open({
    button, name:displayName(key),
    preview(value) { button.style.setProperty('--swatch-color',value) },
    async save(value) {
      if (!await write(key,value)) throw new Error(t('保存失败，请重试'))
    },
  }, event.detail === 0)
}
function reset(key?: string) {
  colorPicker.close()
  void colorPicker.enqueue(async () => {
    if (key) return write(key, original(key))
    if (props.vendors) return patch({vendorColors:{}})
    return setTheme(base.value)
  })
}
</script>

<template>
  <div class="settings-subgroup" :class="vendors ? 'settings-appearance-vendors' : 'settings-theme-group'">
    <template v-if="!vendors">
      <div class="settings-group-header">
        <span id="interfaceThemeLabel">{{ title('themeTitle') }}</span>
        <button id="resetThemeColorsButton" class="tool-header-action" :aria-label="title('resetAll')" @click="reset()">↺</button>
      </div>
      <div id="themePresetChips" class="theme-preset-chips">
        <button v-for="key in ['system','light','dark','default']" :key="key" class="theme-preset-chip"
          :data-preset-id="key" :aria-pressed="selected===key" :class="{ active:selected===key }" @click="setPreset(key)">
          <span v-if="key==='system'" class="theme-preset-system-icon"></span>
          <span v-else class="theme-preset-dot" :class="key"></span>
          <span>{{ title(key==='system'?'followSystem':'preset.'+key) }}</span>
        </button>
      </div>
    </template>
    <div class="theme-color-accordion" :id="id+'Group'" :class="{expanded}">
      <button class="settings-group-header cursor-settings-toggle" :id="id+'Toggle'" :aria-expanded="expanded"
        :aria-controls="id+'Details'" @click="expanded=!expanded">
        <span>{{ title(vendors ? 'vendorTitle':'customizeTheme') }}</span><span class="cursor-disclosure-icon"></span>
      </button>
      <div class="cursor-settings-details" :id="id+'Details'" :inert="!expanded" :aria-hidden="!expanded">
        <div>
        <div v-if="vendors" class="settings-note-row">
          <span class="settings-note">{{ title('vendorNote') }}</span>
          <button id="resetVendorColorsButton" class="tool-header-action" :aria-label="title('resetBrand')" @click="reset()">↺</button>
        </div>
        <div :id="vendors?'vendorColorList':'themeColorGrid'" :class="vendors?'vendor-color-list':'color-picker-grid'">
          <template v-if="opened">
            <div v-for="key in swatches" :key="key" :class="vendors?'vendor-color-row':'color-picker-row'" :data-color-key="key">
              <span class="settings-reset-heading">
                <span :class="vendors?'vendor-color-name':'color-picker-name'">{{ displayName(key) }}</span>
                <button v-show="current(key).toLowerCase()!==original(key).toLowerCase()" class="settings-reset-button" :aria-label="title('resetColor')" @click="reset(key)" />
              </span>
              <button class="color-picker-swatch" aria-haspopup="dialog" aria-expanded="false" aria-controls="appearanceColorPicker"
                :aria-label="displayName(key)" :data-color="current(key)" :style="{ '--swatch-color':current(key) }" @click="pick(key,$event)" />
            </div>
          </template>
        </div>
        <template v-if="!vendors">
          <label for="themeCodeInput">{{ title('themeCodeLabel') }}</label>
          <div class="hub-secret-row">
            <input id="themeCodeInput" v-model="code" class="theme-code-input" maxlength="64" :placeholder="title('themeCodePlaceholder')"
              type="text" autocomplete="off" spellcheck="false" @keydown.enter.prevent="applyCode" @input="status=''" />
            <button id="copyThemeCodeButton" class="icon-button" :aria-label="title('themeCodeCopy')" @click="copy">⧉</button>
            <button id="applyThemeCodeButton" class="icon-button" :aria-label="title('themeCodeApply')" @click="paste">⎘</button>
          </div>
          <div class="settings-note">{{ title('themeCodeNote') }}</div>
          <div v-show="status" id="themeCodeStatus" role="status"
            :class="{error:status && !['themeCodeApplied','themeCodeCopied'].includes(status)}">{{ status && title(status) }}</div>
        </template>
        </div>
      </div>
    </div>
  </div>
</template>
