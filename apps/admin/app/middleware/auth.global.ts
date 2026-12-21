/**
 * 全局鉴权中间件：
 * - 未登录访问任何页（除 /login）→ 跳 /login?redirect=原地址
 * - must_change_password（种子管理员首次登录）→ 强制跳 /change-password
 * - 已登录访问 /login → 跳首页（或改密页）
 */
export default defineNuxtRouteMiddleware(async (to) => {
  const auth = useAuth()
  await auth.fetchMe()

  if (to.path === '/login') {
    if (auth.isLoggedIn.value) {
      return navigateTo(auth.mustChangePassword.value ? '/change-password' : '/')
    }
    return
  }

  if (!auth.isLoggedIn.value) {
    return navigateTo({ path: '/login', query: to.fullPath !== '/' ? { redirect: to.fullPath } : undefined })
  }

  if (auth.mustChangePassword.value && to.path !== '/change-password') {
    return navigateTo('/change-password')
  }
})
