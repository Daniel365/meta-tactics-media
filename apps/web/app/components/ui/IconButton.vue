<template>
  <!--
    统一小图标按钮：24px 框 + 14px 图标，全站卡片 footer / 抽屉关闭等
    纯图标操作只用这一处尺寸与 hover，禁止各卡自创 h-*/w-* 图标框
    （曾出现 ... 与外链图标 16/14 不一、hover 底色不一、双 ml-auto 撑开）。
    as="a" 时渲染链接，其余属性（href/aria-label/title/data-*）透传。
  -->
  <component
    :is="as"
    :type="as === 'button' ? 'button' : undefined"
    :class="cn(
      'grid h-6 w-6 shrink-0 cursor-pointer place-items-center rounded-md text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:pointer-events-none disabled:opacity-50 [&_svg]:h-3.5 [&_svg]:w-3.5',
      $attrs.class as string,
    )"
    v-bind="rest"
  >
    <slot />
  </component>
</template>

<script setup lang="ts">
import { cn } from '~/lib/utils';

defineOptions({ inheritAttrs: false });

withDefaults(defineProps<{ as?: 'button' | 'a' }>(), { as: 'button' });

const attrs = useAttrs();
const rest = computed(() => {
  const { class: _class, ...others } = attrs as Record<string, unknown>;
  return others;
});
</script>
