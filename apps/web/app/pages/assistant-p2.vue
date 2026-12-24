<template>
  <div class="page-stack">
    <PageHeader
      eyebrow="AI 助手 P2"
      title="批量量产与定时选题"
      description="整单后端报价封顶、失败单条隔离；定时选题只读已有素材生成建议，不自动发布；插件工具默认关闭。"
      size="lg"
    />

    <div v-if="error" class="rounded-[12px] border border-red-300 bg-red-50 px-4 py-3 text-[13px] text-red-700">
      {{ error }}
    </div>

    <Card class="flex flex-col gap-3 p-5 sm:p-6">
      <h2 class="font-serif text-[19px] font-bold">批量量产</h2>
      <p class="text-[12.5px] text-muted">
        一行一个选题。后端逐条按陪跑计划重算整单价（封顶 {{ ctx?.batch?.capCredits ?? 500 }} 积分、最多 {{ ctx?.batch?.maxItems ?? 20 }} 条），
        前端填的预算只核对；超封顶/超预算不创建任何任务。
      </p>
      <textarea
        v-model="titlesText" rows="5"
        class="w-full rounded-[12px] border border-border bg-paper px-4 py-3 text-[14px]"
        placeholder="选题一&#10;选题二&#10;选题三"
        aria-label="批量选题，一行一个"
      />
      <div class="flex flex-col gap-2 sm:flex-row sm:items-center">
        <Input v-model="budget" type="number" placeholder="整单预算上限（积分）" aria-label="整单预算上限" class="sm:max-w-56" />
        <Button variant="primary" :disabled="busy" @click="createBatch">后端报价并建批</Button>
        <Button v-if="batch" variant="ghost" :disabled="busy" @click="startBatch">批准预算并启动</Button>
      </div>
      <div v-if="batch" class="grid gap-2 text-[13px]">
        <p>
          批次 {{ batch.id.slice(0, 8) }} · 状态 {{ batch.status }} · 整单 {{ batch.totalCredits }} 积分
          · 进度 {{ batch.progress.done }}/{{ batch.progress.total }}（失败 {{ batch.progress.failed }}）
        </p>
        <ul class="grid gap-1.5">
          <li v-for="item in batch.items" :key="item.id" class="flex flex-wrap gap-2 rounded-[10px] border border-border px-3 py-2">
            <span class="min-w-0 flex-1 truncate">{{ item.title }}</span>
            <span class="text-muted">{{ item.credits }} 积分</span>
            <span>{{ item.status }}</span>
            <span v-if="item.error" class="text-red-600">{{ item.error }}</span>
          </li>
        </ul>
      </div>
    </Card>

    <Card class="flex flex-col gap-3 p-5 sm:p-6">
      <h2 class="font-serif text-[19px] font-bold">定时选题</h2>
      <p class="text-[12.5px] text-muted">到点只读已有素材生成建议，不采集扣费、不自动发布；发布仍走各任务确认。</p>
      <div class="flex flex-col gap-2 sm:flex-row">
        <Input v-model="keyword" placeholder="关键词" aria-label="定时选题关键词" class="flex-1" />
        <Input v-model="scheduleTime" placeholder="08:30" aria-label="每日时间 HH:MM" class="sm:max-w-32" />
        <Button variant="primary" :disabled="busy" @click="createSchedule">新建定时选题</Button>
      </div>
      <ul v-if="schedules.length" class="grid gap-2 text-[13px]">
        <li v-for="s in schedules" :key="s.id" class="rounded-[10px] border border-border px-3 py-2">
          <div class="flex flex-wrap items-center gap-2">
            <b class="min-w-0 flex-1 truncate">{{ s.keyword }}</b>
            <span class="text-muted">每日 {{ s.time }}</span>
            <span>{{ s.enabled ? '已开启' : '已关闭' }}</span>
            <Button variant="ghost" size="sm" @click="toggleSchedule(s)">{{ s.enabled ? '关闭' : '开启' }}</Button>
          </div>
          <p v-if="s.suggestions?.length" class="mt-1 text-muted">
            最近建议：{{ s.suggestions.map((x: any) => x.title).join('；') }}
          </p>
          <p v-else class="mt-1 text-muted">暂无建议（到点后只读已有素材生成，无匹配不编造）。</p>
        </li>
      </ul>
    </Card>

    <Card class="flex flex-col gap-3 p-5 sm:p-6">
      <h2 class="font-serif text-[19px] font-bold">插件工具</h2>
      <p class="text-[12.5px] text-muted">
        只收 manifest 声明（权限/风险/成本/审计），拒绝代码字段、不执行任意代码；默认关闭，启用即确认权限，非只读只生成提议。
      </p>
      <ul v-if="ctx?.plugin_tools?.length" class="grid gap-2 text-[13px]">
        <li v-for="t in ctx.plugin_tools" :key="t.id" class="flex flex-wrap items-center gap-2 rounded-[10px] border border-border px-3 py-2">
          <b>{{ t.name }}</b><span class="text-muted">{{ t.risk }} · {{ t.permissions?.join(', ') }}</span>
          <span>{{ t.enabled ? '已启用' : '已关闭' }}</span>
          <span class="ml-auto flex gap-2">
            <Button v-if="t.enabled" variant="ghost" size="sm" @click="invokeTool(t)">调用</Button>
            <Button variant="ghost" size="sm" @click="toggleTool(t)">{{ t.enabled ? '关闭' : '确认权限并启用' }}</Button>
          </span>
        </li>
      </ul>
      <p v-else class="text-[12.5px] text-muted">暂无插件工具，在下方粘贴 manifest 注册。</p>
      <textarea v-model="manifestText" rows="8" class="w-full rounded-[12px] border border-border bg-paper px-4 py-3 font-mono text-[12px]" aria-label="插件工具 manifest" />
      <div><Button variant="primary" :disabled="busy" @click="registerTool">注册插件工具（默认关闭）</Button></div>
      <p class="text-[12.5px] text-muted">
        语音理解：{{ ctx?.media?.voice?.note }} 图像理解：{{ ctx?.media?.image?.note }}
      </p>
    </Card>
  </div>
