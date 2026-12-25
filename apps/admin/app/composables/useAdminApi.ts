export class AdminApiError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export interface ApiOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH'
  body?: unknown
  /** 静默失败：不弹 toast（auth/me 探测登录态等场景） */
  silent?: boolean
  /** 401 时不跳登录页（登录接口本身 / auth/me 探测） */
  noRedirectOn401?: boolean
}

/**
 * 统一 fetch 封装：全部走 {apiBase}/admin/*，credentials include 带 cookie metadream_admin_sid。
 * 401 → 清登录态并跳 /login；403 → toast「无权限」；其余错误 toast 后端 message 并抛错。
 */
export function useAdminApi() {
  const config = useRuntimeConfig()
  const toast = useToast()
  const route = useRoute()

  async function request<T = any>(path: string, options: ApiOptions = {}): Promise<T> {
    const base = String(config.public.apiBase || '/api').replace(/\/$/, '')
    const url = `${base}/admin${path.startsWith('/') ? path : `/${path}`}`
    let res: Response
    try {
      res = await fetch(url, {
        method: options.method ?? 'GET',
        credentials: 'include',
        headers: options.body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      })
    } catch {
      const msg = '无法连接后端服务（3101），请确认 API 已启动'
      if (!options.silent) toast.error('网络错误', msg)
      throw new AdminApiError(0, msg)
    }

    const text = await res.text()
    let data: any = null
    if (text) {
      try { data = JSON.parse(text) } catch { data = text }
    }
    if (res.ok) return data as T

    const message = extractMessage(data) || defaultMessage(res.status)
    if (res.status === 401 && !options.noRedirectOn401) {
      // 登录态失效：清掉本地缓存的管理员信息，跳登录页（带回跳地址）
      useState('admin-info').value = null
      useState('admin-permissions').value = []
      useState('admin-menus').value = []
      useState('admin-auth-loaded').value = true
      if (route.path !== '/login') {
        if (!options.silent) toast.error('登录已过期', '请重新登录管理员账号')
        await navigateTo({ path: '/login', query: route.fullPath !== '/' ? { redirect: route.fullPath } : undefined })
      }
    } else if (!options.silent) {
      toast.error(res.status === 403 ? '无权限' : '操作失败', message)
    }
    throw new AdminApiError(res.status, message)
  }

  return {
    request,
    get: <T = any>(path: string, options?: ApiOptions) => request<T>(path, { ...options, method: 'GET' }),
    post: <T = any>(path: string, body?: unknown, options?: ApiOptions) => request<T>(path, { ...options, method: 'POST', body: body ?? {} }),
    put: <T = any>(path: string, body?: unknown, options?: ApiOptions) => request<T>(path, { ...options, method: 'PUT', body: body ?? {} }),
    del: <T = any>(path: string, options?: ApiOptions) => request<T>(path, { ...options, method: 'DELETE' }),
  }
}

function extractMessage(data: any): string {
  if (!data) return ''
  if (typeof data === 'string') return data
  const m = data.message ?? data.error ?? data.msg
  if (Array.isArray(m)) return m.join('；')
  return m ? String(m) : ''
}

function defaultMessage(status: number): string {
  if (status === 401) return '未登录或登录已过期'
  if (status === 403) return '当前管理员角色无此操作权限'
  if (status === 404) return '接口不存在（后端该模块可能尚未上线）'
  if (status >= 500) return `后端服务异常（${status}）`
  return `请求失败（${status}）`
}
