<template>
  <div class="page-stack text-[14px]">
    <PageHeader
      eyebrow="STAGE 05 · 一篇定稿，多平台复用"
      title="一稿多吃"
      description="先选产出形态，再选平台：图卡笔记是封面+图卡+短文案，富文本长文是标题+摘要+图文混排。切平台只换约束与预览，不换表单。"
    >
      <template #actions>
        <Button size="sm" variant="outline" @click="navigateTo('/records')">生成记录 →</Button>
        <Button size="sm" variant="primary" :disabled="!resultId || outputStatus === 'failed' || outputStatus === 'generating'" data-inline-publish @click="publishOpen = true">
          <Send class="h-3.5 w-3.5" />一键发布
        </Button>
      </template>
    </PageHeader>

    <div v-if="route.query.content || route.query.from === 'pipeline'" class="flex flex-wrap items-center gap-2 rounded-[10px] border border-accent/30 bg-selected/30 px-3 py-2 text-[12px]" data-repurpose-from-pipeline>
      <span class="font-semibold text-accent">承接流水线</span>
      <span class="text-muted">从成稿带过来的内容线已作为母稿预选，可在左侧更换。</span>
      <NuxtLink to="/writing" class="ml-auto text-accent hover:underline">返回成稿 →</NuxtLink>
    </div>
    <StageNotice v-if="!stageOn" index="05" label="一稿多吃" />

    <!-- 第一层：产出形态；第二层：平台（随形态变） -->
    <div class="grid gap-2">
      <Segmented v-model="form" :options="formOptions" aria-label="产出形态" @update:model-value="pickForm" />
      <div class="flex flex-wrap items-center gap-2">
        <span class="text-[12px] text-muted">平台</span>
        <Segmented v-model="platform" :options="platformOptions" aria-label="平台" />
        <span v-if="saveState" class="ml-auto text-[12px] text-muted">{{ saveState }}</span>
      </div>
    </div>

    <div class="grid items-start gap-4 xl:grid-cols-[minmax(0,420px)_minmax(0,1fr)]">
      <!-- 左栏：配置，一排一个字段 -->
      <Panel>
        <template #header><h2 class="text-[15px] font-bold">生成{{ formLabel }}</h2></template>
        <div class="grid gap-3">
          <Label label="母稿来源">
            <Segmented v-model="motherMode" :options="motherModeOptions" />
          </Label>
          <template v-if="motherMode === 'content'">
            <Label label="母稿">
              <Select v-model="pickedContent">
                <option value="">请选择已确认的稿件</option>
                <option v-for="c in contents" :key="c.id" :value="c.id">{{ c.title }}</option>
              </Select>
            </Label>
          </template>
          <template v-else>
            <Label label="解析保存的文章">
              <Select v-model="pickedSource">
                <option value="">请选择已保存的解析文章</option>
                <option v-for="s in articleSources" :key="s.id" :value="s.id">{{ s.title }}</option>
              </Select>
            </Label>
            <p class="text-[12px] leading-relaxed text-muted">
              来源：解析保存的文章<template v-if="pickedSourceRow?.platform">（{{ pickedSourceRow.platform }}）</template>
              <a v-if="pickedSourceRow?.url || pickedSourceRow?.source_url" :href="pickedSourceRow.url || pickedSourceRow.source_url" target="_blank" rel="noreferrer" class="text-accent hover:underline">原文链接</a>
              。请确保有权使用 / 已获授权，产物会记录来源链接。
              <NuxtLink to="/resources?tab=article" class="text-accent hover:underline">去解析新文章 →</NuxtLink>
            </p>
            <label class="flex items-start gap-2 text-[12px] leading-relaxed">
              <input v-model="sourceAuthorized" type="checkbox" class="mt-0.5 accent-[var(--accent)]" />
              <span>我确认有权使用这篇解析文章（自有或已获授权），并对发布内容负责。</span>
            </label>
            <p v-if="!articleSources.length" class="text-[12px] text-muted">还没有已保存的解析文章，先解析公众号/掘金/知乎链接并保存。</p>
          </template>

          <div class="grid gap-1.5">
            <span class="text-[12px] text-muted">技能（多选）</span>
            <SkillSelector v-model:skills="skillIds" surface="repurpose" variant="inline" label="一稿多吃技能" />
          </div>

          <Label label="文本模型（只列文本）">
            <ModelPickerField :groups="textModelGroups" :selected-key="textModel" title="选择文本模型" description="左侧选供应商，点击模型卡片即选用；选「跟随默认路由」则按后台模型路由走，后端按所选模型倍率重算。" @select="textModel = $event" />
          </Label>

          <Label :label="form === 'card_note' ? '出图模型' : '配图模型'">
            <ModelPickerField :groups="imageModelGroups" :selected-key="imageModel" title="选择出图模型" description="本地排版渲染免费、文字由排版引擎画不会错字；生图模型通道尚未接通，选了会明示未接通且不扣费。" @select="imageModel = $event" />
            <p v-if="imageModel" class="mt-1.5 rounded-[10px] border border-warning/50 bg-warning/10 px-2.5 py-1.5 text-[12px] leading-relaxed" data-image-model-unavailable>
              生图模型「{{ imageModelLabel }}」的出图通道尚未接通：生成会被后端明示拒绝（501、不扣费）。请改回「本地排版渲染（免费）」再生成；生成后也可在配图处用本地排版图免费档。
            </p>
          </Label>

          <div class="grid gap-1.5">
            <span class="text-[12px] text-muted">视觉风格</span>
            <StyleGrid v-model="style" />
          </div>

          <template v-if="form === 'card_note'">
            <Label label="版式">
              <Segmented v-model="layout" :options="layoutOptions" />
            </Label>
            <Label label="配色">
              <Segmented v-model="palette" :options="paletteOptions" />
            </Label>
            <Label label="卡数（含封面）">
              <Segmented v-model="cardCountText" :options="cardCountOptions" />
            </Label>
          </template>
          <Label v-else label="长文类型">
            <Select v-model="articleType">
              <option v-for="t in ARTICLE_TYPES" :key="t.key" :value="t.key">{{ t.label }}</option>
            </Select>
          </Label>

          <Label label="改写要求（选填）">
            <Textarea v-model="requirements" rows="3" maxlength="3000" placeholder="希望强调的重点、需要的结构" smart target-id="repurpose.requirement" field-hint="改写要求" ai-mode="polish" />
          </Label>
          <p class="rounded-[10px] bg-selected/50 px-3 py-2 text-[12px] leading-relaxed text-muted">
            洗稿 = 基于母稿的再创作：换结构、换表达、补自己的观点与案例，不是同义词替换躲查重；发布前请人工确认，产品不承诺「洗完就能发」。
          </p>

          <PriceCart :cart="cart" :hint="form === 'card_note' ? '文案段与出图段分开扣费，未确认出图不扣出图费' : '配图按实际生图张数结算，本地排版图免费'" />
          <Button variant="primary" :disabled="currentBusy || !!imageModel" :aria-busy="currentBusy" :title="imageModel ? '生图通道尚未接通，请先改回本地排版渲染' : currentBusy ? '该平台正在生成，可切换形态/平台再开一个任务' : ''" class="w-fit min-w-[176px]" @click="generate">
            <Loader2 v-if="currentBusy" class="h-4 w-4 animate-spin" />
            {{ currentBusy ? `${adapter.label}生成中…` : form === 'card_note' ? '生成图卡文案初稿' : '生成富文本长文' }}
          </Button>
          <p v-if="runningTasks.length" class="text-[12px] text-muted">已有 {{ runningTasks.length }} 个任务在后台生成，可切换形态/平台继续新建；同平台生成中不重复开启，避免重复扣费。</p>
          <p v-if="!payload" class="text-[12px] text-muted">生成后在右侧逐卡 / 逐块编辑，手机预览实时同步；历史产物去「生成记录」。</p>
        </div>
      </Panel>

      <!-- 右栏：编辑区 + 手机预览 -->
      <div class="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,380px)]">
        <div v-if="outputStatus === 'failed'" class="rounded-[12px] border border-danger/50 bg-danger/10 px-4 py-3 text-[13px] leading-relaxed lg:col-span-2" role="alert">
          <p class="font-semibold">这次生成失败，发布文案和图卡都没有生成出来（不是你使用方式的问题）</p>
          <p v-if="outputError" class="mt-1 text-muted">{{ outputError }}</p>
          <p class="mt-1 text-muted">积分已自动退回。左侧重新点「生成」即可重试；母稿较长时建议换更快的文本模型。</p>
        </div>
        <Panel v-if="payload" :title="`${formLabel}编辑`">
          <template #actions>
            <Button size="sm" variant="outline" :disabled="saving" @click="savePayload(true)">{{ saving ? '保存中…' : '保存编辑' }}</Button>
            <Button size="sm" variant="primary" :disabled="!resultId || outputStatus === 'failed' || outputStatus === 'generating'" @click="publishOpen = true"><Send class="h-3.5 w-3.5" />一键发布</Button>
          </template>
          <div class="grid gap-3">
            <!-- 约束检查条：超限标红 -->
            <div class="flex flex-wrap gap-1.5" data-constraint-bar>
              <span
                v-for="c in constraintChecks"
                :key="c.key"
                :class="cn('rounded-full border px-2.5 py-1 text-[12px]', c.over ? 'border-danger/60 bg-danger/10 font-semibold text-danger' : 'border-border text-muted')"
              >{{ c.label }} {{ c.value }}<template v-if="c.max"> / {{ c.max }}</template>{{ c.over ? ' · 超限' : '' }}</span>
            </div>
            <p v-if="payload.source_ref?.inherited_count" class="text-[12px] text-muted" data-inherited-note>
              已继承原作图片 {{ payload.source_ref.inherited_count }} 张（封面/配图来自原作，不重复扣生图费<span v-if="payload.source_ref.image_transfer">；已转存自有存储 {{ payload.source_ref.image_transfer.transferred_count + payload.source_ref.image_transfer.already_stored_count }} 张<span v-if="payload.source_ref.image_transfer.kept_external_count">，{{ payload.source_ref.image_transfer.kept_external_count }} 张保留原链接</span></span>；发布前请确认有权使用）
            </p>
            <CardEditor
              v-if="form === 'card_note'"
              :payload="payload"
              :rendering="rendering"
              :refund-credits="refundCredits"
              :image-model-label="imageModelLabel"
              @change="onPayloadChange"
              @render="renderCards"
            />
            <BlockEditor v-else :payload="payload" @change="onPayloadChange" @image-action="onImageAction" />
          </div>
        </Panel>
        <Panel v-else-if="currentBusy" title="生成中">
          <div class="grid gap-3" aria-busy="true">
            <div class="h-5 w-2/3 animate-pulse rounded bg-selected" />
            <div class="h-4 w-full animate-pulse rounded bg-selected/70" />
            <div class="h-4 w-5/6 animate-pulse rounded bg-selected/70" />
            <div class="h-40 w-full animate-pulse rounded-xl bg-selected/50" />
            <p class="flex items-center gap-2 text-[12px] text-muted"><Loader2 class="h-3.5 w-3.5 animate-spin" />{{ adapter.label }}正在后台生成，可切换形态/平台继续新建，完成后自动回填这里。</p>
          </div>
        </Panel>
        <Empty v-else mark="吃" title="还没有生成多端内容" description="左侧选母稿与形态生成，图卡逐卡编辑、长文逐块编辑，右侧手机预览按平台真实呈现。" />

        <Panel title="手机预览">
          <PhonePreview :form="form" :platform="platform" :payload="payload" :title="payload?.title ?? ''" :constraints="constraints" :loading="currentBusy || outputStatus === 'generating'" />
        </Panel>
      </div>
    </div>

    <PublishDrawer v-model="publishOpen" source-type="repurpose" :source-id="resultId" />
  </div>