</template>

<script setup lang="ts">
const api = useApi()
const ctx = ref<any>(null)
const error = ref('')
const busy = ref(false)
const titlesText = ref('')
const budget = ref('')
const batch = ref<any>(null)
const keyword = ref('')
const scheduleTime = ref('08:30')
const schedules = ref<any[]>([])
const manifestText = ref('{\n  "id": "ctx-tool",\n  "name": "上下文观察",\n  "surface": "user",\n  "permissions": ["user.context:read"],\n  "risk": "read",\n  "costCredits": 0,\n  "audit": true,\n  "handler": "user.context"\n}')

async function load() {
  try {
    ctx.value = await api.get('/assistant/p2/context')
    const r = await api.get('/assistant/p2/topic-schedules')
    schedules.value = r.schedules ?? []
    error.value = ''
  } catch (e: any) {
    error.value = e?.status === 401 ? '登录已过期，请重新登录后再打开本页。' : (e?.message ?? '加载失败')
  }
}
onMounted(load)

async function createBatch() {
  busy.value = true
  try {
    const titles = titlesText.value.split('\n').map((s) => s.trim()).filter(Boolean)
    const r = await api.post('/assistant/p2/batches', {
      titles,
      budgetCredits: budget.value ? Number(budget.value) : undefined,
    })
    batch.value = r.batch
    error.value = r.quote?.allowed ? '' : `整单 ${r.quote.totalCredits} 积分未批准（${r.quote.reason}），确认预算后点「批准预算并启动」。`
  } catch (e: any) { error.value = e?.message ?? '建批失败' } finally { busy.value = false }
}

async function startBatch() {
  if (!batch.value) return
  busy.value = true
  try {
    batch.value = await api.post(`/assistant/p2/batches/${batch.value.id}/start`, {
      approved: true,
      budgetCredits: budget.value ? Number(budget.value) : batch.value.totalCredits,
    })
    error.value = ''
  } catch (e: any) { error.value = e?.message ?? '启动失败' } finally { busy.value = false }
}

async function createSchedule() {
  busy.value = true
  try {
    await api.post('/assistant/p2/topic-schedules', { keyword: keyword.value.trim(), time: scheduleTime.value.trim() })
    keyword.value = ''
    await load()
  } catch (e: any) { error.value = e?.message ?? '创建失败' } finally { busy.value = false }
}

async function toggleSchedule(s: any) {
  try {
    await fetch(`${useRuntimeConfig().public.apiBase}/assistant/p2/topic-schedules/${s.id}`, {
      method: 'PATCH', credentials: 'include',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: !s.enabled }),
    })
    await load()
  } catch (e: any) { error.value = e?.message ?? '操作失败' }
}

async function registerTool() {
  busy.value = true
  try {
    await api.post('/assistant/p2/plugin-tools', { manifest: JSON.parse(manifestText.value) })
    await load()
  } catch (e: any) { error.value = e?.message ?? '注册失败' } finally { busy.value = false }
}

async function toggleTool(t: any) {
  try {
    await fetch(`${useRuntimeConfig().public.apiBase}/assistant/p2/plugin-tools/${t.id}`, {
      method: 'PATCH', credentials: 'include',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: !t.enabled, confirmPermissions: !t.enabled ? true : undefined }),
    })
    await load()
  } catch (e: any) { error.value = e?.message ?? '操作失败' }
}

async function invokeTool(t: any) {
  try {
    const r = await api.post(`/assistant/p2/plugin-tools/${t.id}/invoke`, {})
    error.value = r.status === 'awaiting_confirmation' ? '已生成提议，等确认（未执行）。' : ''
    await load()
  } catch (e: any) { error.value = e?.message ?? '调用失败' }
}
</script>
