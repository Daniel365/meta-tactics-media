import tailwindcss from '@tailwindcss/vite'

// 元弈梦媒后台管理（apps/admin）：独立 Nuxt 应用，端口 3102，
// /api 代理到后端 3101（与 apps/web 同模式：ssr:false + Tailwind v4 vite 插件）。
export default defineNuxtConfig({
  compatibilityDate: '2025-01-01',
  ssr: false,
  css: ['~/assets/css/main.css'],
  // ui/ 下组件以短名使用（<Button> 而非 <UiButton>），与 apps/web 习惯一致
  components: [{ path: '~/components', pathPrefix: false }],
  vite: {
    plugins: [tailwindcss()],
    // 新依赖显式预构建：dev 进程在装包前启动时，Vite 缓存缺失会报
    // Failed to resolve import "vue-sonner"（useToast.ts），改 config 触发 Nuxt 重启 dev
    optimizeDeps: {
      include: ['vue-sonner', 'reka-ui', '@visactor/vchart', 'meta-plugin-core'],
    },
  },
  runtimeConfig: {
    public: {
      // 前端请求统一走同源 /api/admin/*，由下方代理转发到后端，cookie metadream_admin_sid 同源下发
      apiBase: '/api',
    },
  },
  devServer: {
    port: 3102,
    host: '127.0.0.1',
  },
  nitro: {
    devProxy: {
      '/api': {
        // target 必须带 /api 后缀：devProxy 会剥掉匹配前缀，少了它后端收到 /admin/* 而 404
        target: 'http://localhost:3101/api',
        changeOrigin: true,
      },
      // Socket.IO 实时通道代理到 3101（ws 升级）
      '/socket.io': { target: 'http://localhost:3101/socket.io', ws: true, changeOrigin: true },
    },
    routeRules: {
      '/api/**': { proxy: 'http://localhost:3101/api/**' },
      '/socket.io/**': { proxy: 'http://localhost:3101/socket.io/**' },
    },
  },
  app: {
    head: {
      title: '元弈梦媒 · 后台管理',
      meta: [{ name: 'viewport', content: 'width=device-width, initial-scale=1' }],
    },
  },
})