</template>

<script setup lang="ts">
import { Loader2, Send } from 'lucide-vue-next';
import { cn } from '~/lib/utils';
import { ARTICLE_TYPES, normalizeArticleType } from '~/constants/catalog';
import StyleGrid from '~/components/repurpose/StyleGrid.vue';
import CardEditor from '~/components/repurpose/CardEditor.vue';
import BlockEditor from '~/components/repurpose/BlockEditor.vue';
import PhonePreview from '~/components/repurpose/PhonePreview.vue';
import { usePipelinesStore } from '~/stores/pipelines';

type FormKey = 'card_note' | 'rich_article';

const api = useApi();
const route = useRoute();
const { pollJob } = useJobPolling();
const stageOn = computed(() => stageEnabled('repurpose'));
const workspace = useWorkspace();
const modelsApi = useModels();

/* ---------- 第一层形态 + 第二层平台适配器 ---------- */
/** 并发任务按「形态+平台」跟踪；loading 只显示在形态/平台原按钮与生成按钮上，不另加状态按钮。 */
interface RunningTask { key: string; form: FormKey; platform: string; label: string; job_id?: string; output_id?: string }
/**
 * 任务登记/等待/完成缓存全部在全局 pipelines store（跨页存活）：
 * 生成中切去别的页面，完成事件仍由 store 收、产物进 completed 缓存并通知；
 * 回到本页（或切回对应形态/平台）时 tryAdoptCompleted 回填，不抢未保存编辑。
 * 页面本地只剩视图状态，不再持有 runningTasks/watchTask/pageAlive。
 */
