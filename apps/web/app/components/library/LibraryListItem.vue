<template>
  <div class="grid grid-cols-[32px_minmax(0,1fr)_110px_150px_120px] items-center gap-2 border-b border-border/60 py-2 last:border-0 hover:bg-secondary/30">
    <label class="flex items-center justify-center">
      <input
        type="checkbox"
        class="h-3.5 w-3.5 accent-primary"
        :checked="selected"
        :aria-label="`选择 ${item.title}`"
        @change="emit('update:selected', ($event.target as HTMLInputElement).checked)"
      />
    </label>
    <div class="min-w-0">
      <div class="flex items-center gap-1.5">
        <Star v-if="isLibraryFavorite(item)" class="h-3 w-3 shrink-0 fill-amber-400 text-amber-400" aria-label="精选" />
        <a
          :href="item.url"
          target="_blank"
          rel="noreferrer"
          class="truncate text-[12.5px] font-medium hover:text-primary hover:underline"
          :title="item.title"
        >{{ item.title }}</a>
      </div>
      <div class="flex items-center gap-1.5">
        <a :href="item.url" target="_blank" rel="noreferrer" class="block truncate font-mono text-[10.5px] text-muted-foreground hover:text-primary">{{ item.url }}</a>
      </div>
    </div>
    <div class="flex items-center gap-1.5 text-[11.5px] text-muted-foreground">
      <span class="h-1.5 w-1.5 rounded-full" :class="sourceColor(item.source)" />
      {{ sourceLabel(item.source) }}
    </div>
    <span class="text-[11px] text-muted-foreground">{{ savedAtLabel(item.saved_at) || formatTime(item.createdAt) }}</span>
    <div class="flex items-center justify-end gap-1">
      <Button size="sm" variant="ghost" :aria-label="isLibraryFavorite(item) ? '取消精选' : '精选'" :title="isLibraryFavorite(item) ? '取消精选' : '精选'" @click="emit('toggle-favorite', item)">
        <Star class="h-3.5 w-3.5" :class="isLibraryFavorite(item) ? 'fill-amber-400 text-amber-400' : ''" />
      </Button>
      <button type="button" class="rounded-md px-1.5 py-1 text-[11.5px] text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground" data-remove-from-library @click="emit('remove-from-library', item)">移出素材库</button>
      <div class="relative">
        <Button size="sm" variant="ghost" aria-label="更多操作" title="更多操作" :aria-expanded="menuOpen" data-card-more @click.stop="menuOpen = !menuOpen">
          <MoreHorizontal class="h-3.5 w-3.5" />
        </Button>
        <div v-if="menuOpen" class="absolute right-0 top-full z-20 mt-1 w-40 rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-lg" role="menu" @click.stop>
          <button type="button" class="flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-[12px] text-destructive transition-colors hover:bg-destructive/10" role="menuitem" data-delete-material @click="menuOpen = false; emit('remove', item)"><Trash2 class="h-3.5 w-3.5" />删除素材</button>
          <p class="px-2 pb-1 text-[10.5px] leading-relaxed text-muted-foreground">删了选题池里也没了</p>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { MoreHorizontal, Star, Trash2 } from 'lucide-vue-next';
import type { LibraryItem } from './shared';
import { formatTime, isLibraryFavorite, sourceColor, sourceLabel } from './shared';
import { savedAtLabel } from '~/composables/useLibrarySave';

defineProps<{ item: LibraryItem; selected: boolean }>();
const emit = defineEmits<{
  'update:selected': [boolean];
  'toggle-favorite': [LibraryItem];
  'remove-from-library': [LibraryItem];
  remove: [LibraryItem];
}>();
const menuOpen = ref(false);
const closeMenu = () => { menuOpen.value = false; };
onMounted(() => window.addEventListener('click', closeMenu));
onBeforeUnmount(() => window.removeEventListener('click', closeMenu));
</script>
