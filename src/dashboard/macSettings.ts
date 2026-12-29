import { createApp } from 'vue'
import DeviceSync from '../components/DeviceSync.vue'

export function openSettings() {
  if (document.getElementById('macSettings')) return
  const dialog = document.createElement('dialog')
  dialog.id = 'macSettings'
  dialog.setAttribute('aria-labelledby', 'mac-settings-title')
  document.body.append(dialog)
  const app = createApp(DeviceSync, { mac: true, onClose: () => dialog.close() })
  dialog.addEventListener('close', () => {
    app.unmount()
    dialog.remove()
  }, { once: true })
  app.mount(dialog)
  dialog.showModal()
}
