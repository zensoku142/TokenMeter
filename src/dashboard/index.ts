import { createApp } from 'vue'
import Workspace from './Workspace.vue'
import { mountBackdrop } from '../presentation/backdrop'
import { mountScrollbars } from '../presentation/scrollbars'
import './workspace.css'
import './flow.css'
import './calendar.css'
import './trends.css'
import './window.css'
import '../frosted.css'

const app = createApp(Workspace)
app.mount('#app')
mountBackdrop(document.getElementById('dashShell')!)
mountScrollbars('dashboard')
window.addEventListener('pagehide', () => app.unmount(), {once:true})