const pipelinesStore = usePipelinesStore();
const taskKey = (f: FormKey, p: string) => `repurpose:${f}:${p}`;
const runningTasks = computed<RunningTask[]>(() => pipelinesStore.trackedList
  .filter((t) => t.kind === 'deep_article' && t.workspace_id === workspace.value?.id)
  .map((t) => ({ key: t.key, form: t.form as FormKey, platform: t.platform ?? '', label: t.label, job_id: t.job_id, output_id: t.output_id })));
const submittingKeys = computed<string[]>(() => pipelinesStore.submitting);
const isTaskRunning = (f: FormKey, p?: string) =>
  runningTasks.value.some((t) => t.form === f && (!p || t.platform === p))
  || submittingKeys.value.some((k) => (p ? k === taskKey(f, p) : k.startsWith(`repurpose:${f}:`)));
const formOptions = computed(() => [
  { key: 'card_note', label: '图卡笔记', loading: isTaskRunning('card_note') },
  { key: 'rich_article', label: '富文本长文', loading: isTaskRunning('rich_article') },
]);
const form = ref<FormKey>(route.query.form === 'rich_article' ? 'rich_article' : 'card_note');
const formLabel = computed(() => (form.value === 'card_note' ? '图卡笔记' : '富文本长文'));

/** 内置默认适配器：adapters 接口失败/未上线时回落，约束只换不写死表单 */
const DEFAULT_ADAPTERS = [
  { key: 'xiaohongshu', label: '小红书', forms: ['card_note'], constraints: { title_max: 20, caption_max: 1000, cover_ratio: '3:4', card_ratio: '3:4', card_max: 18, tags_max: 10 } },
  { key: 'wechat', label: '公众号', forms: ['rich_article'], constraints: { title_max: 64, digest_max: 120, cover_ratio: '2.35:1' } },
];
const adapters = ref<any[]>([...DEFAULT_ADAPTERS]);
const platform = ref(String(route.query.platform ?? 'xiaohongshu'));
const platformAdapters = computed(() => adapters.value.filter((a) => (a.forms ?? []).includes(form.value)));
const platformOptions = computed(() => platformAdapters.value.map((a) => ({ key: a.key, label: a.label, loading: isTaskRunning(form.value, a.key) })));
const adapter = computed(() => platformAdapters.value.find((a) => a.key === platform.value) ?? platformAdapters.value[0] ?? DEFAULT_ADAPTERS[0]);
const constraints = computed<Record<string, any>>(() => adapter.value?.constraints ?? {});

const pickForm = (v: string) => {
  form.value = v as FormKey;
  if (!platformAdapters.value.some((a) => a.key === platform.value) && platformAdapters.value.length) {
    platform.value = platformAdapters.value[0].key;
  }
};
watch(platformAdapters, (list) => {
  if (list.length && !list.some((a) => a.key === platform.value)) platform.value = list[0].key;
});

