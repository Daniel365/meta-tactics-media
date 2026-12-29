<template>
  <SideDrawer
    :model-value="open"
    title="筛选选题"
    description="选题、内容来源、类型与平台都收在这里；列表实时更新。"
    size="md"
    storage-key="sources-filter"
    @update:model-value="emit('update:open', $event)"
  >
    <div class="grid gap-4" data-testid="filter-drawer-body">
      <!-- 顶部：激活数 + 一键清除（只操作共享 filters） -->
      <div class="flex items-center justify-between rounded-lg border border-border bg-background/50 px-3 py-2">
        <span class="text-[12px] text-muted-foreground">
          已选 <b class="font-mono text-foreground" data-testid="drawer-active-count">{{ activeCount }}</b> 项筛选条件
        </span>
        <Button size="sm" variant="ghost" class="h-7 text-[11.5px]" data-testid="clear-all" @click="emit('reset')">
          <RotateCcw class="mr-1 h-3 w-3" />清除全部
        </Button>
      </div>

      <!-- 搜索 / 三组分类 / 平台 / 时间 / 排序：与左侧栏共用同一份控件模板 -->
      <SourcesFilterControls
        :filters="filters"
        :count-by-platform="countByPlatform"
        :count-by-taxonomy="countByTaxonomy"
        @update:filters="emit('update:filters', $event)"
      />


      <!-- 已选条件回显 -->
      <section class="grid gap-1.5 rounded-lg border border-border bg-background/40 p-2.5">
        <p class="text-[10.5px] font-medium text-muted-foreground">已选条件</p>
        <div class="flex flex-wrap items-center gap-1.5">
          <button
            v-for="chip in activeChips"
            :key="chip.id"
            type="button"
            class="group inline-flex items-center gap-1 rounded-full bg-secondary px-2 py-0.5 text-[10.5px] text-foreground"
            :aria-label="`移除筛选 ${chip.label}`"
            @click="emit('remove', chip)"
          >
            {{ chip.label }}<X class="h-3 w-3 text-muted-foreground group-hover:text-foreground" />
          </button>
          <span v-if="!activeCount" class="text-[10.5px] text-muted-foreground/70">当前无附加筛选</span>
        </div>
      </section>

      <!--
        采集规则：与已保存规则一致（打开抽屉回显服务端保存值）。
        两步分开：先「立即保存采集规则」落库，再「按规则采集」按保存值采集；
        有未保存修改时采集按钮禁用，避免采的和看到的不是一套。
      -->
      <CollapsibleModule title="采集规则" description="采集关键词、排除词、发布时间范围与分平台门槛（抖音最低点赞等）">
        <div class="grid gap-2.5" data-testid="collect-rules">
          <p v-if="channel && channel.configured === false" class="rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-2 text-[11.5px] leading-relaxed text-amber-700" data-testid="collect-channel-warning">
            采集通道未配置，保存规则后也采不到数据。{{ channel.reason }}
          </p>
          <p v-else-if="channel?.reason" class="rounded-lg bg-secondary/50 px-2.5 py-2 text-[11.5px] leading-relaxed text-muted-foreground">
            {{ channel.reason }}
          </p>
          <p class="text-[11px] leading-relaxed text-muted-foreground">
            采集平台（工作台设置）：{{ platformText || '未配置' }}。门槛分平台算：抖音看点赞、小红书看点赞、公众号看阅读；每平台最多入库下方条数，按热度从高到低取。
          </p>
          <p v-if="!platformKeys.includes('douyin')" class="rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-2 text-[11.5px] leading-relaxed text-amber-700">
            当前采集平台里没有抖音，热点数据里抖音占大头——在工作台规则里把抖音加上，才能采到那部分数据。
          </p>
          <label class="grid gap-1 text-[11px] font-medium text-muted-foreground">
            采集关键词（用逗号或换行分隔，{{ keywordCount }} 个）
            <textarea
              v-model="draft.keywords"
              data-testid="collect-keywords"
              rows="2"
              class="w-full rounded-md border border-border bg-card px-2 py-1.5 text-[12.5px] text-foreground"
              placeholder="例如：AI写作, 自媒体, 口播"
            />
          </label>
          <label class="grid gap-1 text-[11px] font-medium text-muted-foreground">
            排除词（用逗号分隔，标题/作者/话题命中即剔除）
            <Input v-model="draft.exclude" data-testid="collect-exclude" class="h-8 bg-card text-[12.5px]" placeholder="例如：直播, 带货" />
          </label>
          <div class="grid grid-cols-2 gap-2">
            <label class="grid gap-1 text-[11px] font-medium text-muted-foreground">
              发布时间范围
              <select v-model.number="draft.days" data-testid="collect-days" class="h-8 rounded-md border border-border bg-card px-2 text-[12.5px] text-foreground">
                <option :value="1">近 1 天</option>
                <option :value="3">近 3 天</option>
                <option :value="7">近 7 天</option>
                <option :value="14">近 14 天</option>
                <option :value="30">近 30 天</option>
                <option :value="0">不限时间</option>
              </select>
            </label>
            <label class="grid gap-1 text-[11px] font-medium text-muted-foreground">
              抖音最低点赞
              <select v-model.number="draft.douyin_min_likes" data-testid="collect-douyin-min-likes" class="h-8 rounded-md border border-border bg-card px-2 text-[12.5px] text-foreground">
                <option :value="0">不限</option>
                <option :value="100">100 赞</option>
                <option :value="500">500 赞</option>
                <option :value="1000">1000 赞</option>
                <option :value="5000">5000 赞</option>
                <option :value="10000">10000 赞</option>
                <option v-if="![0,100,500,1000,5000,10000].includes(draft.douyin_min_likes)" :value="draft.douyin_min_likes">{{ draft.douyin_min_likes }} 赞</option>
              </select>
            </label>
            <label class="grid gap-1 text-[11px] font-medium text-muted-foreground">
              小红书最低点赞
              <Input v-model.number="draft.xiaohongshu_min_likes" type="number" min="0" step="50" data-testid="collect-xhs-min-likes" class="h-8 bg-card text-[12.5px]" />
            </label>
            <label class="grid gap-1 text-[11px] font-medium text-muted-foreground">
              公众号最低阅读
              <Input v-model.number="draft.wechat_min_reads" type="number" min="0" step="100" data-testid="collect-wechat-min-reads" class="h-8 bg-card text-[12.5px]" />
            </label>
            <label class="grid gap-1 text-[11px] font-medium text-muted-foreground">
              视频号最低点赞
              <Input v-model.number="draft.wechat_channels_min_likes" type="number" min="0" step="50" data-testid="collect-channels-min-likes" class="h-8 bg-card text-[12.5px]" />
            </label>
            <label class="grid gap-1 text-[11px] font-medium text-muted-foreground">
              每平台最多入库
              <Input v-model.number="draft.per_platform" type="number" min="1" max="50" data-testid="collect-limit" class="h-8 bg-card text-[12.5px]" />
            </label>
          </div>
          <label class="grid gap-1 text-[11px] font-medium text-muted-foreground">
            补充监控要求（人工核对说明）
            <textarea
              v-model="draft.monitor_note"
              data-testid="collect-monitor-note"
              rows="2"
              maxlength="500"
              class="w-full rounded-md border border-border bg-card px-2 py-1.5 text-[12.5px] text-foreground"
              placeholder="例如：优先低粉高赞的口播号，避开纯资讯搬运"
            />
            <span class="text-[10.5px] font-normal leading-relaxed text-muted-foreground/80">随规则保存，供后续监控与复盘参考；硬过滤只按上面的关键词/排除词/发布时间/分平台门槛执行。</span>
          </label>
          <p v-if="dirty" class="text-[11.5px] text-amber-600" data-testid="collect-dirty">有未保存的修改，先保存再采集。</p>
          <p v-else-if="rules" class="text-[11.5px] text-muted-foreground">当前显示的是已保存规则，按规则采集将按这套规则执行。</p>
          <div class="flex flex-wrap items-center gap-1.5">
            <Button size="sm" variant="outline" class="h-8 text-[12px]" :disabled="saving || collecting" data-testid="collect-save-rules" @click="emitSave">
              {{ saving ? '保存中…' : '立即保存采集规则' }}
            </Button>
            <Button size="sm" variant="dark" class="h-8 text-[12px]" :disabled="collecting || saving || dirty" data-testid="collect-rules-run" @click="emit('collect', 'rules')">
              {{ collecting ? '采集中…' : '按规则采集' }}
            </Button>
            <Button size="sm" variant="ghost" class="h-8 border border-border text-[12px]" :disabled="collecting || saving" data-testid="collect-hot" @click="emit('collect', 'hot')">
              <Zap class="mr-1 h-3 w-3" />热点采集
            </Button>
          </div>
          <p v-if="collectStatus" class="rounded-lg bg-secondary/50 px-2.5 py-2 text-[11.5px] leading-relaxed" :class="collectStatus.kind === 'error' ? 'text-destructive' : 'text-muted-foreground'" data-testid="collect-status" aria-live="polite">
            {{ collectStatus.text }}
          </p>
        </div>
      </CollapsibleModule>

      <p class="text-[10.5px] leading-relaxed text-muted-foreground/80">
        ⓘ 低粉爆款：粉丝 ≤ 1 万、点赞 ≥ 1,000 且赞粉比 ≥ 1；热度与互动口径仅在同一平台内比较。
      </p>
    </div>

    <template #footer>
      <Button variant="ghost" size="sm" @click="emit('update:open', false)">关闭</Button>
      <Button size="sm" variant="dark" @click="emit('reset')">清除全部筛选</Button>
    </template>
  </SideDrawer>
