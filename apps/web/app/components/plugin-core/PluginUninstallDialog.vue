<template>
  <Dialog
    :model-value="modelValue"
    :title="`卸载 ${name}？`"
    :description="description"
    @update:model-value="(v: boolean) => emit('update:modelValue', v)"
  >
    <template #footer>
      <Button size="sm" :disabled="busy" @click="emit('update:modelValue', false)">取消</Button>
      <Button size="sm" :disabled="busy" @click="emit('keep')">
        {{ busy ? '处理中…' : '仅停用，保留配置' }}
      </Button>
      <Button v-if="canDelete" size="sm" variant="destructive" :disabled="busy" @click="emit('purge')">
        {{ purgeLabel }}
      </Button>
    </template>
  </Dialog>
</template>

<script setup lang="ts">
/** plugin-core 规范层：卸载二选一（仅停用保留 / 停用并删除，报将删什么）。 */
withDefaults(
  defineProps<{
    modelValue: boolean;
    name: string;
    description?: string;
    canDelete?: boolean;
    purgeLabel?: string;
    busy?: boolean;
  }>(),
  {
    description: '可以只停用、保留配置与数据（随时重新开启），也可以一并删除配置与数据。',
    canDelete: true,
    purgeLabel: '停用并删除配置与数据',
    busy: false,
  },
);
const emit = defineEmits<{ 'update:modelValue': [boolean]; keep: []; purge: [] }>();
</script>
