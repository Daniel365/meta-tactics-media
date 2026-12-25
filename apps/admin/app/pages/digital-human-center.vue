<script setup lang="ts">
import { Play, RefreshCw, RefreshCcw, ScanFace, Square } from 'lucide-vue-next'
import { fenToYuan, fmtDate, num, pick, toPaged } from '~/utils/format'
import {
  optionLabel,
  ASSET_STATUS_OPTIONS,
  DIGITAL_HUMAN_DRIVE_MODE_OPTIONS,
  DIGITAL_HUMAN_GENDER_OPTIONS,
  DIGITAL_HUMAN_SOURCE_OPTIONS,
  DIGITAL_HUMAN_TIER_OPTIONS,
  GENDER_FILTER_OPTIONS,
} from '~/utils/options'
import type { Row } from '~/types/admin'

/**
 * 数字人中心：平台数字人（网关供给 kind=digital_human）独立菜单，
 * 与模型中心 / 音色中心同级。供给本体在 meta-tactics-gateway 维护，
 * 本页只读展示同步到本地的目录（预览图/状态/基础库/倍率/成本提示），
 * 可触发目录同步；用户自加数字人在「用户资产审核」走合规审核，
 * 调用量与成本在「网关监控」看。
 */
const api = useAdminApi()
const toast = useToast()
const { confirm } = useConfirm()

const loading = ref(true)
const error = ref('')
const humans = ref<Row[]>([])
const syncInfo = ref<Row>({})
const q = ref('')
const statusFilter = ref('')
/** 性别筛选：''=全部 / male / female，未标注只在全部出现；与搜索、状态叠加 */
const genderFilter = ref('')
const brokenImages = ref<Set<string>>(new Set())

async function load() {
  loading.value = true
  error.value = ''
  try {
    const data = await api.get('/gateway-assets?kind=digital_human', { silent: true })
    humans.value = toPaged(data).items
    syncInfo.value = data?.sync ?? {}
  } catch (e: any) {
    error.value = e?.status === 403 ? '无权限查看数字人中心（需要 gateway:read）' : (e?.message ?? '加载失败')
  } finally {
    loading.value = false
  }
}
onMounted(load)

const syncing = ref(false)
async function sync() {
  const ok = await confirm({
    title: '从 meta-tactics-gateway 同步资产目录？',
    desc: '将拉取网关最新模型 / 音色 / 数字人清单并更新本地目录，同步期间目录可能短暂不一致。',
    confirmText: '开始同步',
  })
  if (!ok) return
  syncing.value = true
  try {
    const res = await api.post('/gateway-assets/sync', {})
    toast.success(res?.message ?? '同步已完成', res?.synced !== undefined ? `共同步 ${res.synced} 项资产` : undefined)
    load()
  } finally {
    syncing.value = false
  }
}

const isAvailable = (h: Row) => ['available', 'active'].includes(String(h.status ?? ''))
const availableCount = computed(() => humans.value.filter(isAvailable).length)
const basicCount = computed(() => humans.value.filter((h) => h.basic).length)
const abnormalCount = computed(() => humans.value.filter((h) => !isAvailable(h)).length)
const lastSyncAt = computed(() => pick(syncInfo.value, ['last_sync_at', 'synced_at', 'updated_at']))

const shown = computed(() => {
  const kw = q.value.trim().toLowerCase()
  return humans.value.filter((h) => {
    if (statusFilter.value && String(h.status ?? '') !== statusFilter.value) return false
    if (genderFilter.value && genderOf(h) !== genderFilter.value) return false
    if (!kw) return true
    return [h.name, h.external_id, h.provider, optionLabel(DIGITAL_HUMAN_SOURCE_OPTIONS, h.provider, '')].join(' ').toLowerCase().includes(kw)
  })
})

/** 预览图：网关 preview_url 优先，meta/capabilities 里的 image_url 兜底；加载失败回落占位 */
function previewOf(h: Row): string {
  const meta = (h.meta ?? {}) as Row
  const caps = (h.capabilities ?? {}) as Row
  return String(pick(h, ['preview_url', 'image_url']) || pick(meta, ['preview_url', 'image_url']) || pick(caps, ['preview_url', 'image_url']) || '')
}
function onImageError(h: Row) {
  brokenImages.value = new Set(brokenImages.value).add(String(h.external_id ?? h.id))
}
/** 驱动方式原值，展示走 OptionLabel + DIGITAL_HUMAN_DRIVE_MODE_OPTIONS */
function driveModeOf(h: Row): string {
  const meta = (h.meta ?? {}) as Row
  const caps = (h.capabilities ?? {}) as Row
  return String(pick(meta, ['drive_mode']) || pick(caps, ['drive_mode']) || '')
}

