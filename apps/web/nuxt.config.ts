import tailwindcss from '@tailwindcss/vite';
import { BRAND_NAME, BRAND_TAGLINE } from './app/constants/brand';

/** 后端端口：与 apps/api 共用同一个 PORT 环境变量，默认 3101。 */
const API_PORT = Number(process.env.PORT ?? 3101);

export default defineNuxtConfig({
  ssr: false,
  devtools: { enabled: false },
  css: ['~/assets/css/main.css'],
  // 只扫 .vue：components/ 下还放着 shared.ts / types.ts 这类纯工具与类型模块，
  // 默认会把 .ts 也当组件注册（media/shared 与 library/shared 撞名成 Shared → NUXT_B3011）。
  // 这些 .ts 一律走显式 import，不需要也不应该出现在组件表里。
  components: [{ path: '~/components', pathPrefix: false, extensions: ['vue'] }],
  vite: {
    plugins: [tailwindcss()],
  },
  app: {
    head: {
      title: BRAND_NAME,
      htmlAttrs: { lang: 'zh-CN' },
      script: [
        {
          innerHTML: `(function(){try{var m=localStorage.getItem('metadream-color-mode')||'system';var d=m==='dark'||(m==='system'&&window.matchMedia('(prefers-color-scheme: dark)').matches);var r=document.documentElement;r.classList.toggle('dark',d);r.style.colorScheme=d?'dark':'light';r.dataset.colorMode=d?'dark':'light';var p=localStorage.getItem('metadream-palette');if(p)r.dataset.projectTheme=p;}catch(e){}})();`,
          tagPosition: 'head',
        },
      ],
      meta: [
        { charset: 'utf-8' },
        { name: 'viewport', content: 'width=device-width, initial-scale=1, viewport-fit=cover' },
        { name: 'description', content: `${BRAND_NAME} ${BRAND_TAGLINE}` },
      ],
    },
  },
  runtimeConfig: {
    public: { apiBase: '/api' },
  },
  nitro: {
    devProxy: {
      // 后端端口跟随 PORT，与 apps/api 的默认端口保持一致（换端口只需设 PORT）
      '/api': { target: `http://localhost:${API_PORT}/api`, changeOrigin: true },
      // Socket.IO 实时通道代理到 3101（ws 升级）
      '/socket.io': { target: `http://localhost:${API_PORT}/socket.io`, ws: true, changeOrigin: true },
    },
  },
  routeRules: {
    '/api/**': { proxy: `http://localhost:${API_PORT}/api/**` },
    // 生产构建无 devProxy：/socket.io 也要代理到 API，否则同源 socket 握手拿到 SPA HTML 无限重连
    '/socket.io/**': { proxy: `http://localhost:${API_PORT}/socket.io/**` },
  },
  compatibilityDate: '2025-01-01',
})
