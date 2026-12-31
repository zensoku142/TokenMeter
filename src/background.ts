import { ref } from 'vue'
import { invoke } from '@tauri-apps/api/core'

// Token Monitor v0.111.0 backgroundImage.js 的体积、缩放和副本限制。
// WebView 文件选择器只给当前选中的 File，不交给后端用户路径或通用文件权限。
export async function resizeImage(file: File, maxSide = 2000) {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || !file.size || file.size > 12 * 1024 * 1024)
    throw new Error()
  const url = URL.createObjectURL(file)
  const canvas = document.createElement('canvas')
  try {
    const image = new Image()
    // 先读入文件并核对固有尺寸，再请求完整解码；不把原文件转成常驻的 data URL。
    image.decoding = 'async'
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve()
      image.onerror = reject
      image.src = url
    })
    const { naturalWidth: width, naturalHeight: height } = image
    if (!width || !height || width * height > 32000000) throw new Error()
    await image.decode()
    const scale = Math.min(1, maxSide / Math.max(width, height))
    canvas.width = Math.max(1, Math.round(width * scale))
    canvas.height = Math.max(1, Math.round(height * scale))
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error()
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
    const png = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'))
    if (!png || !png.size || png.size > 8 * 1024 * 1024) throw new Error()
    return png
  } finally {
    URL.revokeObjectURL(url)
    canvas.width = canvas.height = 0
  }
}

export const wallpaper = ref('')
export const imageError = ref(false)
let revision = 0
function replace(next: string) {
  if (wallpaper.value) URL.revokeObjectURL(wallpaper.value)
  wallpaper.value = next
  const root = document.documentElement
  root.toggleAttribute('data-wallpaper', !!next)
  if (next) root.style.setProperty('--wallpaper', 'url("' + next + '")')
  else root.style.removeProperty('--wallpaper')
}

export async function loadBackground(enabled = true, saved?: Uint8Array<ArrayBuffer>) {
  // 重选、清除或切到纯色时，较慢的旧解码不应把旧图片重新放回窗口。
  const ticket = ++revision
  imageError.value = false
  if (!enabled) return replace('')
  let url = ''
  try {
    const data = saved ?? await invoke<ArrayBuffer>('read_background')
    if (ticket !== revision) return
    if (!data?.byteLength) return replace('')
    url = URL.createObjectURL(new Blob([data], { type: 'image/png' }))
    const image = new Image()
    image.src = url
    await image.decode()
    if (ticket !== revision) return
    replace(url)
    url = ''
  } catch {
    if (ticket !== revision) return
    replace('')
    imageError.value = true
  } finally {
    if (url) URL.revokeObjectURL(url)
  }
}
window.addEventListener('pagehide', () => void loadBackground(false), { once: true })
