<template>
  <tbody :class="cn('[&_tr:last-child]:border-0', $attrs.class as string)" v-bind="rest">
    <slot />
  </tbody>
</template>

<script setup lang="ts">
import { cn } from '~/lib/utils';
defineOptions({ inheritAttrs: false });
const attrs = useAttrs();
const rest = computed(() => { const { class: _c, ...others } = attrs; return others; });
</script>