const normalizeAdapter = (raw: any) => {
  const key = raw?.key ?? raw?.platform ?? raw?.id;
  if (!key) return null;
  const forms = raw.forms ?? (raw.form ? [raw.form] : key === 'wechat' ? ['rich_article'] : ['card_note']);
  return {
    key,
    label: raw.label ?? raw.name ?? key,
    forms,
    constraints: raw.constraints ? { ...raw.constraints, digest_max: raw.constraints.digest_max ?? raw.constraints.caption_max } : {
      title_max: raw.title_max, caption_max: raw.caption_max, digest_max: raw.digest_max,
      cover_ratio: raw.cover_ratio, card_ratio: raw.card_ratio, card_max: raw.card_max, tags_max: raw.tags_max,
    },
  };
};
const loadAdapters = async (id: string) => {
  try {
    const res = await api.get<any>(`/workspaces/${id}/repurpose/adapters`);
    const rows = Array.isArray(res) ? res : res?.adapters ?? res?.items ?? [];
    const list = rows.map(normalizeAdapter).filter(Boolean);
    if (list.length) adapters.value = list;
  } catch { adapters.value = [...DEFAULT_ADAPTERS]; }
  if (!platformAdapters.value.some((a) => a.key === platform.value) && platformAdapters.value.length) {
    platform.value = platformAdapters.value[0].key;
  }
};

/* ---------- 左栏配置 ---------- */
const motherMode = ref<'content' | 'source'>(route.query.source ? 'source' : 'content');
const motherModeOptions = [
  { key: 'content', label: '已确认稿件' },
  { key: 'source', label: '解析保存文章' },
];
const contents = ref<any[]>([]);
const articleSources = ref<any[]>([]);
const pickedContent = ref(String(route.query.content ?? ''));
const pickedSource = ref(String(route.query.source ?? ''));
const pickedSourceRow = computed(() => articleSources.value.find((s) => s.id === pickedSource.value));
const sourceAuthorized = ref(false);

const skillIds = ref<string[]>([]);
const textModel = ref('');
const imageModel = ref('');
const style = ref('minimal_hand');
const layout = ref('classic');
const layoutOptions = [
  { key: 'classic', label: '经典图文' },
  { key: 'big_title', label: '大字封面' },
  { key: 'list', label: '清单列表' },
  { key: 'quote', label: '金句卡' },
];
const palette = ref('auto');
const paletteOptions = [
  { key: 'auto', label: '随风格' },
  { key: 'light', label: '浅色' },
  { key: 'dark', label: '深色' },
  { key: 'vivid', label: '鲜艳' },
];
const cardCount = ref(6);
const cardCountText = computed({ get: () => String(cardCount.value), set: (v: string) => { cardCount.value = Number(v) || 6; } });
const cardCountOptions = [4, 6, 8, 9, 12].map((n) => ({ key: String(n), label: `${n} 张` }));
const articleType = ref('auto');
const requirements = ref('');

/** 文本/出图模型分组：只列对应 kind，'' = 跟随默认路由 / 本地排版渲染 */
const MODE_LABEL: Record<string, string> = { builtin: '内置', byok: '自备 Key', bridge: '本地桥接' };
const modelGroups = (kind: 'text' | 'image', selected: string, emptyLabel: string, emptyHint: string) => {
  const groupLabel = new Map(modelsApi.groups.value.map((g: any) => [g.key, g.label]));
  const byProvider = new Map<string, { label: string; options: any[] }>();
  const push = (label: string, option: any) => {
    const g = byProvider.get(label) ?? { label, options: [] };
    g.options.push(option);
    byProvider.set(label, g);
  };
  push('默认', { key: '', label: emptyLabel, usage: kind, description: emptyHint });
  for (const m of modelsApi.modelsOfKind(kind, selected)) {
    const provider = (m.group_key && groupLabel.get(m.group_key)) || m.provider || MODE_LABEL[m.mode] || '模型';
    push(provider, {
      key: m.key, label: m.label, usage: kind, hint: provider,
      enabled: m.enabled && m.engine_enabled !== false,
      description: `${MODE_LABEL[m.mode] ?? m.mode}${m.enabled && m.engine_enabled !== false ? '' : ' · 已停用'}`,
    });
  }
  return [...byProvider.values()];
};
const textModelGroups = computed(() => modelGroups('text', textModel.value, '跟随默认路由', '按后台模型路由的一稿多吃环节配置'));
const imageModelGroups = computed(() => modelGroups('image', imageModel.value, '本地排版渲染（免费）', '文字由排版引擎画，不错字；换风格重排免费'));
const imageModelLabel = computed(() => {
  if (!imageModel.value) return '本地排版渲染（免费）';
  for (const g of imageModelGroups.value) {
    const hit = g.options.find((o: any) => o.key === imageModel.value);
    if (hit) return hit.label;
  }
  return imageModel.value;
});

/* ---------- 价格购物车：POST quote 明细，后端重算前端只核对 ---------- */
const quoteWsId = ref('');
const quotePayload = () => ({
  form: form.value,
  platform: platform.value,
  format: platform.value,
  article_type: articleType.value,
  skill_ids: skillIds.value,
  skills: skillIds.value,
  text_model: textModel.value || undefined,
  image_model: imageModel.value || undefined,
  style: style.value,
  layout: layout.value,
  palette: palette.value,
  card_count: form.value === 'card_note' ? cardCount.value : undefined,
  cards: form.value === 'card_note' ? cardCount.value : undefined,
  images: form.value === 'rich_article' ? 6 : 0,
  // 母稿带给后端算继承张数：继承原图不重复扣生图费，报价与扣费同源
  ...(motherMode.value === 'source'
    ? { source_id: pickedSource.value || undefined }
    : { content_id: pickedContent.value || undefined }),
});
const cart = usePricingCart({
  quoteUrl: () => (quoteWsId.value ? `/workspaces/${quoteWsId.value}/repurpose/quote` : null),
  payload: quotePayload,
});
const syncCart = () => cart.sync([
  { id: 'base:repurpose', label: form.value === 'card_note' ? '图卡文案' : '长文洗稿', kind: 'fixed' },
  ...skillIds.value.map((id) => ({ id: `skill:${id}`, label: '技能', kind: 'fixed' as const })),
  form.value === 'card_note'
    ? { id: 'addon:cards', label: '图卡出图', kind: 'per_unit' as const, quantity: cardCount.value, unit: '张' }
    : { id: 'addon:images', label: '动态配图', kind: 'per_unit' as const, unit: '张' },
]);
watch([form, platform, articleType, skillIds, textModel, imageModel, style, layout, palette, cardCount, motherMode, pickedSource, pickedContent], () => { syncCart(); }, { deep: true });

