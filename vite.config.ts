import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { compactMessages } from './scripts/compact-messages'
import { prepareRenderer } from './scripts/monitor-renderer'

export default defineConfig({
  plugins: [vue(), {
    name: 'token-monitor-renderer',
    async config() {
      return { resolve: { alias: { '@monitor': await prepareRenderer() } } }
    },
    transform(code, id) {
      if (!id.includes('/token-monitor/src/')) return
      // 兼容包只转换 JS 的选择器。CSS 同时匹配原生状态和旧 WebView 使用的类名。
      if (id.endsWith('.css') && code.includes(':popover-open'))
        return code.replaceAll(':popover-open', ':is(:popover-open, .\\:popover-open)')
      if (id.endsWith('/electron/renderer/i18n.js'))
        code = compactMessages(code, this.parse)
      // 原版 UMD 同时支持 Node 和浏览器。只给它绑定 WebView 环境，防止 esbuild
      // 把整段仪表盘打成 CommonJS 并尝试在浏览器中 require 本机模块。
      if (id.endsWith('.js'))
        return 'const module = undefined, require = undefined;\n' + code
    },
  }],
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
