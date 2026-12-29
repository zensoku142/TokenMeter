<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, shallowRef } from 'vue'
import { normalizeHex } from '../presentation/palette'
import { popupPosition } from '../presentation/popup'

const props = defineProps<{ translate: (key: string) => string }>()
type Target = {
  button: HTMLButtonElement
  name: string
  preview(value: string): void
  save(value: string): Promise<void>
}
const current = shallowRef<Target>()
const popup = ref<HTMLElement>()
const plane = ref<HTMLElement>()
const hue = ref(0)
const saturation = ref(0)
const brightness = ref(0)
const text = ref('')
const error = ref(false)
const color = ref('#000000')
const rgb = computed(() => [1, 3, 5].map(i => parseInt(color.value.slice(i, i + 2), 16)))
let submitted = ''
let pointer: number | undefined

function load(value: string, keepText = false) {
  color.value = value
  if (!keepText) text.value = value.toUpperCase()
  const [r, g, b] = rgb.value
  const max = Math.max(r, g, b)
  const range = max - Math.min(r, g, b)
  brightness.value = max / 255
  saturation.value = max ? range / max : 0
  const offset = max === r ? g - b : max === g ? b - r + 2 * range : r - g + 4 * range
  hue.value = range ? (360 + 60 * offset / range) % 360 : 0
  error.value = false
}

function preview() {
  // HSV 色环的三个通道彼此偏移两个扇区，移动色盘时不从取整后的 RGB 反推色相。
  const channel = (phase: number) => {
    const x = (phase + hue.value / 60) % 6
    const level = 1 - saturation.value * Math.max(0, Math.min(1, x, 4 - x))
    return Math.round(255 * brightness.value * level).toString(16).padStart(2, '0')
  }
  color.value = '#' + [5, 3, 1].map(channel).join('')
  text.value = color.value.toUpperCase()
  error.value = false
  reflect()
}

function reflect() {
  if (!current.value) return
  current.value.button.style.setProperty('--swatch-color', color.value)
  current.value.preview(color.value)
}

// 主题、平台与细环共用保存顺序。旧请求失败不能覆盖后来输入的颜色。
let queue = Promise.resolve()
function enqueue<T>(write: () => Promise<T>) {
  const job = queue.then(write)
  queue = job.then(() => {}, () => {})
  return job
}
const pending = new WeakMap<HTMLButtonElement, { hex: string }>()
const selected = (button: HTMLButtonElement) => pending.get(button)?.hex ?? button.dataset.color ?? '#000000'
function paint(button: HTMLButtonElement) {
  button.style.setProperty('--swatch-color', selected(button))
}
function setSwatch(button: HTMLButtonElement, hex: string) {
  const value = hex.length === 4 ? hex.replace(/[a-f0-9]/gi, '$&$&') : hex
  button.dataset.color = normalizeHex(value) ?? '#000000'
  if (current.value?.button !== button) paint(button)
}
function commit() {
  const target = current.value
  if (!target || submitted === color.value) return
  const { button } = target
  const job = { hex: color.value }
  submitted = job.hex
  pending.set(button, job)
  void enqueue(async () => {
    try {
      await target.save(job.hex)
    } catch {
      if (pending.get(button) === job && current.value?.button === button && color.value === job.hex) {
        submitted = button.dataset.color || '#000000'
        load(submitted)
        button.style.setProperty('--swatch-color', submitted)
      }
    } finally {
      if (pending.get(button) === job) pending.delete(button)
      if (current.value?.button !== button) paint(button)
    }
  })
}

function position(event?: Event) {
  const el = popup.value
  const button = current.value?.button
  if (!el || !button || el === event?.target) return
  const bounds = button.getBoundingClientRect()
  const panel = button.closest('.settings-panel')?.getBoundingClientRect()
  if (!bounds.width || !bounds.height || button.closest('[hidden], [inert], .hidden') ||
      panel && (panel.bottom <= bounds.top || panel.top >= bounds.bottom)) return close()
  const width = Math.min(292, window.innerWidth - 16)
  el.style.width = width + 'px'
  el.style.maxHeight = ''
  const box = popupPosition(bounds, { width: innerWidth, height: innerHeight },
    { width, height: el.offsetHeight, align: 'end', heightLimit: innerHeight })
  el.style.left = box.left + 'px'
  el.style.top = box.top + 'px'
  el.style.maxHeight = box.maxHeight + 'px'
}

