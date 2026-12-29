<template>
  <caption :class="cn('mt-2 text-[11.5px] text-muted-foreground', $attrs.class as string)" v-bind="rest">
    <slot />
  </caption>
</template>

<script setup lang="ts">
import { cn } from '~/lib/utils';
defineOptions({ inheritAttrs: false });
const attrs = useAttrs();
const rest = computed(() => { const { class: _c, ...others } = attrs; return others; });
</script>
