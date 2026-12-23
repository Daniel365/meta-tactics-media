<script setup lang="ts">
import {
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogOverlay,
  DialogPortal,
  DialogRoot,
  DialogTitle,
} from 'reka-ui'
import { X } from 'lucide-vue-next'
import { cn } from '~/lib/utils'

/** shadcn Dialog（reka 原语）：保留 v-model:open / title / desc / class / closable / #footer API */
const props = withDefaults(
  defineProps<{ title?: string; desc?: string; class?: string; closable?: boolean; elevated?: boolean }>(),
  { closable: true, elevated: false },
)
const open = defineModel<boolean>('open', { default: false })

function guard(e: Event) {
  if (!props.closable) e.preventDefault()
}
</script>

<template>
  <DialogRoot v-model:open="open">
    <DialogPortal>
      <DialogOverlay :class="cn('ui-overlay fixed inset-0 bg-[oklch(0.3_0.03_55/0.45)] backdrop-blur-[2px]', elevated ? 'z-[90]' : 'z-50')" />
      <DialogContent
        :aria-describedby="desc ? undefined : undefined"
        :class="cn('glass-float ui-dialog fixed left-1/2 top-1/2 grid max-h-[90vh] w-[calc(100%-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 gap-4 overflow-y-auto rounded-xl border border-line-subtle p-6 text-popover-foreground focus-visible:outline-none', elevated ? 'z-[100]' : 'z-50', props.class)"
        @escape-key-down="guard"
        @pointer-down-outside="guard"
        @interact-outside="guard"
      >
        <div v-if="title || desc" class="flex flex-col space-y-1.5 pr-6 text-left">
          <DialogTitle v-if="title" class="text-base font-semibold leading-none tracking-tight">{{ title }}</DialogTitle>
          <DialogDescription v-if="desc" class="text-[13px] leading-relaxed text-muted-foreground">{{ desc }}</DialogDescription>
        </div>
        <DialogTitle v-else class="sr-only">对话框</DialogTitle>
        <slot />
        <div v-if="$slots.footer" class="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <slot name="footer" />
        </div>
        <DialogClose
          v-if="closable"
          class="absolute right-4 top-4 cursor-pointer rounded-sm opacity-70 transition-opacity hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          aria-label="关闭"
        >
          <X class="size-4" />
        </DialogClose>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>
