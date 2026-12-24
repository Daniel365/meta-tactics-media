<template>
  <article class="@container grid min-w-0 gap-2.5 rounded-[12px] border border-border bg-card p-3.5">
    <!-- 上：左 name + 一行 description，右 开关。min-w-0 必须有：grid item 的 auto 最小宽度会被 nowrap 文本撑开 -->
    <div class="flex min-w-0 items-start justify-between gap-3">
      <div class="flex min-w-0 flex-1 items-start gap-2.5">
        <div class="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-secondary text-[15px]">
          <component :is="iconComponent" v-if="iconComponent" class="h-4 w-4" />
          <span v-else>{{ (plugin.name || plugin.id).slice(0, 1).toUpperCase() }}</span>
        </div>
        <div class="min-w-0 flex-1">
          <h3 class="truncate text-[13.5px] font-semibold">{{ plugin.name || plugin.id }}</h3>
          <!-- 窄卡片给两行（nowrap 会撑出最小宽度），宽卡片收成一行，省垂直空间 -->
          <p class="mt-0.5 line-clamp-2 text-[12px] leading-relaxed text-muted-foreground @[520px]:truncate" :title="plugin.description">
            {{ plugin.description || '无描述' }}
          </p>
          <p class="mt-0.5 text-[11px] text-muted-foreground">
            作者/提供方：{{ plugin.provider ?? plugin.author ?? '未知' }}<span v-if="plugin.author && plugin.provider">（署名 {{ plugin.author }}）</span>
          </p>
        </div>
      </div>

      <div class="flex shrink-0 items-center gap-2">
        <Badge v-if="mode === 'market' && plugin.enabled" tone="success" class="font-mono">已接入</Badge>
        <button
          type="button"
          role="switch"
          :aria-checked="plugin.enabled"
          :aria-label="plugin.enabled ? '关闭插件接入' : '开启插件接入'"
          :title="plugin.enabled ? '接入已开启（插件本体由你自行安装）' : '接入已关闭'"
          :disabled="busy"
          class="relative h-5 w-9 shrink-0 rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-60"
          :class="plugin.enabled ? 'bg-primary' : 'bg-secondary'"
          @click="emit('toggle', plugin.id, !plugin.enabled)"
        >
          <span
            class="absolute top-0.5 h-4 w-4 rounded-full bg-background shadow transition-all"
            :class="plugin.enabled ? 'left-[18px]' : 'left-0.5'"
          />
        </button>
      </div>
    </div>

    <!-- 下：胶囊 + 操作。窄卡片上下堆叠（按钮右对齐换行），宽卡片同行两端对齐 -->
    <div class="flex min-w-0 flex-col items-stretch gap-2 @[520px]:flex-row @[520px]:items-end @[520px]:justify-between">
      <div class="flex min-w-0 flex-wrap items-center gap-1">
        <Badge tone="outline" class="shrink-0 font-mono">v{{ plugin.version || '0.0.0' }}</Badge>
        <Badge v-for="cap in plugin.capabilities ?? []" :key="cap" tone="outline" class="max-w-full truncate font-mono">{{ cap }}</Badge>
      </div>
      <div class="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
        <Button
          v-if="hasSettings"
          size="sm"
          variant="ghost"
          :disabled="busy"
          @click="showSettings = !showSettings"
        >
          {{ showSettings ? '收起' : '配置' }}
        </Button>
        <Button v-if="mode === 'market'" size="sm" variant="secondary" :disabled="busy || plugin.enabled" @click="emit('toggle', plugin.id, true)">
          开启接入
        </Button>
        <Button v-if="!hideDetail" size="sm" variant="default" @click="emit('open-detail', plugin.id)">详情 →</Button>
      </div>
    </div>

    <!-- 就地展开配置：唯一实现是 PluginSettingsForm，卡片里不再手写 v-for 表单 -->
    <div
      v-if="showSettings && hasSettings"
      class="mt-0.5 grid gap-2.5 rounded-lg border border-border/70 bg-background/40 p-3"
    >
      <PluginSettingsForm
        v-model="draft"
        :schema="(plugin.settings ?? []) as PluginSetting[]"
        :disabled="busy"
        layout="stack"
        @validity="hasError = $event"
      />
      <div class="flex items-center justify-end gap-2">
        <span v-if="!hasError" class="text-[11.5px] text-muted-foreground">保存后立即生效</span>
        <Button size="sm" variant="primary" :disabled="busy || hasError" @click="save">保存配置</Button>
      </div>
    </div>
  </article>
</template>

<script setup lang="ts">
import { CheckCircle2, Cpu, PlugZap, Puzzle, Radio, Send, Wrench } from 'lucide-vue-next';
import type { PluginItem, PluginSetting } from '~/types/plugin';

const props = withDefaults(
  defineProps<{ plugin: PluginItem; busy?: boolean; mode?: 'installed' | 'market'; /** 已在插件详情页内时隐藏「详情」按钮（点了也是原地） */ hideDetail?: boolean }>(),
  {
    busy: false,
    mode: 'installed',
    hideDetail: false,
  },
);
const emit = defineEmits<{
  'toggle': [id: string, enabled: boolean];
  'uninstall': [id: string];
  /** 按 manifest schema 保存（后端 POST /plugins/:id/settings 做校验） */
  'save-settings': [id: string, settings: Record<string, any>];
  'open-detail': [id: string];
}>();

const iconMap: Record<string, any> = {
  'local-agent-bridge': Radio,
  'multipost-publisher': Send,
  'check-circle': CheckCircle2,
  cpu: Cpu,
  plug: PlugZap,
  wrench: Wrench,
  puzzle: Puzzle,
};
const iconComponent = computed(() => {
  const key = (props.plugin.icon || props.plugin.id).toLowerCase().replace(/[^a-z-]/g, '');
  return iconMap[key] ?? iconMap[key.replace(/s$/, '')] ?? null;
});

const hasSettings = computed(() => (props.plugin.settings?.length ?? 0) > 0);
const showSettings = ref(false);
const hasError = ref(false);

/** 受控副本：由 PluginSettingsForm 的 update:modelValue 回写，卡片只负责保存 */
const draft = ref<Record<string, any>>({});
const syncDraft = () => {
  const next: Record<string, any> = {};
  for (const s of props.plugin.settings ?? []) {
    const raw = props.plugin.config?.[s.key];
    next[s.key] = raw === undefined || raw === null ? (s.default ?? '') : raw;
  }
  draft.value = next;
};
watch(() => [props.plugin.id, props.plugin.config] as const, syncDraft, { immediate: true, deep: true });

const save = () => emit('save-settings', props.plugin.id, { ...draft.value });
</script>