</template>

<script setup lang="ts">
import { RotateCcw, X, Zap } from 'lucide-vue-next';
import type { SourcesChip, SourcesFilterState } from '~/composables/useSourcesFilter';

type FacetKey = 'topic' | 'source' | 'kind';

interface CollectRulesDraft {
  keywords: string[];
  exclude: string[];
  days: number;
  platform_min_likes: Record<string, number>;
  platform_min_reads: Record<string, number>;
  per_platform: number;
  monitor_note: string;
}

const props = defineProps<{
  open: boolean;
  filters: SourcesFilterState;
  activeChips: SourcesChip[];
  activeCount: number;
  countByPlatform: (key: string) => number;
  countByTaxonomy: (groupKey: FacetKey, itemKey: string) => number;
  collecting?: boolean;
  saving?: boolean;
  /** 服务端已保存规则（collect/quote 或 collect/rules 返回）；抽屉回显以它为准 */
  rules?: any;
  channel?: any;
  collectStatus?: { kind: 'info' | 'error' | 'success'; text: string } | null;
}>();

const emit = defineEmits<{
  'update:open': [value: boolean];
  'update:filters': [value: SourcesFilterState];
  'remove': [chip: SourcesChip];
  'reset': [];
  'collect': [mode: 'rules' | 'hot'];
  'save-rules': [rules: CollectRulesDraft];
}>();

