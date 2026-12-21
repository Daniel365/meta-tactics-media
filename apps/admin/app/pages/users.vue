<script setup lang="ts">
import { RefreshCw, Search } from 'lucide-vue-next'
import { fmtDate, num, pick, queryString, shortId, toPaged } from '~/utils/format'
import type { Row } from '~/types/admin'

const api = useAdminApi()
const toast = useToast()
const { confirm } = useConfirm()
const auth = useAuth()
const canAdjust = computed(() => auth.can(['users:adjust', 'users:write']))

const route = useRoute()
const q = ref(typeof route.query.q === 'string' ? route.query.q : '')
const status = ref('')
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
    const data = await api.get(`/users${queryString({ q: q.value, status: status.value, page: page.value, page_size: pageSize.value })}`, { silent: true })
    const paged = toPaged(data, page.value, pageSize.value)
    items.value = paged.items
    total.value = paged.total
  } catch (e: any) {
    error.value = e?.status === 403 ? '无权限查看用户列表' : (e?.message ?? '加载失败')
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

/* 详情 */
const detailOpen = ref(false)
const detail = ref<Row | null>(null)
const detailLoading = ref(false)
async function openDetail(row: Row) {
  detailOpen.value = true
  detail.value = row
  detailLoading.value = true
  try {
    detail.value = (await api.get(`/users/${encodeURIComponent(row.id)}`)) ?? row
  } catch {
    // 详情失败时保留列表行数据展示
  } finally {
    detailLoading.value = false
  }
}

/* 启用 / 禁用 */
async function toggleStatus(row: Row) {
  const next = row.status === 'active' ? 'disabled' : 'active'
  const ok = await confirm({
    title: next === 'disabled' ? '禁用该用户？' : '恢复该用户？',
    desc: `${pick(row, ['email', 'username', 'id'])} 将被${next === 'disabled' ? '禁用，无法登录前台' : '恢复正常状态'}。`,
    confirmText: next === 'disabled' ? '确认禁用' : '确认恢复',
    danger: next === 'disabled',
  })
  if (!ok) return
  await api.post(`/users/${encodeURIComponent(row.id)}/status`, { status: next })
  toast.success(next === 'disabled' ? '已禁用' : '已恢复')
  load()
}

/* 积分调账（必填原因） */
const creditsOpen = ref(false)
const creditsTarget = ref<Row | null>(null)
const creditsDelta = ref('')
const creditsReason = ref('')
const creditsBusy = ref(false)
function openCredits(row: Row) {
  creditsTarget.value = row
  creditsDelta.value = ''
  creditsReason.value = ''
  creditsOpen.value = true
}
async function submitCredits() {
  const delta = Number(creditsDelta.value)
  if (!creditsTarget.value || !Number.isInteger(delta) || delta === 0) { toast.error('请输入非零整数积分（正数增加、负数扣减）'); return }
  if (!creditsReason.value.trim()) { toast.error('调账原因必填'); return }
  creditsBusy.value = true
  try {
    await api.post(`/users/${encodeURIComponent(creditsTarget.value.id)}/credits`, { delta, amount: delta, reason: creditsReason.value.trim() })
    toast.success('调账成功', `${delta > 0 ? '+' : ''}${delta} 积分`)
    creditsOpen.value = false
    load()
  } finally {
    creditsBusy.value = false
  }
}

/* 会员发放 / 延期（必填原因） */
const memberOpen = ref(false)
const memberTarget = ref<Row | null>(null)
const memberDays = ref('30')
const memberSku = ref('')
const memberReason = ref('')
const memberBusy = ref(false)
function openMember(row: Row) {
  memberTarget.value = row
  memberDays.value = '30'
  memberSku.value = ''
  memberReason.value = ''
  memberOpen.value = true
}
async function submitMember() {
  const days = Number(memberDays.value)
  if (!memberTarget.value || !Number.isInteger(days) || days === 0) { toast.error('请输入非零整数天数（负数表示缩短）'); return }
  if (!memberReason.value.trim()) { toast.error('操作原因必填'); return }
  memberBusy.value = true
  try {
    await api.post(`/users/${encodeURIComponent(memberTarget.value.id)}/membership`, {
      days, sku: memberSku.value.trim() || undefined, reason: memberReason.value.trim(),
    })
    toast.success('会员已调整', `${days > 0 ? '+' : ''}${days} 天`)
    memberOpen.value = false
    load()
  } finally {
    memberBusy.value = false
  }
}
</script>

<template>
  <div class="grid gap-5">
    <PageHeader title="用户管理" desc="前台注册用户（邮箱账号），与管理员账号相互独立">
      <template #actions>
        <Button variant="outline" size="sm" :disabled="loading" @click="load"><RefreshCw />刷新</Button>
      </template>
    </PageHeader>

    <Card>
      <CardContent class="grid gap-4 p-5">
        <form class="flex flex-wrap items-center gap-2" @submit.prevent="search">
          <div class="relative min-w-56 flex-1 sm:max-w-xs">
            <Search class="absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input v-model="q" class="pl-8" placeholder="搜索邮箱 / 用户名 / ID" />
          </div>
          <Select
            v-model="status"
            class="w-36"
            :options="[
              { value: '', label: '全部状态' },
              { value: 'active', label: '正常' },
              { value: 'disabled', label: '已禁用' },
            ]"
          />
          <Button type="submit" size="sm">查询</Button>
        </form>

        <DataState :loading="loading" :error="error" :empty="!loading && !error && !items.length" empty-text="没有符合条件的用户" @retry="load" />

        <template v-if="!loading && !error && items.length">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>用户</TableHead><TableHead>状态</TableHead><TableHead>积分余额</TableHead>
                <TableHead>会员到期</TableHead><TableHead>邀请人</TableHead><TableHead>注册时间</TableHead>
                <TableHead class="text-right">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              <TableRow v-for="u in items" :key="String(u.id)">
                <TableCell>
                  <p class="font-medium">{{ pick(u, ['email', 'username', 'name'], '—') }}</p>
                  <p class="font-mono text-[11px] text-muted-foreground">{{ shortId(u.id, 16) }}</p>
                </TableCell>
                <TableCell><StatusBadge :value="u.status ?? 'active'" /></TableCell>
                <TableCell>{{ num(pick(u, ['credits', 'credit_balance', 'balance'])) }}</TableCell>
                <TableCell>{{ fmtDate(pick(u, ['member_expires_at', 'membership_expires_at', 'vip_expires_at'])) }}</TableCell>
                <TableCell class="text-muted-foreground">{{ pick(u, ['inviter_email', 'inviter_id', 'referrer_id'], '—') }}</TableCell>
                <TableCell class="text-muted-foreground">{{ fmtDate(u.created_at) }}</TableCell>
                <TableCell>
                  <div class="flex justify-end gap-1">
                    <Button variant="ghost" size="sm" @click="openDetail(u)">详情</Button>
                    <Button v-if="canAdjust" variant="ghost" size="sm" @click="openCredits(u)">调账</Button>
                    <Button v-if="canAdjust" variant="ghost" size="sm" @click="openMember(u)">会员</Button>
                    <Button v-if="canAdjust" variant="ghost" size="sm" :class="u.status === 'active' ? 'text-destructive' : ''" @click="toggleStatus(u)">
                      {{ u.status === 'active' ? '禁用' : '恢复' }}
                    </Button>
                  </div>
                </TableCell>
              </TableRow>
            </TableBody>
          </Table>
          <Pagination v-model:page="page" v-model:page-size="pageSize" :total="total" />
        </template>
      </CardContent>
    </Card>

    <!-- 用户详情 -->
    <Dialog v-model:open="detailOpen" title="用户详情" class="max-w-xl">
      <p v-if="detailLoading" class="text-sm text-muted-foreground">加载中…</p>
      <dl v-else-if="detail" class="grid grid-cols-[110px_1fr] gap-x-3 gap-y-2 text-sm">
        <dt class="text-muted-foreground">ID</dt><dd class="break-all font-mono text-[12px]">{{ detail.id }}</dd>
        <dt class="text-muted-foreground">邮箱</dt><dd>{{ pick(detail, ['email'], '—') }}</dd>
        <dt class="text-muted-foreground">用户名</dt><dd>{{ pick(detail, ['username', 'name', 'nickname'], '—') }}</dd>
        <dt class="text-muted-foreground">状态</dt><dd><StatusBadge :value="detail.status ?? 'active'" /></dd>
        <dt class="text-muted-foreground">积分余额</dt><dd>{{ num(pick(detail, ['credits', 'credit_balance', 'balance'])) }}</dd>
        <dt class="text-muted-foreground">会员</dt>
        <dd>{{ pick(detail, ['member_label', 'membership_label', 'member_sku'], '普通用户') }} · 到期 {{ fmtDate(pick(detail, ['member_expires_at', 'membership_expires_at'])) }}</dd>
        <dt class="text-muted-foreground">邀请码</dt><dd class="font-mono text-[12px]">{{ pick(detail, ['invite_code', 'referral_code'], '—') }}</dd>
        <dt class="text-muted-foreground">邀请人</dt><dd>{{ pick(detail, ['inviter_email', 'inviter_id'], '—') }}</dd>
        <dt class="text-muted-foreground">累计消费</dt><dd>{{ num(pick(detail, ['total_spent_credits', 'spent_credits'])) }} 积分</dd>
        <dt class="text-muted-foreground">注册时间</dt><dd>{{ fmtDate(detail.created_at) }}</dd>
        <dt class="text-muted-foreground">最近登录</dt><dd>{{ fmtDate(pick(detail, ['last_login_at', 'last_active_at'])) }}</dd>
      </dl>
      <template #footer>
        <Button variant="outline" @click="detailOpen = false">关闭</Button>
        <Button v-if="canAdjust && detail" @click="detailOpen = false; openCredits(detail)">积分调账</Button>
      </template>
    </Dialog>

    <!-- 积分调账 -->
    <Dialog v-model:open="creditsOpen" title="积分调账" :desc="`用户 ${pick(creditsTarget ?? {}, ['email', 'id'])}，当前余额 ${num(pick(creditsTarget ?? {}, ['credits', 'credit_balance', 'balance']))} 积分`" class="max-w-md">
      <div class="grid gap-4">
        <div class="grid gap-2">
          <Label required>调整积分（正数增加，负数扣减）</Label>
          <Input v-model="creditsDelta" type="number" placeholder="如 300 或 -100" />
        </div>
        <div class="grid gap-2">
          <Label required>调账原因</Label>
          <Textarea v-model="creditsReason" placeholder="必填，将记入审计日志与积分账本" />
        </div>
      </div>
      <template #footer>
        <Button variant="outline" @click="creditsOpen = false">取消</Button>
        <Button :disabled="creditsBusy" @click="submitCredits">{{ creditsBusy ? '提交中…' : '确认调账' }}</Button>
      </template>
    </Dialog>

    <!-- 会员调整 -->
    <Dialog v-model:open="memberOpen" title="会员发放 / 延期" :desc="`用户 ${pick(memberTarget ?? {}, ['email', 'id'])}`" class="max-w-md">
      <div class="grid gap-4">
        <div class="grid gap-2">
          <Label required>调整天数（正数延期，负数缩短）</Label>
          <Input v-model="memberDays" type="number" placeholder="如 30" />
        </div>
        <div class="grid gap-2">
          <Label>会员商品 SKU（可选）</Label>
          <Input v-model="memberSku" placeholder="留空则按默认会员档位发放" />
        </div>
        <div class="grid gap-2">
          <Label required>操作原因</Label>
          <Textarea v-model="memberReason" placeholder="必填，将记入审计日志" />
        </div>
      </div>
      <template #footer>
        <Button variant="outline" @click="memberOpen = false">取消</Button>
        <Button :disabled="memberBusy" @click="submitMember">{{ memberBusy ? '提交中…' : '确认调整' }}</Button>
      </template>
    </Dialog>
  </div>
</template>
