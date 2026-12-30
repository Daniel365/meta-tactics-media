<template>
  <!-- 选题卡 = 平台内容卡 ContentCard + 雷达插槽（低粉徽标/⋯/加入素材库/完整度与手动重新补采）。 -->
  <ContentCard
    :item="item"
    selectable
    :selected="checked"
    data-source-card
    :data-source-id="item.id"
    @update:selected="emit('batch', item)"
    @open="emit('open')"
  >
    <template #badges>
      <span class="rounded bg-black/55 px-1.5 py-0.5 text-[10px] font-medium text-white backdrop-blur-sm">{{ platformLabel }}</span>
      <span v-if="lowFans" class="rounded bg-orange-500/95 px-1.5 py-0.5 text-[10px] font-semibold text-white">低粉爆款</span>
    </template>
    <template #actions>
      <span v-if="ratio !== null" class="flex items-baseline gap-1 text-amber-600" title="赞粉比：点赞 ÷ 粉丝">
        <span class="text-[11px] font-medium leading-none tabular-nums">{{ ratio.toFixed(2) }}</span>
        <span class="text-[10px] leading-none">赞粉比</span>
      </span>
      <!-- 选题卡一键加入对标（§6）：作者旁入口，loading 改原按钮；同步不支持的平台后端明示 -->
      <button
        v-if="authorName"
        type="button"
        class="rounded-full border border-border px-1.5 py-0.5 text-[10px] leading-none text-muted-foreground transition-colors hover:border-primary hover:text-primary disabled:opacity-50"
        :disabled="benchmarking || benchmarked"
        :title="benchmarked ? '已在对标监控里' : `把作者「${authorName}」加入对标监控`"
        data-add-benchmark
        @click.stop="addBenchmark"
      >{{ benchmarked ? '✓ 已对标' : benchmarking ? '加入中…' : '＋对标' }}</button>
    </template>
    <template #actions-right>
      <IconButton aria-label="更多操作" title="更多操作" data-card-more @click="emit('action', { kind: 'angles', item })">
        <MoreHorizontal />
      </IconButton>
    </template>
    <template #footer>
      <!-- 加入素材库是明确按钮态（不再用星标猜语义）：未加入描边、已加入实心打勾，一眼可辨；
           点击幂等设定，loading 改原按钮，已加入再点是移出 -->
      <button
        type="button"
        :aria-pressed="Boolean(item.saved)"
        :title="item.saved ? '已在素材库，点击移出（选题池里还在）' : '把这条挑进素材库'"
        :disabled="saving"
        :class="cn(
          'flex h-7 w-full items-center justify-center gap-1 rounded-lg border text-[12px] font-medium transition-colors disabled:opacity-60',
          item.saved
            ? 'border-primary bg-primary text-primary-foreground hover:bg-primary/90'
            : 'border-border bg-background text-foreground hover:border-primary hover:text-primary',
        )"
        data-save-to-library
        @click.stop="emit('save', item)"
      >
        <Check v-if="item.saved && !saving" class="h-3.5 w-3.5" />
        <Plus v-else-if="!saving" class="h-3.5 w-3.5" />
        {{ saving ? (item.saved ? '移出中…' : '加入中…') : item.saved ? '已加入素材库' : '加入素材库' }}
      </button>
      <!-- 所有平台信息不全都可手动重新补采（force 绕自动冷却，loading 改原按钮） -->
      <CompletenessHint :content="content" :loading="enriching" @enrich="manualEnrich" />
      <p v-if="enrichNote" class="mt-1 text-[11px] leading-relaxed text-amber-600" data-enrich-note>{{ enrichNote }}</p>
    </template>
  </ContentCard>
</template>

<script setup lang="ts">
import { Check, MoreHorizontal, Plus } from 'lucide-vue-next';
import { cn } from '~/lib/utils';
import IconButton from '~/components/ui/IconButton.vue';
import ContentCard from '~/components/platform-content/ContentCard.vue';
import CompletenessHint from '~/components/platform-content/CompletenessHint.vue';
import { normalizeContent } from '~/components/platform-content/types';

export type SourceActionKind = 'angles' | 'copy' | 'fulltext' | 'data';

const props = defineProps<{
  item: any;
  checked?: boolean;
  platformLabel: string;
  /** 加入/移出素材库请求在飞：原按钮 loading，防连点 */
  saving?: boolean;
}>();

const emit = defineEmits<{
  open: [];
  extract: [item: any];
  save: [item: any];
  batch: [item: any];
  action: [payload: { kind: SourceActionKind; item: any }];
  enriched: [item: any];
}>();

const api = useApi();
const enriching = ref(false);
const enrichNote = ref('');
const content = computed(() => normalizeContent(props.item));
/** 手动重新补采：所有平台统一 force，绕自动冷却/降级停手；结果回父级合并进列表 */
const manualEnrich = async () => {
  const ws = useWorkspace().value?.id || '';
  const id = String(props.item?.source_id ?? props.item?.id ?? '');
  if (!ws || !id || enriching.value) return;
  enriching.value = true;
  enrichNote.value = '';
  try {
    const res = await api.post(`/workspaces/${encodeURIComponent(ws)}/sources/${encodeURIComponent(id)}/enrich`, { force: true });
    if (res?.enrich_note) enrichNote.value = res.enrich_note;
    emit('enriched', res);
  } catch (e: any) {
    enrichNote.value = e?.message ?? '补采失败，稍后再试';
  } finally {
    enriching.value = false;
  }
};
const ratio = computed(() => props.item?.data_analysis?.ratio ?? null);
const authorName = computed(() => content.value.author.nickname ?? '');
const benchmarking = ref(false);
const benchmarked = ref(false);
/** 一键加入对标：带 platform/author_id 落监控表；小红书 hex id 可真同步，其余明示暂不支持 */
const addBenchmark = async () => {
  const ws = useWorkspace().value?.id || '';
  if (!ws || benchmarking.value || benchmarked.value) return;
  benchmarking.value = true;
  try {
    const res: any = await api.post(`/workspaces/${encodeURIComponent(ws)}/benchmark/account-monitors/follow`, {
      platform: content.value.platform,
      author_id: content.value.author.id ?? '',
      name: authorName.value,
      followers: content.value.author.follower_count ?? 0,
      note: `source_card:${content.value.platform}`,
    });
    benchmarked.value = true;
    notify(res?.sync_supported
      ? `已加入对标并开始同步：${authorName.value}`
      : `已加入对标：${authorName.value}（${res?.sync_note ?? '暂不支持自动采集新作'}）`);
  } catch (e: any) {
    notify(e?.message ?? '加入对标失败');
  } finally {
    benchmarking.value = false;
  }
};
const lowFans = computed(() => Boolean(props.item?.low_fans || props.item?.selection_eligibility?.low_fans));
</script>
