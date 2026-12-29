import { createApp } from 'vue'
import Panel from './Panel.vue'
import { mountScrollbars } from '../presentation/scrollbars'
import { mountBackdrop } from '../presentation/backdrop'
import './panel.css'
import './preferences.css'
import './window.css'
import './quotaPanel.css'
import '../frosted.css'

const root = document.getElementById('app')!
root.classList.add('widget-root')
const app = createApp(Panel)
app.mount(root)
mountBackdrop(document.querySelector('.shell')!)
mountScrollbars('widget')
window.addEventListener('pagehide', () => app.unmount(), { once: true })
