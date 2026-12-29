import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  plugins: [vue()],
  clearScreen: false,
  // 桌宠构建会持续生成大量图像和压缩包，不参与前端热更新或依赖扫描。
  server: {
    watch: {
      ignored: [
        // 桌宠脚本的 Python 依赖和检查缓存不参与 WebView 热更新。监听虚拟环境会拖慢首次打开。
        '**/.venv*/**',
        '**/.pytest_cache/**',
        '**/.ruff_cache/**',
        '**/src-tauri/**',
        '**/build/**',
        '**/dist*/**',
        '**/pet_host/bin/**',
        '**/pet_host/obj/**',
        '**/third_party/VPet/**',
        '**/third_party/tokscale/**',
      ],
    },
  },
  optimizeDeps: { entries: ['index.html'] },
  // 前端清理构建目录时不能碰同级的 Windows 程序及其 data 目录。
  build: { target: 'es2022', outDir: 'dist/frontend' },
})
