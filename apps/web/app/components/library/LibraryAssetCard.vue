<template>
  <!-- 素材库卡 = 平台内容卡 ContentCard + 素材动作（打开/原作/移出素材库，星标=精选，真删除在更多菜单），与选题同一形态组件 -->
  <ContentCard
    :item="item"
    :layout="layout"
    selectable
    :selected="selected"
    :favorite="isLibraryFavorite(item)"
    favorite-label="精选"
    data-library-card
    @update:selected="emit('update:selected', $event)"
    @favorite="emit('toggle-favorite', item)"
    @open="emit('open', item)"
  >
    <template #badges>
      <span class="rounded-full bg-background/85 px-1.5 py-0.5 text-[10px] font-medium leading-[14px] text-foreground/80 ring-1 ring-border/60 backdrop-blur-sm">{{ sourceLabel(item.source) }}</span>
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
      <!-- 移出只是不再收录（只改标记不删行），选题池里还在 -->
      <button
        type="button"
        class="rounded-md px-1.5 py-1 text-[11.5px] text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
        title="移出后选题池里还在，可随时再加入"
        data-remove-from-library
        @click.stop="emit('remove-from-library', item)"
      >移出素材库</button>
    </template>
    <template #actions-right>
      <!-- 真删除收进更多菜单：删了选题池里也没了，不与移出混在一个图标上 -->
      <div class="relative">
        <IconButton aria-label="更多操作" title="更多操作" :aria-expanded="menuOpen" data-card-more @click.stop="menuOpen = !menuOpen">
          <MoreHorizontal />
        </IconButton>
        <div
          v-if="menuOpen"
          class="absolute bottom-full right-0 z-20 mb-1 w-40 rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-lg"
          role="menu"
          @click.stop
        >
          <button
            type="button"
            class="flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-[12px] text-destructive transition-colors hover:bg-destructive/10"
            role="menuitem"
            data-delete-material
            @click="menuOpen = false; emit('remove', item)"
          ><Trash2 class="h-3.5 w-3.5" />删除素材</button>
          <p class="px-2 pb-1 text-[10.5px] leading-relaxed text-muted-foreground">删了选题池里也没了</p>
        </div>
      </div>
    </template>
    <template v-if="savedLabel || (item as any).completeness" #footer>
      <p v-if="savedLabel" class="text-[10.5px] leading-none text-muted-foreground/80" data-saved-at>{{ savedLabel }}</p>
      <template v-if="(item as any).completeness">
        <!-- 所有平台信息不全都可手动重新补采（force，loading 改原按钮） -->
        <CompletenessHint :content="content" :loading="enriching" @enrich="manualEnrich" />
        <p v-if="enrichNote" class="mt-1 text-[11px] leading-relaxed text-amber-600" data-enrich-note>{{ enrichNote }}</p>
      </template>
    </template>
  </ContentCard>
</template>

<script setup lang="ts">
import { ExternalLink, MoreHorizontal, Trash2 } from 'lucide-vue-next';
import IconButton from '~/components/ui/IconButton.vue';
import ContentCard from '~/components/platform-content/ContentCard.vue';
import CompletenessHint from '~/components/platform-content/CompletenessHint.vue';
import { normalizeContent } from '~/components/platform-content/types';
import { savedAtLabel } from '~/composables/useLibrarySave';
import type { LibraryItem } from './shared';
import { isLibraryFavorite, sourceLabel } from './shared';

const props = withDefaults(defineProps<{
  item: LibraryItem;
  selected: boolean;
  layout?: 'vertical' | 'horizontal';
}>(), { layout: 'vertical' });
const emit = defineEmits<{
  'update:selected': [boolean];
  'toggle-favorite': [LibraryItem];
  /** 移出素材库：只改标记不删行 */
  'remove-from-library': [LibraryItem];
  /** 真删除：父层二次确认后删行 */
  remove: [LibraryItem];
  open: [LibraryItem];
  enriched: [item: any];
}>();
const menuOpen = ref(false);
const closeMenu = () => { menuOpen.value = false; };
onMounted(() => window.addEventListener('click', closeMenu));
onBeforeUnmount(() => window.removeEventListener('click', closeMenu));
const savedLabel = computed(() => savedAtLabel(props.item.saved_at));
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
