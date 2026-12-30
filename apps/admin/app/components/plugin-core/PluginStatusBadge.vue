<template>
  <Badge :variant="variant" :data-plugin-state="state" class="shrink-0">
    <span :class="cn('h-1.5 w-1.5 rounded-full', dotClass)" />
    {{ PLUGIN_STATE_LABEL[state] }}
  </Badge>
</template>

<script setup lang="ts">
/** plugin-core 规范层（管理端宿主适配）：四态状态徽标，与用户端同文案同口径。 */
import { cn } from '~/lib/utils';
import { PLUGIN_STATE_LABEL, type PluginState } from './model';

const props = defineProps<{ state: PluginState }>();
const variant = computed(
  () =>
    ({
      ready: 'success',
      not_ready: 'warning',
      not_enabled: 'secondary',
      not_installed: 'outline',
    })[props.state] as 'success' | 'warning' | 'secondary' | 'outline',
);
const dotClass = computed(
  () =>
    ({
      ready: 'bg-emerald-500',
      not_ready: 'bg-amber-500',
      not_enabled: 'bg-muted-foreground',
      not_installed: 'bg-muted-foreground/50',
    })[props.state],
);
</script>
