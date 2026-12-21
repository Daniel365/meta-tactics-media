<script setup lang="ts">
import { DropdownMenuItem as RekaItem } from 'reka-ui'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from '~/lib/utils'

const itemVariants = cva(
  'relative flex w-full cursor-pointer select-none items-center gap-2 rounded-sm px-2 py-1.5 text-base outline-none transition-colors data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-50 [&_svg]:size-4 [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        default: '',
        destructive: 'text-destructive data-[highlighted]:bg-danger-soft data-[highlighted]:text-danger-strong',
      },
    },
    defaultVariants: { variant: 'default' },
  },
)

type ItemProps = VariantProps<typeof itemVariants>
const props = withDefaults(
  defineProps<{ class?: string; disabled?: boolean; inset?: boolean; variant?: ItemProps['variant'] }>(),
  { variant: 'default' },
)
const emit = defineEmits<{ select: [event: Event] }>()
</script>

<template>
  <RekaItem
    :disabled="disabled"
    :class="cn(itemVariants({ variant }), inset && 'pl-8', props.class)"
    @select="emit('select', $event)"
  >
    <slot />
  </RekaItem>
</template>
