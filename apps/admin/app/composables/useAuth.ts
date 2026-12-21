import type { AdminInfo, AdminMenu, MeResponse } from '~/types/admin'
import { hasPermission } from '~/utils/nav'

/**
 * 管理员登录态（与前台邮箱账号完全分离，cookie admin_sid）。
 * 状态存 useState，中间件与布局共用；fetchMe 只在未加载或 force 时请求。
 */
export function useAuth() {
  const admin = useState<AdminInfo | null>('admin-info', () => null)
  const permissions = useState<string[]>('admin-permissions', () => [])
  const menus = useState<AdminMenu[]>('admin-menus', () => [])
  const loaded = useState<boolean>('admin-auth-loaded', () => false)
  const api = useAdminApi()

  const isLoggedIn = computed(() => !!admin.value)
  const mustChangePassword = computed(() => !!admin.value?.must_change_password)

  async function fetchMe(force = false): Promise<boolean> {
    if (loaded.value && !force) return !!admin.value
    try {
      const data = await api.get<MeResponse>('/auth/me', { silent: true, noRedirectOn401: true })
      admin.value = data.admin ?? null
      permissions.value = data.permissions ?? []
      menus.value = data.menus ?? []
    } catch {
      admin.value = null
      permissions.value = []
      menus.value = []
    } finally {
      loaded.value = true
    }
    return !!admin.value
  }

  async function login(username: string, password: string) {
    const data = await api.post<{ ok: boolean; admin: AdminInfo; permissions: string[] }>(
      '/auth/login',
      { username, password },
      { silent: true, noRedirectOn401: true },
    )
    admin.value = data.admin ?? null
    permissions.value = data.permissions ?? []
    loaded.value = true
    // 登录响应不含 menus，补拉一次 auth/me 拿菜单（失败不阻断登录跳转）
    await fetchMe(true).catch(() => false)
    return admin.value
  }

  async function logout() {
    try {
      await api.post('/auth/logout', {}, { silent: true, noRedirectOn401: true })
    } catch {
      // 后端会话已失效时也照常清本地态
    }
    admin.value = null
    permissions.value = []
    menus.value = []
    loaded.value = true
    await navigateTo('/login')
  }

  async function changePassword(oldPassword: string, newPassword: string) {
    await api.post('/auth/password', { old_password: oldPassword, new_password: newPassword })
    if (admin.value) admin.value = { ...admin.value, must_change_password: false }
    await fetchMe(true).catch(() => false)
  }

  function can(wanted: string | string[]): boolean {
    return hasPermission(permissions.value, wanted)
  }

  return { admin, permissions, menus, loaded, isLoggedIn, mustChangePassword, fetchMe, login, logout, changePassword, can }
}
