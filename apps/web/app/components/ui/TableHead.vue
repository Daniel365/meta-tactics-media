<template>
  <th :class="cn('h-10 whitespace-nowrap px-2.5 text-left align-middle text-[11.5px] font-medium text-muted-foreground', $attrs.class as string)" v-bind="rest">
    <slot />
  </th>
</template>

<script setup lang="ts">
import { cn } from '~/lib/utils';
defineOptions({ inheritAttrs: false });
const attrs = useAttrs();
const rest = computed(() => { const { class: _c, ...others } = attrs; return others; });
</script>
