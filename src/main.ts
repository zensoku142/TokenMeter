import { createApp } from 'vue'
import App from './App.vue'
import RingDetails from './components/RingDetails.vue'
import TaskDock from './components/TaskDock.vue'
import Floating from './components/Floating.vue'
import { start, notify } from './state'
import './style.css'

const floating = location.hash === '#floating'
const details =
  location.hash === '#task-dock' ? TaskDock : location.hash === '#ring-details' ? RingDetails : App
document.documentElement.classList.toggle('floating', floating)
start()
  .then(() => createApp(floating ? Floating : details).mount('#app'))
  .catch((error) => {
    notify(error)
    document.getElementById('app')!.textContent = 'TokenMeter 初始化失败，请重新打开应用。'
  })
