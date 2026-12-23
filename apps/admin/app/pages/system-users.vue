<script setup lang="ts">
import { Plus, RefreshCw, Search } from 'lucide-vue-next'
import { fmtDate, isTruthy, pick, queryString, shortId, toPaged } from '~/utils/format'
import type { OptionItem } from '~/utils/options'
import type { Row } from '~/types/admin'

const api = useAdminApi()
const toast = useToast()
const { confirm } = useConfirm()
const auth = useAuth()
/** 新建 / 编辑 / 重置密码 / 启停 / 删除由 system-users:write 控制 */
const canWrite = computed(() => auth.can(['system-users:write']))

/** 系统用户状态（页面内定义，不动全局 options）：deleted 为软删 */
const SYSTEM_USER_STATUS_OPTIONS: OptionItem[] = [
  { label: '正常', value: 'active', tone: 'success' },
  { label: '已禁用', value: 'disabled', tone: 'destructive' },
  { label: '已删除', value: 'deleted', tone: 'secondary' },
]
const STATUS_FILTER_OPTIONS: OptionItem[] = [
  { label: '全部状态', value: '' },
  ...SYSTEM_USER_STATUS_OPTIONS.map(({ label, value }) => ({ label, value })),
]
/** 表单里可设置的状态（删除走专用接口，不在此选） */
const FORM_STATUS_OPTIONS: OptionItem[] = SYSTEM_USER_STATUS_OPTIONS
  .filter((o) => o.value !== 'deleted')
  .map(({ label, value }) => ({ label, value }))

/** 角色 options 优先用接口返回的 roles，拿不到时兜底三档 */
const FALLBACK_ROLE_OPTIONS: OptionItem[] = [
  { label: '超级管理员', value: 'super_admin', tone: 'warning' },
  { label: '运营', value: 'operator', tone: 'outline' },
  { label: '财务', value: 'finance', tone: 'outline' },
]
const roleOptions = ref<OptionItem[]>(FALLBACK_ROLE_OPTIONS)
const roleFilterOptions = computed<OptionItem[]>(() => [
  { label: '全部角色', value: '' },
  ...roleOptions.value.map(({ label, value }) => ({ label, value })),
])

function normalizeRoles(roles: unknown) {
  if (!Array.isArray(roles) || !roles.length) return
  const fallbackLabel = new Map(FALLBACK_ROLE_OPTIONS.map((o) => [o.value, o]))
  const next: OptionItem[] = []
  for (const r of roles) {
    if (typeof r === 'string') {
      if (r) next.push(fallbackLabel.get(r) ?? { label: r, value: r, tone: 'outline' })
    } else if (r && typeof r === 'object') {
      const value = String(pick(r as Row, ['code', 'role_code', 'value'], ''))
      if (!value) continue
      next.push({
        value,
        label: String(pick(r as Row, ['name', 'label'], fallbackLabel.get(value)?.label ?? value)),
        tone: fallbackLabel.get(value)?.tone ?? 'outline',
      })
    }
  }
  if (next.length) roleOptions.value = next
}

const route = useRoute()
const q = ref(typeof route.query.q === 'string' ? route.query.q : '')
const status = ref('')
const roleCode = ref('')
const page = ref(1)
const pageSize = ref(20)
const loading = ref(true)
const error = ref('')
const items = ref<Row[]>([])
const total = ref(0)

async function load() {
  loading.value = true
  error.value = ''
  try {
    const data = await api.get(
      `/system-users${queryString({ q: q.value, status: status.value, role_code: roleCode.value, page: page.value, page_size: pageSize.value })}`,
      { silent: true },
    )
    const paged = toPaged(data, page.value, pageSize.value)
    items.value = paged.items
    total.value = paged.total
    normalizeRoles(data?.roles)
  } catch (e: any) {
    error.value = e?.status === 403 ? '无权限查看系统用户列表' : (e?.message ?? '加载失败')
  } finally {
    loading.value = false
  }
}
function search() { if (page.value === 1) load(); else page.value = 1 }
/* 改每页条数回第 1 页；与改页码合并监听，单次只触发一次 load */
watch([page, pageSize], ([p, ps], [, prevPs]) => {
  if (ps !== prevPs && p !== 1) { page.value = 1; return }
  load()
})
watch(() => route.query.q, (v) => { q.value = typeof v === 'string' ? v : ''; search() })
onMounted(load)

