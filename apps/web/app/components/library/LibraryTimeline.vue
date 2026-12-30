<template>
  <div class="relative pl-6">
    <div class="absolute left-[7px] top-2 bottom-2 w-px bg-border" aria-hidden="true" />
    <section v-for="group in groups" :key="group.key" class="relative pb-5 last:pb-0">
      <span class="absolute -left-[23px] top-1.5 h-[9px] w-[9px] rounded-full border-2 border-primary bg-card shadow-sm" aria-hidden="true" />
      <header class="mb-2 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <h3 class="text-[15px] font-semibold leading-snug">{{ group.label }}</h3>
        <span v-if="group.sublabel" class="text-[11px] text-muted-foreground">{{ group.sublabel }}</span>
        <span class="rounded-full bg-secondary px-1.5 py-0.5 font-mono text-[10.5px] text-muted-foreground">{{ group.items.length }} 条</span>
      </header>
      <div class="grid gap-1.5">
        <article
          v-for="item in group.items"
          :key="item.id"
          class="flex items-start gap-2 rounded-lg border border-border/70 bg-background/60 px-2.5 py-2 transition-colors hover:border-ring/50 hover:bg-secondary/30"
        >
          <label class="mt-0.5 flex items-center">
            <input
              type="checkbox"
              class="h-3.5 w-3.5 accent-primary"
              :checked="selectedIds.includes(item.id)"
              :aria-label="`选择 ${item.title}`"
              @change="emit('update:selected', item.id, ($event.target as HTMLInputElement).checked)"
            />
          </label>
          <CoverImage :asset="normalizeContent(item).cover" :title="item.title" :platform="item.source" ratio="none" class="h-12 w-12 shrink-0 rounded-md" />
          <div class="min-w-0 flex-1">
            <div class="flex items-center gap-1.5">
              <Star v-if="isLibraryFavorite(item)" class="h-3 w-3 shrink-0 fill-amber-400 text-amber-400" aria-label="精选" />
              <a :href="item.url" target="_blank" rel="noreferrer" class="truncate text-[12.5px] font-medium hover:text-primary hover:underline">{{ item.title }}</a>
            </div>
            <div class="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10.5px] text-muted-foreground">
              <span class="inline-flex items-center gap-1"><span class="h-1.5 w-1.5 rounded-full" :class="sourceColor(item.source)" />{{ sourceLabel(item.source) }}</span>
              <AuthorLine :author="normalizeContent(item).author" />
              <StatsLine :content="normalizeContent(item)" />
              <span v-if="savedAtLabel(item.saved_at)" data-saved-at>{{ savedAtLabel(item.saved_at) }}</span>
              <span v-else class="font-mono">{{ formatTime(item.createdAt) }}</span>
            </div>
          </div>
          <div class="flex shrink-0 items-center gap-1">
            <Button size="sm" variant="ghost" :aria-label="isLibraryFavorite(item) ? '取消精选' : '精选'" :title="isLibraryFavorite(item) ? '取消精选' : '精选'" @click="emit('toggle-favorite', item)">
              <Star class="h-3.5 w-3.5" :class="isLibraryFavorite(item) ? 'fill-amber-400 text-amber-400' : ''" />
            </Button>
            <button
              type="button"
              class="rounded-md px-1.5 py-1 text-[11.5px] text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
              title="移出后选题池里还在，可随时再加入"
              data-remove-from-library
              @click="emit('remove-from-library', item)"
            >移出素材库</button>
            <!-- 真删除收进更多菜单 -->
            <div class="relative">
              <Button size="sm" variant="ghost" aria-label="更多操作" title="更多操作" :aria-expanded="menuOpenId === item.id" data-card-more @click.stop="menuOpenId = menuOpenId === item.id ? '' : item.id">
                <MoreHorizontal class="h-3.5 w-3.5" />
              </Button>
              <div
                v-if="menuOpenId === item.id"
                class="absolute right-0 top-full z-20 mt-1 w-40 rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-lg"
                role="menu"
                @click.stop
              >
                <button
                  type="button"
                  class="flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-[12px] text-destructive transition-colors hover:bg-destructive/10"
                  role="menuitem"
                  data-delete-material
                  @click="menuOpenId = ''; emit('remove', item)"
                ><Trash2 class="h-3.5 w-3.5" />删除素材</button>
                <p class="px-2 pb-1 text-[10.5px] leading-relaxed text-muted-foreground">删了选题池里也没了</p>
              </div>
            </div>
          </div>
        </article>
      </div>
    </section>
  </div>
</template>

<script setup lang="ts">
import { MoreHorizontal, Star, Trash2 } from 'lucide-vue-next';
import type { LibraryItem, TimelineGroup } from './shared';
import { formatTime, isLibraryFavorite, sourceColor, sourceLabel } from './shared';
import { savedAtLabel } from '~/composables/useLibrarySave';

const menuOpenId = ref('');
const closeMenu = () => { menuOpenId.value = ''; };
onMounted(() => window.addEventListener('click', closeMenu));
onBeforeUnmount(() => window.removeEventListener('click', closeMenu));
import CoverImage from '~/components/platform-content/CoverImage.vue';
import AuthorLine from '~/components/platform-content/AuthorLine.vue';
import StatsLine from '~/components/platform-content/StatsLine.vue';
import { normalizeContent } from '~/components/platform-content/types';

defineProps<{ groups: TimelineGroup[]; selectedIds: string[] }>();
const emit = defineEmits<{
  'update:selected': [id: string, checked: boolean];
  'toggle-favorite': [item: LibraryItem];
  'remove-from-library': [item: LibraryItem];
  remove: [item: LibraryItem];
}>();
</script>
