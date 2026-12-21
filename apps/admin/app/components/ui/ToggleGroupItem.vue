<script setup lang="ts">
import { ToggleGroupItem as RekaItem } from 'reka-ui'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from '~/lib/utils'

const toggleVariants = cva(
  'inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md text-sm font-medium transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 data-[state=on]:bg-accent data-[state=on]:text-accent-foreground [&_svg]:size-4 [&_svg]:shrink-0 cursor-pointer',
  {
    variants: {
      variant: {
        default: 'bg-transparent',
        outline: 'border border-input bg-[var(--field)] shadow-sm hover:bg-accent',
      },
      size: {
        default: 'h-9 px-3',
        sm: 'h-8 px-2.5',
        lg: 'h-10 px-4',
      },
    },
    defaultVariants: { variant: 'default', size: 'default' },
  },
)

type ToggleProps = VariantProps<typeof toggleVariants>
const props = defineProps<{
  class?: string
  value: string
  variant?: ToggleProps['variant']
  size?: ToggleProps['size']
  disabled?: boolean
}>()
const group = inject<ComputedRef<{ variant: ToggleProps['variant']; size: ToggleProps['size'] }> | undefined>(
  'admin-toggle-group',
  undefined,
)
const variant = computed(() => props.variant ?? group?.value.variant ?? 'default')
const size = computed(() => props.size ?? group?.value.size ?? 'default')
</script>

<template>
  <RekaItem
    :value="value"
    :disabled="disabled"
    :class="cn(toggleVariants({ variant, size }), 'min-w-9', props.class)"
  >
    <slot />
  </RekaItem>
</template>