/** 试看：有样片视频播视频；否则预览图动效（呼吸缩放/推近）+ 浏览器 TTS 样例，明确标注非真口型 */
const trialHuman = ref<Row | null>(null)
const trialOpen = ref(false)
const trialPlaying = ref(false)
const trialNote = ref('')
function sampleVideoOf(h: Row): string {
  const meta = (h.meta ?? {}) as Row
  const caps = (h.capabilities ?? {}) as Row
  return String(pick(h, ['sample_video_url', 'sample_url', 'video_url']) || pick(meta, ['sample_video_url', 'sample_url', 'video_url']) || pick(caps, ['sample_video_url', 'sample_url', 'video_url']) || '')
}
function displayName(h: Row): string {
  return String(pick(h, ['name', 'label', 'title'], '数字人')).replace(/[（(].*?[）)]/g, '')
}
/** 性别归一化：种子存 female|male（capabilities/meta 透传），容忍 f/m/女/男，其余=未标注 */
function genderOf(h: Row): string {
  const meta = (h.meta ?? {}) as Row
  const caps = (h.capabilities ?? {}) as Row
  const g = String(pick(h, ['gender']) || pick(meta, ['gender']) || pick(caps, ['gender']) || '').trim().toLowerCase()
  if (g === 'female' || g === 'f' || g === '女') return 'female'
  if (g === 'male' || g === 'm' || g === '男') return 'male'
  return ''
}
const trialText = computed(() => {
  const h = trialHuman.value
  if (!h) return ''
  return `你好，我是${displayName(h)}，欢迎使用元弈梦媒。`
})
function stopTrial() {
  trialPlaying.value = false
  if (import.meta.client && 'speechSynthesis' in window) window.speechSynthesis.cancel()
}
function openTrial(h: Row) {
  stopTrial()
  trialHuman.value = h
  trialNote.value = ''
  trialOpen.value = true
}
function playTrial() {
  const h = trialHuman.value
  if (!h) return
  if (sampleVideoOf(h)) return // 视频用原生 controls 播放
  if (!import.meta.client || !('speechSynthesis' in window)) {
    trialNote.value = '当前浏览器不支持 TTS 样例播放，仅展示形象动效。'
    trialPlaying.value = true
    setTimeout(() => { trialPlaying.value = false }, 6000)
    return
  }
  window.speechSynthesis.cancel()
  const u = new SpeechSynthesisUtterance(trialText.value)
  u.lang = 'zh-CN'
  u.rate = 0.95
  const female = genderOf(h) === 'female'
  u.pitch = female ? 1.05 : 0.85
  const voices = window.speechSynthesis.getVoices().filter((v) => v.lang.toLowerCase().startsWith('zh'))
  const prefer = female
    ? voices.find((v) => /tingting|meijia|xiaoxiao|female|女/i.test(v.name))
    : voices.find((v) => /yunyang|yunjian|male|男/i.test(v.name))
  if (prefer) u.voice = prefer
  u.onend = () => { trialPlaying.value = false }
  u.onerror = () => { trialPlaying.value = false; trialNote.value = 'TTS 样例播放失败，可重试或检查浏览器语音设置。' }
  trialPlaying.value = true
  trialNote.value = 'TTS 为浏览器样例音色，仅供试听节奏；成片配音以所选音色为准。'
  window.speechSynthesis.speak(u)
}
watch(trialOpen, (open) => { if (!open) stopTrial() })
onBeforeUnmount(stopTrial)
</script>