/* ---------- 产物 payload：新结构直读，旧产物兼容打开 ---------- */
const resultId = ref('');
const payload = ref<Record<string, any> | null>(null);
const outputStatus = ref('');
const outputError = ref('');
const refundCredits = ref(0);
const publishOpen = ref(false);
/**
 * 并发任务：按「形态+平台」独立跟踪，后台生成不锁页面。
 * 小红书图卡跑着时可切公众号长文再开一个；仅同 key 生成中防重复开启（防重复扣费）。
 * 后端 jobs 本就并发执行、产物按平台独立落库，前端不再用全局 busy 串行化。
 */
const currentBusy = computed(() => {
  const key = taskKey(form.value, platform.value);
  return submittingKeys.value.includes(key) || runningTasks.value.some((t) => t.key === key);
});
const platformLabelOf = (p: string) => adapters.value.find((a) => a.key === p)?.label ?? p;
const taskLabelOf = (f: FormKey, p: string) => `${platformLabelOf(p)}${f === 'card_note' ? '图卡笔记' : '富文本长文'}`;
const rendering = ref(false);
const saving = ref(false);
const saveState = ref('');
let saveTimer: ReturnType<typeof setTimeout> | null = null;
/** 编辑序号：保存返回时若已有更新的编辑，不许旧保存把状态改回「已保存」 */
let editSeq = 0;

const normalizePayload = (output: any) => {
  const raw = output?.payload ?? output?.data ?? output ?? {};
  const outForm: FormKey = output?.form ?? raw.form
    ?? ((output?.format ?? output?.platform) === 'xiaohongshu' || Array.isArray(raw.cards) ? 'card_note' : 'rich_article');
  const outPlatform = output?.platform ?? raw.platform ?? output?.format
    ?? (outForm === 'card_note' ? 'xiaohongshu' : 'wechat');
  let p: Record<string, any>;
  if (outForm === 'card_note') {
    const cards = (raw.cards ?? raw.images ?? []).map((c: any, i: number) => ({
      _key: c._key ?? `c-${i}`,
      index: c.index ?? i,
      role: c.role ?? (i === 0 ? 'cover' : 'card'),
      heading: c.heading ?? c.title ?? c.caption ?? '',
      text: c.text ?? c.body ?? '',
      style: c.style ?? style.value,
      layout: c.layout ?? layout.value,
      palette: c.palette ?? palette.value,
      prompt: c.prompt ?? '',
      image_url: c.image_url ?? c.url ?? '',
      image_source: c.image_source ?? ((c.image_url || c.url) ? 'original' : 'planned'),
      status: c.status ?? (c.image_url || c.url ? 'ready' : 'planned'),
      refund_credits: c.refund_credits,
      error: c.error,
    }));
    p = {
      title: raw.title ?? output?.title ?? '',
      caption: raw.caption ?? raw.body ?? output?.body ?? '',
      tags: raw.tags ?? [],
      cards,
      source_ref: raw.source_ref ?? null,
    };
  } else {
    let blocks = raw.blocks;
    if (!Array.isArray(blocks)) {
      // 旧产物：body 段落 + images 清单 → 块序列兼容打开
      const paras = String(raw.body ?? output?.body ?? '').split(/\n{2,}/).map((t: string) => t.trim()).filter(Boolean);
      blocks = paras.map((text: string) => ({ type: 'paragraph', text }));
      (raw.images ?? output?.images ?? []).forEach((img: any, i: number) => {
        blocks.splice(Math.min(blocks.length, (i + 1) * 2), 0, {
          type: 'image',
          image_url: img.image_url ?? img.url ?? '',
          caption: img.caption ?? '',
          prompt: img.prompt ?? '',
          source: img.source ?? 'original',
          status: img.status ?? (img.image_url || img.url ? 'ready' : 'planned'),
        });
      });
    }
    p = {
      title: raw.title ?? output?.title ?? '',
      digest: raw.digest ?? raw.summary ?? '',
      cover: raw.cover ?? { image_url: raw.cover_url ?? output?.cover_url ?? '', prompt: '', ratio: '2.35:1' },
      blocks: blocks.map((b: any, i: number) => ({ _key: b._key ?? `b-${i}`, ...b })),
      source_ref: raw.source_ref ?? null,
    };
  }
  return { form: outForm, platform: outPlatform, payload: p };
};

const adoptOutput = (output: any) => {
  if (!output) return;
  // 换产物即作废上一产物的防抖保存：定时器读的是当前 resultId/payload，
  // 不取消会把新产物当编辑再存一遍，甚至覆盖服务端更新的版本。
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  const n = normalizePayload(output);
  resultId.value = output.id ?? output.output_id ?? resultId.value;
  outputStatus.value = String(output.status ?? 'ready');
  outputError.value = String(output.error ?? '');
  form.value = n.form;
  if (platformAdapters.value.some((a) => a.key === n.platform)) platform.value = n.platform;
  payload.value = n.payload;
  refundCredits.value = Number(output.refund_credits ?? output.refunded_credits ?? n.payload.refund_credits ?? 0) || 0;
  if (output.style) style.value = output.style;
  saveState.value = '';
};

