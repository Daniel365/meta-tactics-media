<script setup lang="ts">
import { Toaster } from 'vue-sonner'
import { CircleCheck, CircleX, Info, TriangleAlert } from 'lucide-vue-next'
import 'vue-sonner/style.css'

/**
 * vue-sonner 封装（shadcn Sonner）：顶部居中、关 richColors，层级高于弹窗/抽屉，
 * 底色/边框/圆角走玻璃令牌变量，图标色走状态令牌，字阶对齐 14px。
 */
const props = withDefaults(
  defineProps<{
    position?: 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right' | 'top-center' | 'bottom-center'
    richColors?: boolean
    closeButton?: boolean
    duration?: number
    visibleToasts?: number
    expand?: boolean
    class?: string
  }>(),
  {
    position: 'top-center',
    richColors: false,
    closeButton: true,
    duration: 4000,
    visibleToasts: 5,
    expand: false,
  },
)
</script>

<template>
  <Toaster
    :position="props.position"
    :rich-colors="props.richColors"
    :close-button="props.closeButton"
    :duration="props.duration"
    :visible-toasts="props.visibleToasts"
    :expand="props.expand"
    :class="props.class"
    :style="{
      '--normal-bg': 'var(--surface-raised)',
      '--normal-text': 'var(--text-primary)',
      '--normal-border': 'var(--border-subtle)',
      '--border-radius': 'var(--radius)',
      '--width': '360px',
    }"
    :toast-options="{
      classes: {
        toast: 'glass-float shadow-md',
        title: 'text-[13px] font-medium leading-snug',
        description: 'text-[12px] leading-snug text-muted-foreground',
        closeButton: 'border-line-subtle bg-[var(--surface-raised)] text-muted-foreground hover:text-foreground',
      },
    }"
  >
    <template #success-icon><CircleCheck class="size-4 text-success" /></template>
    <template #error-icon><CircleX class="size-4 text-danger" /></template>
    <template #info-icon><Info class="size-4 text-maintenance" /></template>
    <template #warning-icon><TriangleAlert class="size-4 text-warn" /></template>
  </Toaster>
</template>

<style>
/* sonner 内部排版对齐后台字体与玻璃浮层（其余走 --normal-* 变量） */
[data-sonner-toaster] {
  font-family: var(--font-stack);
  z-index: 200 !important;
}
[data-sonner-toast] {
  backdrop-filter: blur(20px) saturate(1.35);
  -webkit-backdrop-filter: blur(20px) saturate(1.35);
}
</style>
