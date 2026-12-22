<script setup lang="ts">
import { RefreshCw } from 'lucide-vue-next'
import { num, pick, toPaged } from '~/utils/format'
import type { Row } from '~/types/admin'

/**
 * 功能定价（组合型积分定价购物车）：基础行为 / 技能商品 / 增值项三区。
 * 一次生成 = 购物车逐行结算；技能默认免费（无定价行），改价即时生效，必填原因。
 */
const api = useAdminApi()
const toast = useToast()
const { confirm } = useConfirm()

const loading = ref(true)
const error = ref('')
const items = ref<Row[]>([])
const skills = ref<any[]>([])
const capConfigItems = ref<any[]>([])

const baseItems = computed(() => items.value.filter((f) => !String(f.key).startsWith('skill:') && !String(f.key).startsWith('addon:')))
const addonItems = computed(() => items.value.filter((f) => String(f.key).startsWith('addon:')))
const skillPriceOf = (id: string) => items.value.find((f) => f.key === `skill:${id}`)
const modeLabel = (f: Row | undefined) => {
  if (!f) return '免费（默认）'
  const m = f.formula?.mode ?? 'fixed'
  if (m === 'free') return '免费'
  if (m === 'percent') return `基础价 +${f.formula?.percent ?? f.normal_credits}%`
  if (m === 'per_unit') return `按量 ${f.normal_credits} 积分/${f.unit ?? '次'}`
  return `固定 ${f.normal_credits} 积分（会员 ${f.member_credits ?? f.normal_credits}）`
}

async function load() {
  loading.value = true
  error.value = ''
  try {
    const raw = toPaged(await api.get('/feature-prices', { silent: true })).items
    items.value = raw.map((r: any) => ({
      ...r,
      key: r.feature_key ?? r.key,
      normal_credits: r.base_price ?? r.normal_credits,
      member_credits: r.member_price ?? r.member_credits,
    }))
    try {
      const data = await api.get('/skill-center', { silent: true })
      skills.value = data?.skills ?? []
    } catch { skills.value = [] }
    try {
      const data = await api.get('/configs', { silent: true })
      capConfigItems.value = (data?.groups ?? [])
        .flatMap((g: any) => g.items ?? [])
        .filter((i: any) => i.key === 'credits.single_charge_cap')
    } catch { capConfigItems.value = [] }
  } catch (e: any) {
    error.value = e?.status === 403 ? '无权限查看功能定价' : (e?.message ?? '加载失败')
  } finally {
    loading.value = false
  }
}
onMounted(load)

