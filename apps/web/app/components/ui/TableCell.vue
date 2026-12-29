<template>
  <td :class="cn('px-2.5 py-2 align-middle', $attrs.class as string)" v-bind="rest">
    <slot />
  </td>
</template>

<script setup lang="ts">
import { cn } from '~/lib/utils';
defineOptions({ inheritAttrs: false });
const attrs = useAttrs();
const rest = computed(() => { const { class: _c, ...others } = attrs; return others; });
</script>
