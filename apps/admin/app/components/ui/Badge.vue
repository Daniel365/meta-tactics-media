<script setup lang="ts">
import { Primitive } from 'reka-ui'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from '~/lib/utils'

const badgeVariants = cva(
  'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium whitespace-nowrap [&_svg]:size-3 [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        default: 'border-transparent bg-primary text-primary-foreground',
        secondary: 'border-transparent bg-secondary text-secondary-foreground',
        destructive: 'border-transparent bg-danger-soft text-danger-strong',
        outline: 'text-foreground',
        success: 'border-transparent bg-success-soft text-success-strong',
        warning: 'border-transparent bg-warn-soft text-warn-strong',
        maintenance: 'border-transparent bg-maintenance-soft text-maintenance-strong',
      },
    },
    defaultVariants: { variant: 'default' },
  },
)

type BadgeProps = VariantProps<typeof badgeVariants>
const props = withDefaults(
  defineProps<{ variant?: BadgeProps['variant']; class?: string; as?: string; asChild?: boolean }>(),
  { variant: 'default', as: 'span' },
)
</script>

<template>
  <Primitive :as="as" :as-child="asChild" :class="cn(badgeVariants({ variant }), props.class)">
    <slot />
  </Primitive>
</template>