/** 当前登录的管理员本人：不允许禁用 / 删除自己（后端仍会兜底校验） */
function isSelf(row: Row): boolean {
  const me = auth.admin.value
  if (!me) return false
  return (me.id !== undefined && String(me.id) === String(row.id)) || (!!me.username && me.username === row.username)
}

/* 新建 / 编辑（保存前二次确认） */
const formOpen = ref(false)
const formBusy = ref(false)
const editingId = ref<string | number | null>(null)
const form = reactive({
  username: '', email: '', password: '', role_code: 'operator', status: 'active', must_change_password: true,
})

function openCreate() {
  editingId.value = null
  Object.assign(form, {
    username: '', email: '', password: '',
    role_code: roleOptions.value.find((o) => o.value === 'operator')?.value ?? roleOptions.value[0]?.value ?? 'operator',
    status: 'active', must_change_password: true,
  })
  formOpen.value = true
}
function openEdit(row: Row) {
  editingId.value = row.id
  Object.assign(form, {
    username: String(row.username ?? ''),
    email: String(row.email ?? ''),
    password: '',
    role_code: String(pick(row, ['role_code', 'role'], 'operator')),
    status: row.status === 'disabled' ? 'disabled' : 'active',
    must_change_password: isTruthy(row.must_change_password),
  })
  formOpen.value = true
}
async function submitForm() {
  const username = form.username.trim()
  const email = form.email.trim().toLowerCase()
  if (!username) { toast.error('请输入用户名'); return }
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { toast.error('邮箱格式不正确'); return }
  if (!editingId.value && form.password.length < 8) { toast.error('初始密码至少 8 位'); return }
  if (!form.role_code) { toast.error('请选择角色'); return }
  const roleLabel = roleOptions.value.find((o) => o.value === form.role_code)?.label ?? form.role_code
  const ok = await confirm({
    title: editingId.value ? `保存系统用户「${username}」的修改？` : `新建系统用户「${username}」？`,
    desc: `角色：${roleLabel}；状态：${form.status === 'disabled' ? '已禁用' : '正常'}；`
      + (form.must_change_password ? '首次登录必须修改密码。' : '首次登录不强制改密。'),
    confirmText: editingId.value ? '确认保存' : '确认新建',
  })
  if (!ok) return
  formBusy.value = true
  try {
    if (editingId.value) {
      await api.put(`/system-users/${encodeURIComponent(editingId.value)}`, {
        username, email: email || null, role_code: form.role_code, status: form.status,
        must_change_password: form.must_change_password,
      })
      toast.success('系统用户已更新')
    } else {
      await api.post('/system-users', {
        username, email: email || null, password: form.password, role_code: form.role_code,
        status: form.status, must_change_password: form.must_change_password,
      })
      toast.success('系统用户已新建')
    }
    formOpen.value = false
    load()
  } finally {
    formBusy.value = false
  }
}

/* 重置密码（二次确认） */
const resetOpen = ref(false)
const resetTarget = ref<Row | null>(null)
const resetPassword = ref('')
const resetConfirm = ref('')
const resetMustChange = ref(true)
const resetBusy = ref(false)
function openReset(row: Row) {
  resetTarget.value = row
  resetPassword.value = ''
  resetConfirm.value = ''
  resetMustChange.value = true
  resetOpen.value = true
}
async function submitReset() {
  if (!resetTarget.value) return
  if (resetPassword.value.length < 8) { toast.error('新密码至少 8 位'); return }
  if (resetPassword.value !== resetConfirm.value) { toast.error('两次输入的密码不一致'); return }
  const ok = await confirm({
    title: `重置「${resetTarget.value.username}」的密码？`,
    desc: '旧密码将立即失效；'
      + (resetMustChange.value ? '该账号下次登录必须先修改密码。' : '该账号下次登录不强制改密。'),
    confirmText: '确认重置',
    danger: true,
  })
  if (!ok) return
  resetBusy.value = true
  try {
    await api.post(`/system-users/${encodeURIComponent(resetTarget.value.id)}/reset-password`, {
      password: resetPassword.value, must_change_password: resetMustChange.value,
    })
    toast.success('密码已重置')
    resetOpen.value = false
    load()
  } finally {
    resetBusy.value = false
  }
}