/* ---------- 约束检查条 ---------- */
const constraintChecks = computed(() => {
  const c = constraints.value;
  const p: any = payload.value ?? {};
  const checks: { key: string; label: string; value: number; max?: number; over: boolean }[] = [];
  const add = (key: string, label: string, value: number, max?: number) =>
    checks.push({ key, label, value, max, over: !!max && value > max });
  add('title', '标题字数', String(p.title ?? '').length, c.title_max);
  if (form.value === 'card_note') {
    add('caption', '文案字数', String(p.caption ?? '').length, c.caption_max);
    add('cards', '卡数', (p.cards ?? []).length, c.card_max);
    add('tags', '标签数', (p.tags ?? []).length, c.tags_max);
  } else {
    add('digest', '摘要字数', String(p.digest ?? '').length, c.digest_max);
    const imgs = (p.blocks ?? []).filter((b: any) => b.type === 'image');
    add('images', '配图数', imgs.length);
    add('unwashed', '未洗图', imgs.filter((b: any) => b.source === 'original').length);
  }
  return checks;
});

/* ---------- 编辑保存：POST :rid/update，防抖自动保存 + 手动保存 ---------- */
const savePayload = async (manual = false, extra: Record<string, any> = {}) => {
  const id = workspace.value?.id;
  if (!id || !resultId.value || !payload.value) return null;
  // 同步快照：await 期间切页/换产物/继续编辑都不许串到这次保存里
  const targetId = resultId.value;
  const seqAtStart = editSeq;
  const body = {
    form: form.value,
    platform: platform.value,
    title: payload.value.title,
    style: style.value,
    layout: layout.value,
    palette: palette.value,
    payload: JSON.parse(JSON.stringify(payload.value)),
    ...extra,
  };
  saving.value = true;
  try {
    const res = await api.post(`/workspaces/${id}/repurpose/${targetId}/update`, body);
    // 保存期间又有新编辑：状态仍是未保存，等防抖那次落库，不假报已保存
    if (editSeq === seqAtStart && resultId.value === targetId) saveState.value = '已保存';
    if (manual) notify('编辑已保存');
    return res;
  } catch (e: any) {
    if (resultId.value === targetId) saveState.value = '保存失败';
    if (manual) notify(e.message ?? '保存失败');
    return null;
  } finally {
    saving.value = false;
  }
};
const onPayloadChange = () => {
  editSeq += 1;
  saveState.value = '有未保存修改';
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { saveTimer = null; void savePayload(); }, 800);
};
/** 有未落库编辑（防抖中/保存失败）时立即保存；返回是否已干净 */
const flushPendingSave = async (): Promise<boolean> => {
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  if (saveState.value !== '有未保存修改' && saveState.value !== '保存失败') return true;
  await savePayload();
  return saveState.value !== '有未保存修改' && saveState.value !== '保存失败';
};
// 防抖 800ms 内切页：卸载前 flush，不清定时器丢编辑（保存请求已同步快照发出）
onBeforeUnmount(() => { void flushPendingSave(); });

/**
 * 富文本逐图洗图：统一走后端 POST /:rid/blocks/:index/image
 * { action, image_url, prompt, mode }。keep/upload 免费落图；
 * redraw/generate 无生图通道时后端 501 明示不扣费，mode=local_render 为本地排版免费档。
 * 先落编辑保存再调洗图，避免防抖自动保存用旧 payload 覆盖洗图结果。
 */
const onImageAction = async (action: { block_index: number | 'cover'; action: string; mode?: string; image_url?: string; prompt?: string }) => {
  const id = workspace.value?.id;
  if (!id || !resultId.value) return;
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  try {
    await savePayload();
    const res = await api.post(`/workspaces/${id}/repurpose/${resultId.value}/blocks/${action.block_index}/image`, {
      action: action.action,
      image_url: action.image_url || undefined,
      prompt: action.prompt || undefined,
      mode: action.mode || undefined,
      style: style.value,
    });
    adoptOutput(res);
    notify(res?.notice ?? '配图已更新');
  } catch (e: any) {
    // 501 未接通等失败：明示原因并回读服务端真相，撤销本地乐观状态
    notify(e?.message ?? '洗图失败，未扣费');
    try { adoptOutput(await api.get(`/workspaces/${id}/repurpose/${resultId.value}`)); } catch { /* 回读失败保留本地编辑 */ }
  }
};

/** 图卡确认出图闸门：先保存编辑，再 render-cards；逐卡状态/退分回读 */
const renderCards = async () => {
  const id = workspace.value?.id;
  if (!id || !resultId.value) { notify('先生成图卡文案初稿'); return; }
  if (imageModel.value) { notify(`生图模型「${imageModelLabel.value}」通道尚未接通，未扣费。请改回本地排版渲染（免费）再确认出图`); return; }
  rendering.value = true;
  try {
    await savePayload();
    const res = await api.post(`/workspaces/${id}/repurpose/${resultId.value}/render-cards`, {
      image_model: imageModel.value || undefined,
      style: style.value,
      layout: layout.value,
      palette: palette.value,
      ratio: constraints.value.card_ratio ?? '3:4',
    });
    if (res?.job_id) {
      await pollJob(id, res.job_id, {
        interval: 600, maxAttempts: 90,
        onSuccess: async (job: any) => {
          adoptOutput(await api.get(`/workspaces/${id}/repurpose/${resultId.value}`));
          notify(refundCredits.value > 0 ? `出图完成，失败卡已退回 +${refundCredits.value} 积分` : '出图完成');
          void job;
        },
        onFailure: (job: any) => notify(job?.error ?? '出图失败，积分已退回'),
        onTimeout: () => notify('出图超时，可在生成记录里查看'),
      });
    } else {
      adoptOutput(res?.output ?? res);
      notify('出图完成');
    }
  } catch (e: any) {
    notify(e.message ?? '出图失败');
  } finally {
    rendering.value = false;
  }
};

