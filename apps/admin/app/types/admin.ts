/** 后端 /api/admin 契约类型（字段以契约与本地 api/admin 源码为准，未定字段用索引签名兜底） */

export interface AdminInfo {
  id: string
  username: string
  email?: string | null
  role_code: string
  status: string
  must_change_password: boolean
  last_login_at?: string | null
  created_at?: string | null
  [key: string]: unknown
}

export interface AdminMenu {
  id: string
  parent_id: string | null
  type: 'directory' | 'menu' | 'permission' | string
  name: string
  path: string | null
  permission: string | null
  visible: number | boolean
  sort_order: number
  [key: string]: unknown
}

export interface MeResponse {
  admin: AdminInfo
  permissions: string[]
  menus: AdminMenu[]
}

export interface Paged<T = Record<string, any>> {
  items: T[]
  total: number
  page: number
  page_size: number
}

export type Row = Record<string, any>

export interface ConfigItem {
  key: string
  component: string
  label: string
  desc?: string
  type: 'string' | 'number' | 'boolean' | 'json' | string
  secret?: boolean
  required?: boolean
  value: unknown
  defaultValue?: unknown
  configured?: boolean
  source?: 'db' | 'env' | 'default' | string
  /** env 回落变量名（来源为 env 时明示） */
  env_name?: string | null
  restart_required?: boolean
  min?: number | null
  max?: number | null
  warning?: string | null
  encrypted?: boolean
  version?: number
  updated_by?: string | null
  updated_at?: string | null
  [key: string]: unknown
}

export interface ConfigGroup {
  component: string
  label: string
  items: ConfigItem[]
}

/** 管理员初始化状态（GET /api/admin/setup/status，仅本机可查） */
export interface AdminSetupStatus {
  initialized: boolean
  needs_setup: boolean
  reason: 'no_admin' | 'seed_default_password' | 'initialized'
  local_only: true
}

/** 引导项（.env 只读明示，不可后台编辑） */
export interface BootstrapEnvItem {
  key: string
  label: string
  desc: string
  configured: boolean
  source: 'env'
  editable: false
}
