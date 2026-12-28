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
  </ContentCard>
</template>

<script setup lang="ts">
import { ExternalLink, Trash2 } from 'lucide-vue-next';
import ContentCard from '~/components/platform-content/ContentCard.vue';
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
}>();
const isHttp = computed(() => /^https?:\/\//i.test(props.item.url ?? ''));
</script>
