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
            <Badge v-if="item.builtin" tone="outline" class="font-mono">提供方插件 · 需自行安装</Badge>
            <Badge v-if="item.upgradable" tone="accent" class="font-mono">有新版</Badge>
          </div>
          <p class="mt-0.5 line-clamp-2 text-[12px] leading-relaxed text-muted-foreground @[520px]:truncate" :title="item.description">
            {{ item.description || '无描述' }}
          </p>
        </div>
      </div>
      <Badge :tone="item.installed ? 'success' : 'muted'" class="shrink-0 font-mono" title="指 manifest 已接入生态，不代表插件本体已装到你的本机/浏览器；本体连接状态在插件中心真实检测">
        {{ item.installed ? (item.installedVersion ? `已接入 v${item.installedVersion}` : '已接入') : '未接入' }}
      </Badge>
    </div>

    <!-- 下：版本 + 关键词 + 操作 -->
    <div class="flex min-w-0 flex-col items-stretch gap-2 @[520px]:flex-row @[520px]:items-end @[520px]:justify-between">
      <div class="flex min-w-0 flex-wrap items-center gap-1">
        <Badge tone="outline" class="shrink-0 font-mono">v{{ item.version || '0.0.0' }}</Badge>
        <Badge v-for="cap in item.capabilities ?? []" :key="cap" tone="outline" class="max-w-full truncate font-mono">{{ cap }}</Badge>
      </div>
      <div class="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
        <!-- 系统不代装/代升级/代卸载：安装入口只给引导，用户自行安装插件本体后回连 -->
        <Button size="sm" variant="secondary" :disabled="busy" @click="emit('install', item)">
          自行安装引导
        </Button>
        <Button v-if="item.installed" size="sm" variant="ghost" @click="emit('open-detail', item.id)">详情 →</Button>
      </div>
    </div>
    <p class="text-[11px] text-muted-foreground">
      作者/提供方：{{ item.provider ?? item.author ?? '未知' }}<span v-if="item.author && item.provider">（署名 {{ item.author }}）</span>
      · 开放安装，任何人可自行安装使用
    </p>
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
