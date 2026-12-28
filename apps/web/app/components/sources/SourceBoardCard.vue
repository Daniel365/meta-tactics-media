<template>
  <!-- 选题卡 = 平台内容卡 ContentCard + 雷达插槽（低粉徽标/⋯/完整度与手动重新补采）。 -->
  <ContentCard
    :item="item"
    selectable
    :selected="checked"
    :favorite="Boolean(item.saved)"
    data-source-card
    :data-source-id="item.id"
    @update:selected="emit('batch', item)"
    @favorite="emit('save', item)"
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
      <button
        type="button"
        class="ml-auto grid h-6 w-6 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
        aria-label="更多操作"
        data-card-more
        @click="emit('action', { kind: 'angles', item })"
      >
        <MoreHorizontal class="h-4 w-4" />
      </button>
    </template>
    <template #footer>
      <!-- 所有平台信息不全都可手动重新补采（force 绕自动冷却，loading 改原按钮） -->
      <CompletenessHint :content="content" :loading="enriching" @enrich="manualEnrich" />
      <p v-if="enrichNote" class="mt-1 text-[11px] leading-relaxed text-amber-600" data-enrich-note>{{ enrichNote }}</p>
    </template>
  </ContentCard>
</template>

<script setup lang="ts">
import { MoreHorizontal } from 'lucide-vue-next';
import ContentCard from '~/components/platform-content/ContentCard.vue';
import CompletenessHint from '~/components/platform-content/CompletenessHint.vue';
import { normalizeContent } from '~/components/platform-content/types';

export type SourceActionKind = 'angles' | 'copy' | 'fulltext' | 'data';

const props = defineProps<{
  item: any;
  checked?: boolean;
  platformLabel: string;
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
const lowFans = computed(() => Boolean(props.item?.low_fans || props.item?.selection_eligibility?.low_fans));
</script>
