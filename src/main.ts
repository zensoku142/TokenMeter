import { createApp } from 'vue'
import App from './App.vue'
import RingDetails from './components/RingDetails.vue'
import Floating from './components/Floating.vue'
import { start, notify } from './state'
import './style.css'

const floating = location.hash === '#floating'
document.documentElement.classList.toggle('floating', floating)
start()
  .then(() =>
    createApp(floating ? Floating : location.hash === '#ring-details' ? RingDetails : App).mount('#app'),
  )
  .catch((error) => {
    notify(error)
    document.getElementById('app')!.textContent = 'TokenMeter 初始化失败，请重新打开应用。'
  })
