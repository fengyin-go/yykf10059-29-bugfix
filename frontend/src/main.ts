import { createApp } from 'vue'

import App from './App.vue'
import router from './router'
import './styles/global.css'
import { registerSW } from './pwa/register'
import { startAutoSync } from './pwa/network-status'
import { backfillCheckinAttribution } from './domain/checkin'

const app = createApp(App)
app.use(router)
app.mount('#app')

// 注册 PWA Service Worker
void registerSW()

// 启动离线自动同步（每15秒检查一次）
startAutoSync(15000)

// 回填存量签到的路线归属：兼容只写点位名的历史记录，
// 共享点位（如东门）保持「暂待核定」，不替它猜测归属。
void backfillCheckinAttribution().catch((error) => {
  console.warn('签到归属回填失败，稍后可在路线详情页重试', error)
})