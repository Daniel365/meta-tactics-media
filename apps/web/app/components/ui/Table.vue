<template>
  <!-- shadcn/ui Table（shadcn-vue 形态）：外层横向滚动容器 + table 本体，窄窗不撑破页面 -->
  <div :class="cn('relative w-full overflow-x-auto', $attrs.class as string)">
    <table :class="cn('w-full caption-bottom text-[13px]', tableClass)">
      <slot />
    </table>
  </div>
</template>

<script setup lang="ts">
import { cn } from '~/lib/utils';
defineOptions({ inheritAttrs: false });
defineProps<{ tableClass?: string }>();
</script>
