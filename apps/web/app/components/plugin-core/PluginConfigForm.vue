<template>
  <div class="grid gap-3" data-plugin-config-form>
    <PluginSettingsForm
      v-if="basicFields.length"
      :model-value="draft"
      :schema="basicFields"
      :disabled="disabled || saving"
      layout="stack"
      @update:model-value="onDraft"
      @validity="(v: boolean) => (basicError = v)"
    />
    <details v-if="advancedFields.length" class="group rounded-lg border border-border/70 bg-background/40">
      <summary class="cursor-pointer px-3 py-2 text-[12.5px] font-medium text-muted-foreground transition-colors hover:text-foreground">
        高级设置（{{ advancedFields.length }} 项，平时不用看）
      </summary>
      <div class="border-t border-border/60 px-3 py-3">
        <PluginSettingsForm
          :model-value="draft"
          :schema="advancedFields"
          :disabled="disabled || saving"
          layout="stack"
          @update:model-value="onDraft"
          @validity="(v: boolean) => (advancedError = v)"
        />
      </div>
    </details>
    <p v-if="basicOverflow" class="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[12px] text-amber-700 dark:text-amber-400">
      常用配置超过 5 项，超出的已收进高级折叠；作者应把低频字段挪到 advanced（规范 basic≤5）。
    </p>
    <div v-if="serverErrors?.length" class="grid gap-1 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-[12px] text-destructive" data-server-errors>
      <p v-for="(e, i) in serverErrors" :key="i">{{ e.message }}</p>
      <p class="text-destructive/80">服务端校验未通过，输入已保留，改完再保存。</p>
    </div>
    <p v-if="!schema.length" class="text-[12.5px] text-muted-foreground">这个插件没有需要填的配置。</p>
    <div v-if="schema.length" class="flex flex-wrap items-center gap-2">
      <span v-if="dirty" class="inline-flex items-center gap-1 text-[12px] font-medium text-amber-700 dark:text-amber-400" data-unsaved>
        <span class="h-1.5 w-1.5 rounded-full bg-amber-500" />未保存，改动还没有生效
      </span>
      <span v-else class="text-[12px] text-muted-foreground">表单改完点保存生效</span>
      <span class="ml-auto flex gap-2">
        <Button v-if="dirty" size="sm" :disabled="saving" @click="discard">放弃改动</Button>
        <Button size="sm" variant="primary" :disabled="disabled || saving || hasError || !dirty" @click="emit('save', { ...draft })">
          {{ saving ? '保存中…' : '保存配置' }}
        </Button>
      </span>
    </div>
  </div>
</template>

<script setup lang="ts">
/**
 * plugin-core 规范层：config_schema 渲染（规范 §4.2/§4.4）。
 * basic 组默认展开且 ≤5 项（超出的自动进高级折叠，不让第一屏堆满）；
 * 表单保存语义：未保存标记 + 保存按钮，与授权开关的即时生效严格区分。
 * 字段渲染复用宿主 PluginSettingsForm（抽包时随包走）。
 */
import type { PluginSetting } from '~/types/plugin';

const props = withDefaults(
  defineProps<{
    schema: PluginSetting[];
    modelValue: Record<string, any>;
    disabled?: boolean;
    saving?: boolean;
    serverErrors?: Array<{ key: string; message: string }>;
  }>(),
  { disabled: false, saving: false, serverErrors: () => [] },
);
const emit = defineEmits<{
  'update:modelValue': [Record<string, any>];
  save: [Record<string, any>];
  dirty: [boolean];
}>();

const visible = (s: PluginSetting, draft: Record<string, any>) => {
  const vw = s.visible_when;
  if (!vw) return true;
  if (typeof vw === 'string') return !!draft[vw];
  if (Array.isArray((vw as any).in)) return (vw as any).in.includes(draft[vw.key]);
  if ((vw as any).truthy !== undefined) return !!draft[vw.key] === !!(vw as any).truthy;
  return draft[vw.key] === vw.equals;
};

const draft = ref<Record<string, any>>({ ...props.modelValue });
watch(
  () => props.modelValue,
  (v) => {
    // 宿主保存后回写新值时同步；编辑中不覆盖（值相同才同步由 dirty 判断兜底）
    if (JSON.stringify(v) !== JSON.stringify(draft.value) && !dirty.value) draft.value = { ...v };
  },
  { deep: true },
);

const fields = computed(() => (props.schema ?? []).filter((s) => s && s.key && visible(s, draft.value)));
const basicFields = computed(() => {
  const basic = fields.value.filter((s) => s.group !== 'advanced');
  return basic.slice(0, 5);
});
const advancedFields = computed(() => {
  const basic = fields.value.filter((s) => s.group !== 'advanced');
  return [...basic.slice(5), ...fields.value.filter((s) => s.group === 'advanced')];
});

const basicOverflow = computed(() => fields.value.filter((x) => x.group !== 'advanced').length > 5);
const dirty = computed(() => JSON.stringify(draft.value) !== JSON.stringify(props.modelValue));
watch(dirty, (v) => emit('dirty', v), { immediate: true });

const basicError = ref(false);
const advancedError = ref(false);
const hasError = computed(() => basicError.value || advancedError.value);

const onDraft = (v: Record<string, any>) => {
  draft.value = { ...draft.value, ...v };
  emit('update:modelValue', { ...draft.value });
};
const onBeforeUnload = (e: BeforeUnloadEvent) => { if (dirty.value) e.preventDefault(); };
onMounted(() => window.addEventListener('beforeunload', onBeforeUnload));
onBeforeUnmount(() => window.removeEventListener('beforeunload', onBeforeUnload));
const discard = () => {
  draft.value = { ...props.modelValue };
  emit('update:modelValue', { ...draft.value });
};
</script>
