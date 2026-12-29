<template>
  <!--
    轻量手风琴行（shadcn 形态手写，不引依赖）：受控 open，允许多开由父级协调。
    收起态组头带 title + preview + meta，信息不藏；disabled 行不可展开（如某平台本轮未取到）。
    展开动画 grid-template-rows 0fr→1fr。
  -->
  <div class="overflow-hidden rounded-lg border border-border bg-secondary/30">
    <button
      type="button"
      class="flex w-full items-center gap-2 px-3 py-2 text-left transition-colors"
      :class="disabled ? 'cursor-default text-muted-foreground' : 'hover:bg-secondary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/40'"
      :aria-expanded="disabled ? undefined : open"
      :disabled="disabled"
      @click="emit('update:open', !open)"
    >
      <span class="min-w-0 flex-1 truncate text-[12.5px]">
        <span class="font-medium" :class="disabled ? '' : 'text-foreground'">{{ title }}</span>
        <span v-if="preview" class="text-muted-foreground"> · {{ preview }}</span>
      </span>
      <span v-if="meta" class="hidden shrink-0 text-[11px] text-muted-foreground sm:block">{{ meta }}</span>
      <ChevronDown
        v-if="!disabled"
        class="h-4 w-4 shrink-0 text-muted-foreground transition-transform duration-200"
        :class="open ? 'rotate-0' : '-rotate-90'"
        aria-hidden="true"
      />
    </button>
    <div
      v-if="!disabled"
      class="grid transition-[grid-template-rows] duration-200 ease-out"
      :class="open ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'"
    >
      <div class="min-h-0 overflow-hidden">
        <div class="border-t border-border/60 px-3 py-2.5">
          <slot />
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ChevronDown } from 'lucide-vue-next';

withDefaults(defineProps<{
  title: string;
  /** 收起态预览，如「15 词 · AI短剧、数字人带货、…」 */
  preview?: string;
  /** 组头右侧次要信息，如通道时间；窄屏隐藏 */
  meta?: string;
  open?: boolean;
  disabled?: boolean;
}>(), { preview: '', meta: '', open: false, disabled: false });

const emit = defineEmits<{ 'update:open': [boolean] }>();
</script>