/* ---------- 生成：POST /repurpose → 登记全局 store 后台跟踪，不锁页面 ---------- */
/**
 * 完成回填：store.completed 有当前形态/平台的产物且无未保存编辑时 adopt。
 * 生成中切页、完成时不在本页、切到别的平台——都先缓存，回来/切回时这里回填；
 * 回填前按 output_id 重拉最新版（含完成后的编辑），不拿完成时刻快照覆盖。
 */
/** per-key 已回填 revision：图卡/长文各记各的，单标量会让先回填的形态吞掉另一形态 */
const adoptedRevisionByKey = new Map<string, number>();
const adoptingEntryIds = new Set<string>();
/** 未保存/保存失败/保存中都不抢编辑：失败的编辑同样是用户资产 */
const editGuardBlocks = () =>
  saving.value || rendering.value || saveState.value === '有未保存修改' || saveState.value === '保存失败';
/** 缓存条目是否属于当前选中的母稿；无母稿归属的条目不自动回填（记录页仍可打开） */
const entryMatchesMother = (entry: any) => {
  if (entry.source_id) return motherMode.value === 'source' && entry.source_id === pickedSource.value;
  if (entry.content_id) return motherMode.value === 'content' && entry.content_id === pickedContent.value;
  return false;
};
const tryAdoptCompleted = async () => {
  const wsId = workspace.value?.id;
  if (!wsId || editGuardBlocks()) return;
  const key = taskKey(form.value, platform.value);
  const entry = Object.values(pipelinesStore.completed)
    .filter((e) => e.key === key && e.workspace_id === wsId && entryMatchesMother(e))
    .sort((a, b) => b.revision - a.revision)[0];
  if (!entry || entry.revision <= (adoptedRevisionByKey.get(key) ?? 0)) return;
  // 已消费的缓存只许填空页面（重挂载恢复），不许覆盖正在看的产物
  if (entry.consumed_at && resultId.value) return;
  if (adoptingEntryIds.has(entry.entry_id)) return;
  // await 前快照选择，await 后复检：期间切形态/平台/母稿或开始编辑都放弃本次回填，
  // 且不标记消费、不推进 revision，切回来还能回填。
  const snapshot = {
    form: form.value, platform: platform.value,
    motherMode: motherMode.value, pickedContent: pickedContent.value, pickedSource: pickedSource.value,
  };
  adoptingEntryIds.add(entry.entry_id);
  try {
    const output = entry.output_id
      ? await api.get(`/workspaces/${wsId}/repurpose/${entry.output_id}`).catch(() => entry.output)
      : entry.output;
    if (!output) return;
    if (workspace.value?.id !== wsId || editGuardBlocks()) return;
    if (form.value !== snapshot.form || platform.value !== snapshot.platform
      || motherMode.value !== snapshot.motherMode
      || pickedContent.value !== snapshot.pickedContent
      || pickedSource.value !== snapshot.pickedSource) return;
    const current = pipelinesStore.completed[entry.entry_id];
    if (!current || (current.consumed_at && resultId.value && resultId.value !== entry.output_id)) return;
    adoptOutput(output);
    adoptedRevisionByKey.set(key, entry.revision);
    pipelinesStore.consumeCompleted([entry.entry_id]);
  } finally {
    adoptingEntryIds.delete(entry.entry_id);
  }
};
watch(
  () => [pipelinesStore.revision, form.value, platform.value, saveState.value, saving.value, rendering.value,
    motherMode.value, pickedContent.value, pickedSource.value],
  () => { void tryAdoptCompleted(); },
);

const generate = async () => {
  const ws = await ensureWorkspace();
  const id = ws?.id;
  if (!id) return;
  if (motherMode.value === 'source') {
    if (!pickedSource.value) { notify('先选择一篇解析保存的文章'); return; }
    if (!sourceAuthorized.value) { notify('请先确认有权使用这篇解析文章'); return; }
  } else if (!pickedContent.value) { notify('先选择一篇已确认的稿件'); return; }
  // 提交瞬间快照形态/平台：之后切换平台新建任务互不影响
  const taskForm = form.value;
  const taskPlatform = platform.value;
  const key = taskKey(taskForm, taskPlatform);
  if (submittingKeys.value.includes(key) || runningTasks.value.some((t) => t.key === key)) {
    notify(`${taskLabelOf(taskForm, taskPlatform)}正在生成中，可切换形态/平台再开一个任务`);
    return;
  }
  pipelinesStore.beginSubmit(key);
  try {
    const body = {
      ...quotePayload(),
      mother_mode: motherMode.value,
      ...(motherMode.value === 'source'
        ? { source_id: pickedSource.value, source_authorized: sourceAuthorized.value }
        : { content_id: pickedContent.value }),
      requirements: requirements.value,
      ratio: constraints.value.card_ratio ?? constraints.value.cover_ratio,
      images: taskForm === 'rich_article' ? 6 : 0,
    };
    // 后端契约：POST /workspaces/:id/repurpose（无 /start 子路由）
    const res: any = await api.post(`/workspaces/${id}/repurpose`, body);
    const task = {
      key, workspace_id: id, kind: 'deep_article',
      form: taskForm, platform: taskPlatform,
      label: taskLabelOf(taskForm, taskPlatform),
      job_id: res?.job_id, output_id: res?.output_id ?? res?.id,
      content_id: motherMode.value === 'content' ? pickedContent.value : undefined,
      source_id: motherMode.value === 'source' ? pickedSource.value : undefined,
      started_at: Date.now(),
    };
    if (res?.job_id) {
      pipelinesStore.track(task); // store 后台跟踪：切页完成也通知+缓存回填
      notify(`${task.label}已开始生成，可切换页面/形态/平台继续新建`);
    } else {
      pipelinesStore.completeSync(task, res?.output ?? res);
      notify(`${task.label}已生成`);
      void tryAdoptCompleted();
    }
  } catch (e: any) {
    notify(e.message ?? '生成失败');
  } finally {
    pipelinesStore.endSubmit(key);
  }
};

