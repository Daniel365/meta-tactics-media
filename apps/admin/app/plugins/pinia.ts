import { createPinia } from 'pinia';

/** Pinia 手动挂载（ssr:false，不引入 @pinia/nuxt 避免版本耦合） */
export default defineNuxtPlugin((nuxtApp) => {
  const pinia = createPinia();
  nuxtApp.vueApp.use(pinia);
  return { provide: { pinia } };
});
