<template>
  <thead :class="cn('[&_tr]:border-b [&_tr]:border-border', $attrs.class as string)" v-bind="rest">
    <slot />
  </thead>
</template>

<script setup lang="ts">
import { cn } from '~/lib/utils';
defineOptions({ inheritAttrs: false });
const attrs = useAttrs();
const rest = computed(() => { const { class: _c, ...others } = attrs; return others; });
</script>