/* ---------- 加载：母稿 / 适配器 / 模型 / ?output= 回开 ---------- */
const loadContents = async (id: string) => {
  try { contents.value = await api.get(`/workspaces/${id}/contents`); } catch { contents.value = []; }
  const fromWriting = String(route.query.content ?? '');
  if (fromWriting && !contents.value.some((c) => c.id === fromWriting)) {
    // 流水线带过来的母稿不在列表时拉详情补齐，别让下拉空白装没数据
    try {
      const row = await api.get(`/workspaces/${id}/contents/${fromWriting}`);
      if (row?.id) contents.value = [row, ...contents.value];
    } catch { notify('流水线母稿在当前工作台未找到，请确认工作台或返回成稿重新进入'); }
  }
  if (fromWriting && contents.value.some((c) => c.id === fromWriting)) pickedContent.value = fromWriting;
  else if (!pickedContent.value && contents.value.length) pickedContent.value = contents.value[0].id;
};
const loadArticleSources = async (id: string) => {
  try {
    const rows = await api.get<any[]>(`/workspaces/${id}/sources?platform=saved`);
    articleSources.value = (Array.isArray(rows) ? rows : []).filter(
      (s) => s.saved && s.has_fulltext && ['wechat', 'juejin', 'zhihu', 'xiaohongshu', 'other'].includes(s.platform),
    );
  } catch { articleSources.value = []; }
  const fromParse = String(route.query.source ?? '');
  if (fromParse && articleSources.value.some((s) => s.id === fromParse)) {
    motherMode.value = 'source';
    pickedSource.value = fromParse;
  } else if (!pickedSource.value && articleSources.value.length) {
    pickedSource.value = articleSources.value[0].id;
  }
};
/** 显式打开产物后消费相关缓存：同产物、或同形态平台且母稿命中的旧缓存都不许再覆盖它 */
const consumeCacheForOpened = (output: any) => {
  const openedId = String(output?.id ?? output?.output_id ?? '');
  const n = normalizePayload(output);
  const key = taskKey(n.form, n.platform);
  const ids = Object.values(pipelinesStore.completed)
    .filter((e) => (openedId && e.output_id === openedId)
      || (e.key === key && (entryMatchesMother(e)
        || (output?.source_id && e.source_id === output.source_id)
        || (output?.content_id && e.content_id === output.content_id))))
    .map((e) => e.entry_id);
  pipelinesStore.consumeCompleted(ids);
};
const loadOutput = async (id: string, explicitOutputId?: string) => {
  const outId = explicitOutputId ?? String(route.query.output ?? '');
  const contentId = String(route.query.content ?? '');
  try {
    if (outId) {
      const output = await api.get(`/workspaces/${id}/repurpose/${outId}`);
      adoptOutput(output);
      consumeCacheForOpened(output);
      return;
    }
    if (!contentId) return;
    // 只带 content 进来（流水线/刷新）时恢复该母稿最新产物，数据在库里别装消失
    const rows = await api.get<any[]>(`/workspaces/${id}/repurpose?content_id=${encodeURIComponent(contentId)}&limit=20`);
    const latest = (Array.isArray(rows) ? rows : []).find((r) => r.status === 'ready') ?? rows?.[0];
    if (latest?.id) {
      const output = await api.get(`/workspaces/${id}/repurpose/${latest.id}`);
      adoptOutput(output);
      consumeCacheForOpened(output);
    }
  } catch (e: any) {
    notify(e.message ?? '产物加载失败');
  }
};
// 已在本页时从进度中心点「查看」另一产物：只变 query 不重挂载，必须 watch 加载
watch(() => route.query.output, async (value, previous) => {
  const outId = String(value ?? '');
  if (!outId || outId === String(previous ?? '') || outId === resultId.value) return;
  const id = workspace.value?.id;
  if (!id) return;
  if (!(await flushPendingSave())) {
    notify('当前编辑保存失败，未切换产物；请先处理保存问题');
    return;
  }
  await loadOutput(id, outId);
});
const load = async () => {
  const ws = await ensureWorkspace();
  const id = ws?.id;
  if (!id) return;
  quoteWsId.value = id;
  articleType.value = normalizeArticleType(articleType.value);
  await Promise.all([
    loadAdapters(id),
    loadContents(id),
    loadArticleSources(id),
    modelsApi.load(id).catch(() => {}),
    loadWorkspaceSettings(id).catch(() => {}),
  ]);
  await loadOutput(id);
  pipelinesStore.start(id);
  void pipelinesStore.restoreRepurposeTasks();
  void tryAdoptCompleted();
  syncCart();
  await cart.refresh();
};
watch(() => workspace.value?.id, (id) => { if (id) void load(); });
onMounted(load);
</script>