// 键盘可在颜色列表尚未完全展开时进入色盘。只在弹层打开期间跟随列表高度变化。
const anchorSize = new ResizeObserver(() => position())
function release() {
  if (!current.value) return
  anchorSize.disconnect()
  commit()
  const button = current.value.button
  button.setAttribute('aria-expanded', 'false')
  paint(button)
  current.value = undefined
  pointer = undefined
}
function close(button?: HTMLButtonElement) {
  if (!current.value || button && current.value.button !== button) return
  popup.value?.hidePopover()
  release()
}
async function open(target: Target, keyboard = false) {
  const toggle = current.value?.button === target.button
  close()
  if (toggle) return
  current.value = target
  submitted = selected(target.button)
  load(submitted)
  target.button.setAttribute('aria-expanded', 'true')
  target.button.style.setProperty('--swatch-color', submitted)
  await nextTick()
  if (current.value !== target) return
  popup.value!.showPopover({ source: target.button })
  position()
  const container = target.button.closest('.cursor-settings-details')
  if (container && current.value) anchorSize.observe(container)
  if (current.value) (keyboard ? plane.value! : target.button).focus({ preventScroll: true })
}
function outside(e: PointerEvent) {
  const target = e.target as Node
  if (current.value && !popup.value?.contains(target) && !current.value.button.contains(target)) close()
}
function escape(e: KeyboardEvent) {
  if (!current.value || e.key !== 'Escape' || e.isComposing) return
  e.preventDefault()
  e.stopPropagation()
  const button = current.value.button
  close()
  button.focus({ preventScroll: true })
}
const listeners = new AbortController()
const options = { capture: true, signal: listeners.signal }
document.addEventListener('pointerdown', outside, options)
document.addEventListener('keydown', escape, options)
window.addEventListener('scroll', position, options)
window.addEventListener('resize', position, { signal: listeners.signal })
onBeforeUnmount(() => {
  close()
  listeners.abort()
})

const clamp = (n: number) => Math.min(1, Math.max(n, 0))
function pick(e: PointerEvent) {
  if (e.type === 'pointerdown' && !e.button && pointer === undefined) {
    pointer = e.pointerId
    plane.value!.setPointerCapture(pointer)
  }
  if (pointer !== e.pointerId) return
  if (e.type === 'lostpointercapture') {
    pointer = undefined
    return commit()
  }
  const rect = plane.value!.getBoundingClientRect()
  saturation.value = clamp((e.clientX - rect.left) / rect.width)
  brightness.value = clamp((rect.bottom - e.clientY) / rect.height)
  preview()
}
function step(e: KeyboardEvent) {
  if (!e.key.startsWith('Arrow')) return
  e.preventDefault()
  if (e.type === 'keyup') return commit()
  const n = e.shiftKey ? 0.1 : 0.025
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight')
    saturation.value = clamp(saturation.value + (e.key === 'ArrowRight' ? n : -n))
  else brightness.value = clamp(brightness.value + (e.key === 'ArrowUp' ? n : -n))
  preview()
}
function edit(e: Event) {
  text.value = (e.target as HTMLInputElement).value
  const hex = normalizeHex('#' + text.value.trim().replace(/^#/, ''))
  error.value = !hex
  if (hex) {
    load(hex, true)
    reflect()
    commit()
  }
  void nextTick(position)
}
defineExpose({ open, close, enqueue, setSwatch })
</script>

<template>
  <Teleport to="body">
    <div id="appearanceColorPicker" ref="popup" class="appearance-color-picker" popover="manual"
      role="dialog" aria-labelledby="appearanceColorPickerTitle"
      :style="{ '--picker-hue': hue, '--picker-x': saturation * 100 + '%', '--picker-y': (1 - brightness) * 100 + '%', '--swatch-color': color }"
      @beforetoggle="($event as ToggleEvent).newState === 'closed' && release()">
      <div class="appearance-color-picker-heading">
        <strong id="appearanceColorPickerTitle">{{ current?.name }}</strong><span aria-hidden="true"></span>
      </div>
      <div ref="plane" class="appearance-color-plane" tabindex="0" role="group"
        :aria-label="current && props.translate('settings.appearance.colorPlane')"
        @pointerdown="pick" @pointermove="pick" @lostpointercapture="pick" @keydown="step" @keyup="step">
        <span aria-hidden="true"></span>
      </div>
      <input class="appearance-color-hue" type="range" min="0" max="359" step="1"
        :value="Math.floor(hue)" :aria-label="current && props.translate('settings.appearance.colorHue')"
        @input="hue = Number(($event.target as HTMLInputElement).value); preview()" @change="commit">
      <div class="appearance-color-values">
        <label>HEX<input type="text" maxlength="7" spellcheck="false" autocomplete="off"
          aria-describedby="appearanceColorError" :aria-invalid="error || undefined" :value="text" @input="edit"></label>
        <label>RGB<input type="text" readonly :value="rgb.join(', ')"></label>
      </div>
      <p id="appearanceColorError" role="status" :hidden="!error">{{ current && props.translate('settings.appearance.invalidHex') }}</p>
    </div>
  </Teleport>
</template>
