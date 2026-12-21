<template>
  <article class="@container grid min-w-0 gap-2.5 rounded-[12px] border border-border bg-card p-3.5">
    <!-- 上：左 name + description，右状态胶囊 -->
    <div class="flex min-w-0 items-start justify-between gap-3">
      <div class="flex min-w-0 flex-1 items-start gap-2.5">
        <div class="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-secondary text-[15px]">
          <component :is="iconComponent" v-if="iconComponent" class="h-4 w-4" />
          <span v-else>{{ (item.name || item.id).slice(0, 1).toUpperCase() }}</span>
        </div>
        <div class="min-w-0 flex-1">
          <div class="flex min-w-0 flex-wrap items-center gap-1.5">
            <h3 class="truncate text-[13.5px] font-semibold">{{ item.name || item.id }}</h3>
            <Badge v-if="item.builtin" tone="outline" class="font-mono">内置</Badge>
            <Badge v-if="item.upgradable" tone="accent" class="font-mono">可升级</Badge>
          </div>
          <p class="mt-0.5 line-clamp-2 text-[12px] leading-relaxed text-muted-foreground @[520px]:truncate" :title="item.description">
            {{ item.description || '无描述' }}
          </p>
        </div>
      </div>
      <Badge :tone="item.installed ? 'success' : 'muted'" class="shrink-0 font-mono">
        {{ item.installed ? (item.installedVersion ? `已装 v${item.installedVersion}` : '已装') : '未安装' }}
      </Badge>
    </div>

    <!-- 下：版本 + 关键词 + 操作 -->
    <div class="flex min-w-0 flex-col items-stretch gap-2 @[520px]:flex-row @[520px]:items-end @[520px]:justify-between">
      <div class="flex min-w-0 flex-wrap items-center gap-1">
        <Badge tone="outline" class="shrink-0 font-mono">v{{ item.version || '0.0.0' }}</Badge>
        <Badge v-for="cap in item.capabilities ?? []" :key="cap" tone="outline" class="max-w-full truncate font-mono">{{ cap }}</Badge>
      </div>
      <div class="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
        <Button v-if="!item.installed && item.repo" size="sm" variant="secondary" :disabled="busy" @click="emit('install', item)">
          安装
        </Button>
        <Button v-if="item.upgradable" size="sm" variant="primary" :disabled="busy" @click="emit('upgrade', item)">
          升级
        </Button>
        <Button v-if="item.installed && item.repo" size="sm" variant="ghost" :disabled="busy" @click="emit('uninstall', item)">
          卸载
        </Button>
        <Button v-if="item.installed" size="sm" variant="ghost" @click="emit('open-detail', item.id)">详情 →</Button>
      </div>
    </div>
    <p v-if="item.repo" class="truncate font-mono text-[10.5px] text-muted-foreground/80" :title="item.repo">{{ item.repo }}</p>
  </article>
</template>

<script setup lang="ts">
import { Bot, PlugZap, Puzzle, Radio, Send, Wrench } from 'lucide-vue-next';
import type { PluginMarketItem } from '~/types/plugin';

const props = withDefaults(defineProps<{ item: PluginMarketItem; busy?: boolean }>(), { busy: false });
const emit = defineEmits<{
  'install': [item: PluginMarketItem];
  'upgrade': [item: PluginMarketItem];
  'uninstall': [item: PluginMarketItem];
  'open-detail': [id: string];
}>();

const iconMap: Record<string, any> = {
  'local-agent-bridge': Radio,
  bot: Bot,
  'multipost-publisher': Send,
  radio: Radio,
  plug: PlugZap,
  wrench: Wrench,
  puzzle: Puzzle,
};
const iconComponent = computed(() => {
  const key = (props.item.icon || props.item.id).toLowerCase().replace(/[^a-z-]/g, '');
  return iconMap[key] ?? iconMap[key.replace(/s$/, '')] ?? null;
});
</script>
