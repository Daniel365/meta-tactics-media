<template>
  <!-- 作者行：头像（无则首字牌）+ 昵称 + 粉丝，缺失明示不占位 @ -->
  <span class="flex min-w-0 items-center gap-1.5" data-author-line>
    <span class="grid h-5 w-5 shrink-0 place-items-center overflow-hidden rounded-full bg-secondary text-[10px] font-semibold text-muted-foreground">
      <img
        v-if="author.avatar_url && !avatarFailed"
        :src="author.avatar_url"
        :alt="author.nickname ?? ''"
        class="h-full w-full object-cover"
        loading="lazy"
        referrerpolicy="no-referrer"
        @error="avatarFailed = true"
      />
      <span v-else aria-hidden="true">{{ initial }}</span>
    </span>
    <span class="truncate" :class="dark ? 'text-white/85' : 'text-foreground/75'">{{ author.nickname || '作者未取得' }}</span>
    <BadgeCheck v-if="author.verified" class="h-3.5 w-3.5 shrink-0 text-primary" aria-label="已认证" />
    <span v-if="showFans" class="shrink-0 tabular-nums" :class="dark ? 'text-white/50' : 'text-muted-foreground'">
      粉丝 {{ fmtStat(author.follower_count) }}
    </span>
  </span>
</template>

<script setup lang="ts">
import { BadgeCheck } from 'lucide-vue-next';
import { fmtStat, type PlatformContent } from './types';

const props = withDefaults(defineProps<{
  author: PlatformContent['author'];
  showFans?: boolean;
  dark?: boolean;
}>(), { showFans: false, dark: false });

const avatarFailed = ref(false);
watch(() => props.author.avatar_url, () => { avatarFailed.value = false; });
const initial = computed(() => String(props.author.nickname ?? '').trim().charAt(0) || '作');
</script>
