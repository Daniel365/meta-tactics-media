/**
 * 全局鉴权中间件：
 * - 未初始化（无管理员 / 种子默认密码未认领，仅本机可查）访问 /login → 自动引导 /setup
 * - /setup 未登录也可访问（页面内按状态展示引导或「已锁定」）；已登录访问 /setup
 *   不拦截，由页面展示已锁定并跳转，避免与强制改密互相打架
 * - 未登录访问其他页 → 跳 /login?redirect=原地址（再由上面规则引导 setup）
 * - must_change_password（种子管理员首次登录）→ 强制跳 /change-password
 * - 已登录访问 /login → 跳首页（或改密页）
 */
export default defineNuxtRouteMiddleware(async (to) => {
  const auth = useAuth()
  await auth.fetchMe()

  if (to.path === '/setup') {
    return
  }

  // 忘记密码找回/重置：未登录可达（已登录也可达，重置会踢掉全部会话）
  if (to.path === '/forgot-password' || to.path === '/reset-password') {
    return
  }

  if (to.path === '/login') {
    if (auth.isLoggedIn.value) {
      return navigateTo(auth.mustChangePassword.value ? '/change-password' : '/')
    }
    const setup = await auth.fetchSetupStatus()
    if (setup?.needs_setup) {
      return navigateTo('/setup')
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