const editOpen = ref(false)
const editTarget = ref<Row | null>(null)
const busy = ref(false)
const form = reactive({ member_credits: '', normal_credits: '', enabled: true, mode: 'fixed', percent: '' })
const isSkill = computed(() => String(editTarget.value?.key ?? '').startsWith('skill:'))
function openEdit(row: Row) {
  editTarget.value = row
  Object.assign(form, {
    member_credits: String(pick(row, ['member_credits'], '')),
    normal_credits: String(pick(row, ['normal_credits'], '')),
    enabled: pick(row, ['enabled'], true) !== false && pick(row, ['enabled'], true) !== 0,
    mode: row.formula?.mode ?? 'fixed',
    percent: String(row.formula?.percent ?? ''),
  })
  editOpen.value = true
}
function openSkillEdit(s: any) {
  const row = skillPriceOf(s.id)
  openEdit(row ?? {
    key: `skill:${s.id}`, label: `技能 · ${s.name}`, normal_credits: 0,
    member_credits: 0, enabled: true, formula: { mode: 'free' },
  } as Row)
}
async function submitEdit() {
  if (!editTarget.value) return
  const member = Number(form.member_credits)
  const normal = Number(form.normal_credits)
  const percent = Number(form.percent)
  if (form.mode === 'percent' && (!Number.isFinite(percent) || percent < 0 || percent > 500)) {
    toast.error('百分比加成须为 0~500')
    return
  }
  if (form.mode !== 'percent' && form.mode !== 'free'
      && (!Number.isInteger(member) || member < 0 || !Number.isInteger(normal) || normal < 0)) {
    toast.error('积分单价须为非负整数（0 表示免费）')
    return
  }
  const reason = await confirm({
    title: `修改定价「${pick(editTarget.value, ['label', 'name', 'key'])}」？`,
    desc: '保存后新任务按新价计费，存量账目快照不受影响。',
    confirmText: '确认改价',
    requireReason: true,
    reasonLabel: '改价原因',
  })
  if (!reason) return
  busy.value = true
  try {
    await api.put(`/feature-prices/${encodeURIComponent(String(editTarget.value.key))}`, {
      label: editTarget.value.label,
      base_price: form.mode === 'free' ? 0 : form.mode === 'percent' ? Math.round(percent) : normal,
      member_price: form.mode === 'free' ? 0 : form.mode === 'percent' ? Math.round(percent) : member,
      enabled: form.enabled,
      formula: { ...(editTarget.value.formula ?? {}), mode: form.mode, ...(form.mode === 'percent' ? { percent } : {}) },
      reason,
    })
    toast.success('定价已更新')
    editOpen.value = false
    load()
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="grid gap-5">
    <PageHeader title="功能定价" desc="组合型积分定价：一次生成 = 购物车，基础行为 + 技能商品 + 增值项逐行结算；技能默认免费">
      <template #actions>
        <Button variant="outline" size="sm" :disabled="loading" @click="load"><RefreshCw />刷新</Button>
      </template>
    </PageHeader>

    <Card>
      <CardContent class="p-0 pb-2">
        <p class="px-4 pt-4 text-sm font-medium">基础行为</p>
        <DataState :loading="loading" :error="error" :empty="!loading && !error && !baseItems.length" empty-text="暂无功能定价项" @retry="load" />
        <Table v-if="!loading && !error && baseItems.length">
          <TableHeader>
            <TableRow>
              <TableHead>功能</TableHead><TableHead>Key</TableHead><TableHead>会员价（积分）</TableHead>
              <TableHead>非会员价（积分）</TableHead><TableHead>单位</TableHead><TableHead>状态</TableHead>
              <TableHead class="text-right">操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow v-for="f in baseItems" :key="String(f.key)">
              <TableCell><p class="font-medium">{{ pick(f, ['label', 'name'], String(f.key)) }}</p></TableCell>
              <TableCell class="font-mono text-[12px]">{{ f.key }}</TableCell>
              <TableCell>{{ num(f.member_credits) }}</TableCell>
              <TableCell>{{ num(f.normal_credits) }}</TableCell>
              <TableCell class="text-muted-foreground">{{ f.unit ?? '次' }}</TableCell>
              <TableCell>
                <Badge :variant="f.enabled === false || f.enabled === 0 ? 'secondary' : 'success'">
                  {{ f.enabled === false || f.enabled === 0 ? '已停用' : '启用中' }}
                </Badge>
              </TableCell>
              <TableCell class="text-right"><Button variant="ghost" size="sm" @click="openEdit(f)">改价</Button></TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </CardContent>
    </Card>

    <Card v-if="capConfigItems.length">
      <CardContent class="grid gap-3 pt-4">
        <p class="text-sm font-medium">单次封顶 <span class="text-[12px] font-normal text-muted-foreground">购物车总价超过封顶时 cap 行抵扣到封顶价，后端权威重算；0 = 不封顶（默认 50）</span></p>
        <ConfigEditor :items="capConfigItems" @saved="load" />
      </CardContent>
    </Card>

    <Card>
      <CardContent class="p-0 pb-2">
        <p class="px-4 pt-4 text-sm font-medium">技能商品 <span class="text-[12px] font-normal text-muted-foreground">勾选技能入购物车逐行结算；默认免费，设价后即时生效</span></p>
        <DataState :loading="loading" :error="''" :empty="!loading && !skills.length" empty-text="暂无技能（或无技能中心权限）" />
        <Table v-if="!loading && skills.length">
          <TableHeader>
            <TableRow>
              <TableHead>技能</TableHead><TableHead>状态</TableHead><TableHead>定价模式</TableHead>
              <TableHead class="text-right">操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow v-for="s in skills" :key="s.id">
              <TableCell>
                <p class="font-medium">{{ s.name }}</p>
                <p v-if="s.description" class="max-w-72 truncate text-[12px] text-muted-foreground">{{ s.description }}</p>
              </TableCell>
              <TableCell>
                <Badge :variant="s.enabled ? 'success' : 'secondary'">{{ s.enabled ? '启用中' : '已停用' }}</Badge>
              </TableCell>
              <TableCell>{{ modeLabel(skillPriceOf(s.id)) }}</TableCell>
              <TableCell class="text-right"><Button variant="ghost" size="sm" @click="openSkillEdit(s)">定价</Button></TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </CardContent>
    </Card>

    <Card>
      <CardContent class="p-0 pb-2">
        <p class="px-4 pt-4 text-sm font-medium">增值项 <span class="text-[12px] font-normal text-muted-foreground">1080P / 字幕 / 真口型（预留），默认 0 免费</span></p>
        <Table v-if="!loading && addonItems.length">
          <TableHeader>
            <TableRow>
              <TableHead>增值项</TableHead><TableHead>Key</TableHead><TableHead>会员价</TableHead>
              <TableHead>非会员价</TableHead><TableHead>单位</TableHead>
              <TableHead class="text-right">操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow v-for="f in addonItems" :key="String(f.key)">
              <TableCell><p class="font-medium">{{ f.label }}</p></TableCell>
              <TableCell class="font-mono text-[12px]">{{ f.key }}</TableCell>
              <TableCell>{{ num(f.member_credits) }}</TableCell>
              <TableCell>{{ num(f.normal_credits) }}</TableCell>
              <TableCell class="text-muted-foreground">{{ f.unit ?? '次' }}</TableCell>
              <TableCell class="text-right"><Button variant="ghost" size="sm" @click="openEdit(f)">改价</Button></TableCell>
            </TableRow>
          </TableBody>
        </Table>
        <p v-else-if="!loading" class="px-4 py-3 text-[12px] text-muted-foreground">增值项种子将在后端重启后出现。</p>
      </CardContent>
    </Card>

    <Dialog v-model:open="editOpen" :title="`改价 · ${pick(editTarget ?? {}, ['label', 'name', 'key'])}`" desc="0 表示免费；保存时需填写改价原因" class="max-w-md">
      <div class="grid gap-4">
        <div v-if="isSkill" class="grid gap-2">
          <Label>定价模式</Label>
          <Select v-model="form.mode" :options="[
            { label: '免费', value: 'free' },
            { label: '固定积分', value: 'fixed' },
            { label: '百分比加成（对基础行）', value: 'percent' },
            { label: '按量积分', value: 'per_unit' },
          ]" />
        </div>
        <div v-if="form.mode === 'percent'" class="grid gap-2">
          <Label required>加成百分比（%）</Label>
          <Input v-model="form.percent" type="number" />
        </div>
        <div v-else-if="form.mode !== 'free'" class="grid gap-4 sm:grid-cols-2">
          <div class="grid gap-2">
            <Label required>会员价（积分）</Label>
            <Input v-model="form.member_credits" type="number" />
          </div>
          <div class="grid gap-2">
            <Label required>非会员价（积分）</Label>
            <Input v-model="form.normal_credits" type="number" />
          </div>
        </div>
        <div class="flex items-center gap-2">
          <Switch v-model="form.enabled" />
          <span class="text-sm">启用该项计费</span>
        </div>
      </div>
      <template #footer>
        <Button variant="outline" @click="editOpen = false">取消</Button>
        <Button :disabled="busy" @click="submitEdit">{{ busy ? '保存中…' : '保存定价' }}</Button>
      </template>
    </Dialog>
  </div>
</template>
