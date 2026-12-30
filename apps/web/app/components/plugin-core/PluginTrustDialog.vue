<template>
  <Dialog
    :model-value="modelValue"
    :title="title"
    description="确认后才启用。任何一层都可以停下、收回，不绑架。"
    @update:model-value="(v: boolean) => emit('update:modelValue', v)"
  >
    <dl class="grid gap-3 text-[13px] leading-relaxed">
      <div v-for="item in items" :key="item.label" class="grid gap-0.5">
        <dt class="font-medium">{{ item.label }}</dt>
        <dd class="text-muted-foreground">{{ item.text }}</dd>
      </div>
    </dl>
    <div v-if="permissions?.length" class="mt-3 grid gap-1.5 rounded-lg border border-border bg-secondary/50 px-3 py-2.5">
      <p class="text-[12px] font-medium text-muted-foreground">它要的权限</p>
      <p v-for="p in permissions" :key="p.key" class="text-[12.5px] leading-relaxed">
        {{ p.label || p.reason || '扩展权限' }}
        <span v-if="p.label && p.reason" class="text-muted-foreground">· {{ p.reason }}</span>
      </p>
    </div>
    <p v-if="note" class="mt-3 rounded-lg border border-border bg-secondary/50 px-3 py-2 text-[12px] leading-relaxed text-muted-foreground">{{ note }}</p>
    <template #footer>
      <Button size="sm" :disabled="busy" @click="emit('update:modelValue', false)">再想想</Button>
      <Button size="sm" variant="primary" :disabled="busy" @click="emit('confirm')">
        {{ busy ? '处理中…' : confirmLabel }}
      </Button>
    </template>
  </Dialog>
</template>

<script setup lang="ts">
/** plugin-core 规范层：信任四问弹窗（读什么/存哪/谁能看/怎么删），首次启用与扩权共用。 */
import type { PluginPermissionDecl } from '~/types/plugin';

withDefaults(
  defineProps<{
    modelValue: boolean;
    title: string;
    items: Array<{ label: string; text: string }>;
    permissions?: PluginPermissionDecl[];
    note?: string;
    confirmLabel?: string;
    busy?: boolean;
  }>(),
  { confirmLabel: '我清楚了，开启', busy: false },
);
const emit = defineEmits<{ 'update:modelValue': [boolean]; confirm: [] }>();
</script>