const splitWords = (v: string) => v.split(/[,，\n]/).map((x) => x.trim()).filter(Boolean);
const draft = reactive({
  keywords: '',
  exclude: '',
  days: 7,
  douyin_min_likes: 1000,
  xiaohongshu_min_likes: 100,
  wechat_min_reads: 1000,
  wechat_channels_min_likes: 0,
  per_platform: 10,
  monitor_note: '',
});
const savedThresholds = () => {
  const r = props.rules ?? {};
  const likes = r.platform_min_likes ?? {};
  const reads = r.platform_min_reads ?? {};
  return {
    douyin: Number(likes.douyin ?? 1000),
    xiaohongshu: Number(likes.xiaohongshu ?? 100),
    wechat_channels: Number(likes.wechat_channels ?? 0),
    wechat_reads: Number(reads.wechat ?? 1000),
  };
};

/** 把已保存规则回填进草稿；只在打开抽屉或服务端规则变化且无未保存修改时调用 */
const applySaved = () => {
  const r = props.rules;
  if (!r) return;
  draft.keywords = (r.keywords ?? []).join(', ');
  draft.exclude = (r.exclude ?? []).join(', ');
  draft.days = Number(r.days ?? 7);
  const t = savedThresholds();
  draft.douyin_min_likes = t.douyin;
  draft.xiaohongshu_min_likes = t.xiaohongshu;
  draft.wechat_channels_min_likes = t.wechat_channels;
  draft.wechat_min_reads = t.wechat_reads;
  draft.per_platform = Number(r.per_platform ?? 10);
  draft.monitor_note = String(r.monitor_note ?? '');
};
applySaved();
watch(() => props.open, (open) => { if (open) applySaved(); });
watch(() => props.rules, () => { if (!dirty.value) applySaved(); });

const keywordCount = computed(() => splitWords(draft.keywords).length);
const PLATFORM_LABELS: Record<string, string> = { douyin: '抖音', xiaohongshu: '小红书', wechat: '公众号', wechat_channels: '视频号', bilibili: 'B站', kuaishou: '快手', weibo: '微博', zhihu: '知乎', x: 'X', youtube: 'YouTube' };
const platformKeys = computed<string[]>(() => props.rules?.platforms ?? []);
const platformText = computed(() => platformKeys.value.map((k) => PLATFORM_LABELS[k] ?? k).join('、'));
const dirty = computed(() => {
  const r = props.rules;
  if (!r) return true;
  return splitWords(draft.keywords).join(',') !== (r.keywords ?? []).join(',')
    || splitWords(draft.exclude).join(',') !== (r.exclude ?? []).join(',')
    || Number(draft.days) !== Number(r.days ?? 7)
    || Number(draft.douyin_min_likes) !== savedThresholds().douyin
    || Number(draft.xiaohongshu_min_likes) !== savedThresholds().xiaohongshu
    || Number(draft.wechat_channels_min_likes) !== savedThresholds().wechat_channels
    || Number(draft.wechat_min_reads) !== savedThresholds().wechat_reads
    || Number(draft.per_platform) !== Number(r.per_platform ?? 10)
    || draft.monitor_note.trim() !== String(r.monitor_note ?? '').trim();
});

const emitSave = () => emit('save-rules', {
  keywords: splitWords(draft.keywords),
  exclude: splitWords(draft.exclude),
  days: Number(draft.days) || 0,
  platform_min_likes: {
    douyin: Math.max(0, Number(draft.douyin_min_likes) || 0),
    xiaohongshu: Math.max(0, Number(draft.xiaohongshu_min_likes) || 0),
    wechat_channels: Math.max(0, Number(draft.wechat_channels_min_likes) || 0),
  },
  platform_min_reads: { wechat: Math.max(0, Number(draft.wechat_min_reads) || 0) },
  per_platform: Math.max(1, Math.min(50, Number(draft.per_platform) || 10)),
  monitor_note: draft.monitor_note.trim(),
});
</script>
