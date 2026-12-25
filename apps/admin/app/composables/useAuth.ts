import type { AdminInfo, AdminMenu, AdminSetupStatus, MeResponse } from '~/types/admin'
import { hasPermission } from '~/utils/nav'

/**
 * 管理员登录态（与前台邮箱账号完全分离，cookie metadream_admin_sid）。
 * 状态存 useState，中间件与布局共用；fetchMe 只在未加载或 force 时请求。
 */
export function useAuth() {
  const admin = useState<AdminInfo | null>('admin-info', () => null)
  const permissions = useState<string[]>('admin-permissions', () => [])
  const menus = useState<AdminMenu[]>('admin-menus', () => [])
  const loaded = useState<boolean>('admin-auth-loaded', () => false)
  const setupStatus = useState<AdminSetupStatus | null>('admin-setup-status', () => null)
  const setupCheckedAt = useState<number>('admin-setup-checked-at', () => 0)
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

  /**
   * 查初始化状态（仅本机可查，远程/后端未起时返回 null 且不阻断登录页）。
   * 10 秒内复用缓存，避免中间件与页面重复请求；初始化完成后 force 刷新。
   */
  async function fetchSetupStatus(force = false): Promise<AdminSetupStatus | null> {
    if (!force && setupStatus.value && Date.now() - setupCheckedAt.value < 10_000) {
      return setupStatus.value
    }
    try {
      setupStatus.value = await api.get<AdminSetupStatus>('/setup/status', { silent: true, noRedirectOn401: true })
    } catch {
      setupStatus.value = null
    }
    setupCheckedAt.value = Date.now()
    return setupStatus.value
  }

  /** 提交初始化（成功后 setup 锁定，不自动登录，跳登录页验证新密码） */
  async function initializeAdmin(username: string, email: string, password: string) {
    const data = await api.post<{ ok: boolean; initialized: boolean; username: string; email: string; next: string }>(
      '/setup',
      { username, email, password, confirm_password: password },
      { silent: true, noRedirectOn401: true },
    )
    setupStatus.value = { initialized: true, needs_setup: false, reason: 'initialized', local_only: true }
    setupCheckedAt.value = Date.now()
    return data
  }

  /** identifier 可填用户名或邮箱，后端二选一匹配 */
  async function login(identifier: string, password: string) {
    const data = await api.post<{ ok: boolean; admin: AdminInfo; permissions: string[] }>(
      '/auth/login',
      { identifier, username: identifier, password },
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

  return { admin, permissions, menus, loaded, isLoggedIn, mustChangePassword, fetchMe, setupStatus, fetchSetupStatus, initializeAdmin, login, logout, changePassword, can }
}