<template>
  <div class="grid gap-5">
    <PageHeader title="数字人中心" desc="平台数字人目录（网关供给，本地只读同步）；用户自加数字人在「用户资产审核」走合规审核">
      <template #actions>
        <Button variant="outline" size="sm" @click="navigateTo('/gateway-assets')">网关监控</Button>
        <Button variant="outline" size="sm" :disabled="loading" @click="load"><RefreshCw />刷新</Button>
        <Button size="sm" :disabled="syncing" @click="sync"><RefreshCcw />{{ syncing ? '同步中…' : '立即同步' }}</Button>
      </template>
    </PageHeader>

    <div class="rounded-md border bg-muted/40 px-3 py-2 text-[13px] text-muted-foreground">
      分工：数字人供给（形象、驱动、上下线）在 meta-tactics-gateway 维护，本页看同步到本地的目录与可用状态；
      调用量、内部成本与同步异常在
      <NuxtLink to="/gateway-assets" class="text-primary underline-offset-4 hover:underline">网关监控</NuxtLink>
      查看。最近同步 {{ fmtDate(lastSyncAt) }}。
    </div>

    <div class="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
      <StatCard label="平台数字人" :value="num(humans.length)" hint="gateway_assets · kind=digital_human" />
      <StatCard label="可用" :value="num(availableCount)" hint="成片可选" />
      <StatCard label="基础库" :value="num(basicCount)" hint="非会员可用，其余会员全库" />
      <StatCard label="异常 / 不可用" :value="num(abnormalCount)" hint="维护中、已下线或已失效" />
    </div>

    <Card>
      <CardHeader>
        <div class="flex flex-wrap items-center justify-between gap-3">
          <CardTitle>平台数字人</CardTitle>
          <div class="flex flex-wrap items-center gap-2">
            <SearchBox v-model="q" class="w-56" placeholder="按名称 / ID / 来源搜索" />
            <Select
              v-model="genderFilter"
              class="w-28"
              aria-label="性别筛选"
              :options="GENDER_FILTER_OPTIONS"
            />
            <Select
              v-model="statusFilter"
              class="w-36"
              :options="[{ value: '', label: '全部状态' }, ...ASSET_STATUS_OPTIONS]"
            />
          </div>
        </div>
      </CardHeader>
      <CardContent>
        <DataState
          :loading="loading"
          :error="error"
          :empty="!loading && !error && !humans.length"
          empty-text="暂无平台数字人，点击「立即同步」从 meta-tactics-gateway 拉取"
          @retry="load"
        />
        <div v-if="!loading && !error && humans.length && !shown.length" class="py-8 text-center text-sm text-muted-foreground">
          当前筛选下暂无数字人
        </div>
        <div v-if="!loading && !error && shown.length" class="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <div v-for="h in shown" :key="String(h.id ?? h.external_id)" class="overflow-hidden rounded-lg border">
            <div class="relative aspect-[3/4] bg-muted/50">
              <img
                v-if="previewOf(h) && !brokenImages.has(String(h.external_id ?? h.id))"
                :src="previewOf(h)"
                :alt="String(pick(h, ['name', 'label', 'title'], '数字人预览图'))"
                class="size-full object-cover"
                loading="lazy"
                @error="onImageError(h)"
              >
              <div v-else class="flex size-full flex-col items-center justify-center gap-2 text-muted-foreground">
                <ScanFace class="size-10" :stroke-width="1.5" />
                <span class="text-[12px]">暂无预览图</span>
              </div>
              <div class="absolute left-2 top-2 flex gap-1">
                <OptionLabel :options="DIGITAL_HUMAN_TIER_OPTIONS" :value="h.basic ? 'basic' : 'member'" badge :class="h.basic ? '' : 'bg-background/80'" />
              </div>
              <div class="absolute right-2 top-2">
                <OptionLabel :options="ASSET_STATUS_OPTIONS" :value="h.status ?? 'available'" badge />
              </div>
              <button
                type="button"
                class="absolute bottom-2 right-2 inline-flex items-center gap-1 rounded-full bg-black/55 px-2.5 py-1 text-[12px] font-medium text-white backdrop-blur transition hover:bg-black/75"
                :aria-label="`试看 ${displayName(h)}`"
                @click="openTrial(h)"
              >
                <Play class="size-3.5" />试看
              </button>
            </div>
            <div class="grid gap-1 p-3">
              <p class="flex flex-wrap items-center gap-1.5 font-medium">
                {{ pick(h, ['name', 'label', 'title'], '—') }}
                <OptionLabel v-if="genderOf(h)" :options="DIGITAL_HUMAN_GENDER_OPTIONS" :value="genderOf(h)" badge />
              </p>
              <p class="font-mono text-[11px] text-muted-foreground">{{ pick(h, ['external_id', 'asset_id', 'id']) }}</p>
              <p class="text-[12px] text-muted-foreground">
                来源 <OptionLabel :options="DIGITAL_HUMAN_SOURCE_OPTIONS" :value="pick(h, ['source', 'provider'], 'meta-tactics-gateway')" />
                <span v-if="driveModeOf(h)"> · <OptionLabel :options="DIGITAL_HUMAN_DRIVE_MODE_OPTIONS" :value="driveModeOf(h)" /></span>
              </p>
              <p class="text-[12px] text-muted-foreground">
                倍率 ×{{ h.multiplier ?? 1 }}
                <Badge v-if="h.flagship" variant="warning" class="ml-1">旗舰 ×2</Badge>
                <span v-if="h.cost_hint_fen !== null && h.cost_hint_fen !== undefined"> · 成本提示 {{ fenToYuan(h.cost_hint_fen) }}</span>
              </p>
              <Button variant="outline" size="sm" class="mt-1 w-full" @click="openTrial(h)"><Play />试看样片</Button>
              <p class="text-[12px] text-muted-foreground">
                同步于 {{ fmtDate(h.synced_at ?? h.updated_at) }}
                <span v-if="h.stale_since"> · 失效于 {{ fmtDate(h.stale_since) }}</span>
              </p>
            </div>
          </div>
        </div>
      </CardContent>
    </Card>

    <Dialog
      v-model:open="trialOpen"
      class="max-w-md"
      :title="trialHuman ? `${displayName(trialHuman)} · 试看` : '试看'"
      desc="形象合成样片 · 非真口型驱动"
    >
      <div v-if="trialHuman" class="grid gap-3">
        <div class="relative aspect-[3/4] overflow-hidden rounded-lg bg-muted/50">
          <video
            v-if="sampleVideoOf(trialHuman)"
            :src="sampleVideoOf(trialHuman)"
            :poster="previewOf(trialHuman) || undefined"
            class="size-full object-cover"
            controls
            autoplay
            playsinline
          />
          <template v-else>
            <img
              v-if="previewOf(trialHuman) && !brokenImages.has(String(trialHuman.external_id ?? trialHuman.id))"
              :src="previewOf(trialHuman)"
              :alt="`${displayName(trialHuman)} 预览图`"
              class="size-full object-cover"
              :class="trialPlaying ? 'dh-trial-anim' : ''"
              @error="onImageError(trialHuman)"
            >
            <div v-else class="flex size-full flex-col items-center justify-center gap-2 text-muted-foreground">
              <ScanFace class="size-10" :stroke-width="1.5" />
              <span class="text-[12px]">暂无预览图</span>
            </div>
            <div class="absolute left-2 top-2 flex gap-1">
              <Badge variant="secondary">形象合成</Badge>
              <Badge variant="outline" class="bg-background/80">非真口型</Badge>
            </div>
            <p class="absolute inset-x-0 bottom-0 bg-black/55 px-3 py-2 text-center text-[13px] leading-relaxed text-white backdrop-blur">
              {{ trialText }}
            </p>
          </template>
        </div>
        <p v-if="trialNote" class="text-[12px] text-muted-foreground">{{ trialNote }}</p>
        <div v-if="!sampleVideoOf(trialHuman)" class="flex gap-2">
          <Button class="flex-1" :disabled="trialPlaying" @click="playTrial"><Play />{{ trialPlaying ? '播放中…' : '播放试看' }}</Button>
          <Button variant="outline" :disabled="!trialPlaying" @click="stopTrial"><Square />停止</Button>
        </div>
      </div>
    </Dialog>
  </div>
</template>

<style scoped>
@keyframes dh-trial {
  0% { transform: scale(1) translateY(0); }
  50% { transform: scale(1.06) translateY(-1.2%); }
  100% { transform: scale(1.1) translateY(-2%); }
}
.dh-trial-anim { animation: dh-trial 8s ease-in-out infinite alternate; }
@media (prefers-reduced-motion: reduce) {
  .dh-trial-anim { animation: none; }
}
</style>
