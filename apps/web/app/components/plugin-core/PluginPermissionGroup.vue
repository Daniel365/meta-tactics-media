<template>
  <div class="grid gap-2 rounded-lg border border-border/70 bg-background/40 p-3" data-plugin-permissions>
    <p class="flex flex-wrap items-center gap-2 text-[12px] font-medium text-muted-foreground">
      授权
      <span class="font-normal">拨动即时生效，不用再点保存</span>
      <Loader2 v-if="busyKey" class="size-3.5 animate-spin" />
    </p>
    <div v-for="item in items" :key="item.key" class="flex items-center justify-between gap-3">
      <span class="grid min-w-0 gap-0.5">
        <span class="text-[12.5px]">{{ item.label }}</span>
        <span v-if="item.hint" class="text-[11px] leading-relaxed text-muted-foreground">{{ item.hint }}</span>
      </span>
      <Switch
        size="sm"
        :model-value="!!modelValue[item.key]"
        :disabled="disabled || busyKey === item.key"
        :label="item.label"
        @update:model-value="(v: boolean) => emit('toggle', item.key, v)"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
/**
 * plugin-core 规范层：授权开关组。保存语义=即时生效（规范 §4.4）：
 * 拨动即 emit toggle，宿主落库后 toast；失败由宿主回滚 modelValue。
 */
import { Loader2 } from 'lucide-vue-next';

export interface PluginPermissionItem {
  key: string;
  label: string;
  hint?: string;
}
withDefaults(
  defineProps<{
    items: PluginPermissionItem[];
    modelValue: Record<string, boolean>;
    disabled?: boolean;
    busyKey?: string;
  }>(),
  { disabled: false, busyKey: '' },
);
const emit = defineEmits<{ toggle: [key: string, value: boolean] }>();
</script>
