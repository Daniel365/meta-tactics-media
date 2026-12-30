<template>
  <span
    :class="cn('inline-flex shrink-0 items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-medium', toneClass)"
    :data-plugin-state="state"
  >
    <span :class="cn('h-1.5 w-1.5 rounded-full', dotClass)" />
    {{ PLUGIN_STATE_LABEL[state] }}
  </span>
</template>

<script setup lang="ts">
/** plugin-core 规范层：四态状态徽标（未安装/未启用/未就绪/就绪），全站一口径。 */
import { cn } from '~/lib/utils';
import type { PluginState } from '~/types/plugin';
import { PLUGIN_STATE_LABEL } from '~/types/plugin';

const props = defineProps<{ state: PluginState }>();
const toneClass = computed(
  () =>
    ({
      ready: 'border-transparent bg-success/12 text-success',
      not_ready: 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400',
      not_enabled: 'border-transparent bg-secondary text-secondary-foreground',
      not_installed: 'border-border text-muted-foreground',
    })[props.state],
);
const dotClass = computed(
  () =>
    ({
      ready: 'bg-success',
      not_ready: 'bg-amber-500',
      not_enabled: 'bg-muted-foreground',
      not_installed: 'bg-muted-foreground/50',
    })[props.state],
);
</script>
