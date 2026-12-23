/**
 * 全局登录门禁：未登录访问工作台页面时跳到 /login。
 * 登录页本身与静态资源放行；login 页提供「返回工作台（演示模式）」入口，
 * 需要沿用旧演示流程的用户可从那里进入，不被锁死。
 */
const PUBLIC_PATHS = ['/login', '/forgot-password', '/reset-password'];

export default defineNuxtRouteMiddleware(async (to) => {
  if (import.meta.server) return;
  if (PUBLIC_PATHS.includes(to.path)) return;

  const ok = await isAuthenticated();
  if (ok) return;

  return navigateTo({ path: '/login', query: { redirect: to.fullPath } });
});
