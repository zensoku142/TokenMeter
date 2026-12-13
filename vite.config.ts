import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  plugins: [vue()],
  clearScreen: false,
  // 桌宠构建会持续生成大量图像和压缩包，不参与前端热更新或依赖扫描。
  server: {
    watch: {
      ignored: [
        '**/src-tauri/**',
        '**/build/**',
        '**/dist*/**',
        '**/pet_host/bin/**',
        '**/pet_host/obj/**',
        '**/third_party/**',
      ],
    },
  },
  optimizeDeps: { entries: ['index.html'] },
  // 前端清理构建目录时不能碰同级的 Windows 程序及其 data 目录。
  build: { target: 'es2022', outDir: 'dist/frontend' },
})