/* 禁用 / 启用（二次确认） */
async function toggleStatus(row: Row) {
  const next = row.status === 'active' ? 'disabled' : 'active'
  const ok = await confirm({
    title: next === 'disabled' ? `禁用系统用户「${row.username}」？` : `启用系统用户「${row.username}」？`,
    desc: next === 'disabled' ? '禁用后该账号无法登录后台。' : '启用后该账号可正常登录后台。',
    confirmText: next === 'disabled' ? '确认禁用' : '确认启用',
    danger: next === 'disabled',
  })
  if (!ok) return
  await api.post(`/system-users/${encodeURIComponent(row.id)}/status`, { status: next })
  toast.success(next === 'disabled' ? '已禁用' : '已启用')
  load()
}

/* 删除（二次确认） */
async function removeUser(row: Row) {
  const ok = await confirm({
    title: `删除系统用户「${row.username}」？`,
    desc: '删除后该账号无法登录后台，历史操作审计日志保留。',
    confirmText: '确认删除',
    danger: true,
  })
  if (!ok) return
  await api.post(`/system-users/${encodeURIComponent(row.id)}/delete`, {})
  toast.success('系统用户已删除')
  load()
}
</script>

<template>
  <div class="grid gap-5">
    <PageHeader title="系统用户" desc="后台管理员账号（用户名或邮箱登录），与前台用户相互独立">
      <template #actions>
        <Button variant="outline" size="sm" :disabled="loading" @click="load"><RefreshCw />刷新</Button>
        <Button v-if="canWrite" size="sm" @click="openCreate"><Plus />新建系统用户</Button>
      </template>
    </PageHeader>

    <Card>
      <CardContent class="grid gap-4 p-5">
        <form class="flex flex-wrap items-center gap-2" @submit.prevent="search">
          <div class="relative min-w-56 flex-1 sm:max-w-xs">
            <Search class="absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input v-model="q" class="pl-8" placeholder="搜索用户名 / 邮箱 / ID" />
          </div>
          <Select v-model="status" class="w-36" :options="STATUS_FILTER_OPTIONS" />
          <Select v-model="roleCode" class="w-36" :options="roleFilterOptions" />
          <Button type="submit" size="sm">查询</Button>
        </form>

        <DataState :loading="loading" :error="error" :empty="!loading && !error && !items.length" empty-text="没有符合条件的系统用户" @retry="load" />

        <template v-if="!loading && !error && items.length">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>用户名</TableHead><TableHead>角色</TableHead><TableHead>状态</TableHead>
                <TableHead>首次改密</TableHead><TableHead>最近登录</TableHead><TableHead>创建时间</TableHead>
                <TableHead class="text-right">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              <TableRow v-for="u in items" :key="String(u.id)">
                <TableCell>
                  <p class="font-medium">
                    {{ u.username ?? '—' }}
                    <Badge v-if="isSelf(u)" variant="outline" class="ml-1">当前账号</Badge>
                  </p>
                  <p v-if="u.email" class="text-[12px] text-muted-foreground">{{ u.email }}</p>
                  <p v-else class="text-[12px] text-muted-foreground">未绑定邮箱</p>
                  <p class="font-mono text-[11px] text-muted-foreground">{{ shortId(u.id, 16) }}</p>
                </TableCell>
                <TableCell><OptionLabel :options="roleOptions" :value="pick(u, ['role_code', 'role'])" badge /></TableCell>
                <TableCell><OptionLabel :options="SYSTEM_USER_STATUS_OPTIONS" :value="u.status ?? 'active'" badge /></TableCell>
                <TableCell>
                  <Badge v-if="isTruthy(u.must_change_password)" variant="warning">待改密</Badge>
                  <span v-else class="text-muted-foreground">已完成</span>
                </TableCell>
                <TableCell class="text-muted-foreground">{{ fmtDate(pick(u, ['last_login_at', 'last_active_at'])) }}</TableCell>
                <TableCell class="text-muted-foreground">{{ fmtDate(u.created_at) }}</TableCell>
                <TableCell>
                  <div v-if="canWrite && u.status !== 'deleted'" class="flex justify-end gap-1">
                    <Button variant="ghost" size="sm" @click="openEdit(u)">编辑</Button>
                    <Button variant="ghost" size="sm" @click="openReset(u)">重置密码</Button>
                    <Button
                      v-if="!isSelf(u)"
                      variant="ghost" size="sm"
                      :class="u.status === 'active' ? 'text-destructive' : ''"
                      @click="toggleStatus(u)"
                    >
                      {{ u.status === 'active' ? '禁用' : '启用' }}
                    </Button>
                    <Button v-if="!isSelf(u)" variant="ghost" size="sm" class="text-destructive" @click="removeUser(u)">删除</Button>
                  </div>
                  <p v-else class="text-right text-muted-foreground">—</p>
                </TableCell>
              </TableRow>
            </TableBody>
          </Table>
          <Pagination v-model:page="page" v-model:page-size="pageSize" :total="total" />
        </template>
      </CardContent>
    </Card>

    <!-- 新建 / 编辑系统用户 -->
    <Dialog
      v-model:open="formOpen"
      :title="editingId ? '编辑系统用户' : '新建系统用户'"
      :desc="editingId ? '用户名不可修改；邮箱可改，改后可用新邮箱登录；改密走「重置密码」' : '创建后台管理员账号，绑定邮箱后可用用户名或邮箱登录'"
      class="max-w-md"
    >
      <div class="grid gap-4">
        <div class="grid gap-2">
          <Label required>用户名</Label>
          <Input v-model="form.username" autocomplete="off" placeholder="登录用户名" :disabled="!!editingId" />
        </div>
        <div class="grid gap-2">
          <Label>邮箱（可选）</Label>
          <Input v-model="form.email" type="email" autocomplete="off" placeholder="如 ops@example.com，绑定后可邮箱登录" />
        </div>
        <div v-if="!editingId" class="grid gap-2">
          <Label required>初始密码</Label>
          <Input v-model="form.password" type="password" autocomplete="new-password" placeholder="至少 8 位" />
        </div>
        <div class="grid gap-4 sm:grid-cols-2">
          <div class="grid gap-2">
            <Label required>角色</Label>
            <Select v-model="form.role_code" :options="roleOptions" />
          </div>
          <div class="grid gap-2">
            <Label>状态</Label>
            <Select v-model="form.status" :options="FORM_STATUS_OPTIONS" />
          </div>
        </div>
        <label class="flex items-center gap-2 text-sm">
          <Switch v-model="form.must_change_password" />
          首次登录必须修改密码
        </label>
      </div>
      <template #footer>
        <Button variant="outline" @click="formOpen = false">取消</Button>
        <Button :disabled="formBusy" @click="submitForm">
          {{ formBusy ? '保存中…' : (editingId ? '保存修改' : '确认新建') }}
        </Button>
      </template>
    </Dialog>

    <!-- 重置密码 -->
    <Dialog
      v-model:open="resetOpen"
      title="重置密码"
      :desc="`系统用户 ${resetTarget?.username ?? ''}，重置后旧密码立即失效`"
      class="max-w-md"
    >
      <div class="grid gap-4">
        <div class="grid gap-2">
          <Label required>新密码</Label>
          <Input v-model="resetPassword" type="password" autocomplete="new-password" placeholder="至少 8 位" />
        </div>
        <div class="grid gap-2">
          <Label required>确认新密码</Label>
          <Input v-model="resetConfirm" type="password" autocomplete="new-password" placeholder="再次输入新密码" />
        </div>
        <label class="flex items-center gap-2 text-sm">
          <Switch v-model="resetMustChange" />
          下次登录必须修改密码
        </label>
      </div>
      <template #footer>
        <Button variant="outline" @click="resetOpen = false">取消</Button>
        <Button variant="destructive" :disabled="resetBusy" @click="submitReset">{{ resetBusy ? '重置中…' : '确认重置' }}</Button>
      </template>
    </Dialog>
  </div>
</template>
