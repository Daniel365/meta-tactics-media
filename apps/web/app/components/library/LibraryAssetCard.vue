<template>
  <!-- 素材库卡 = 平台内容卡 ContentCard + 素材动作（打开/原作/删除），与选题同一形态组件 -->
  <ContentCard
    :item="item"
    :layout="layout"
    selectable
    :selected="selected"
    :favorite="Boolean(item.favorite)"
    data-library-card
    @update:selected="emit('update:selected', $event)"
    @favorite="emit('toggle-favorite', item)"
    @open="emit('open', item)"
  >
    <template #badges>
      <span class="rounded bg-black/55 px-1.5 py-0.5 text-[10px] font-medium text-white backdrop-blur-sm">{{ sourceLabel(item.source) }}</span>
    </template>
    <template #actions>
      <button
        type="button"
        class="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[11.5px] text-foreground transition-colors hover:bg-secondary"
        @click.stop="emit('open', item)"
      >
        <ExternalLink class="h-3 w-3" />打开
      </button>
      <a
        v-if="isHttp"
        :href="item.url"
        target="_blank"
        rel="noreferrer"
        class="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[11.5px] text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
        @click.stop
      >原作 ↗</a>
      <button
        type="button"
        class="ml-auto grid h-6 w-6 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-secondary hover:text-destructive"
        aria-label="删除"
        @click.stop="emit('remove', item.id)"
      >
        <Trash2 class="h-3.5 w-3.5" />
      </button>
    </template>
    <template v-if="(item as any).completeness" #footer>
      <!-- 所有平台信息不全都可手动重新补采（force，loading 改原按钮） -->
      <CompletenessHint :content="content" :loading="enriching" @enrich="manualEnrich" />
      <p v-if="enrichNote" class="mt-1 text-[11px] leading-relaxed text-amber-600" data-enrich-note>{{ enrichNote }}</p>
    </template>
  </ContentCard>
</template>

<script setup lang="ts">
import { ExternalLink, Trash2 } from 'lucide-vue-next';
import ContentCard from '~/components/platform-content/ContentCard.vue';
import CompletenessHint from '~/components/platform-content/CompletenessHint.vue';
import { normalizeContent } from '~/components/platform-content/types';
import type { LibraryItem } from './shared';
import { sourceLabel } from './shared';

const props = withDefaults(defineProps<{
  item: LibraryItem;
  selected: boolean;
  layout?: 'vertical' | 'horizontal';
}>(), { layout: 'vertical' });
const emit = defineEmits<{
  'update:selected': [boolean];
  'toggle-favorite': [LibraryItem];
  remove: [number];
  open: [LibraryItem];
  enriched: [item: any];
}>();
const isHttp = computed(() => /^https?:\/\//i.test(props.item.url ?? ''));
const content = computed(() => normalizeContent(props.item));
const api = useApi();
const enriching = ref(false);
const enrichNote = ref('');
/** 手动重新补采：所有平台统一 force，绕自动冷却/降级停手 */
const manualEnrich = async () => {
  const ws = useWorkspace().value?.id || '';
  const id = String((props.item as any)?.source_id ?? props.item?.id ?? '');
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
</script>
