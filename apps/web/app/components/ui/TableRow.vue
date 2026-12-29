<template>
  <tr :class="cn('border-b border-border/60 transition-colors hover:bg-secondary/40 data-[state=selected]:bg-secondary', $attrs.class as string)" v-bind="rest">
    <slot />
  </tr>
</template>

<script setup lang="ts">
import { cn } from '~/lib/utils';
defineOptions({ inheritAttrs: false });
const attrs = useAttrs();
const rest = computed(() => { const { class: _c, ...others } = attrs; return others; });
</script>
