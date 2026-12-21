<script setup lang="ts">
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from '~/lib/utils'

const alertVariants = cva(
  'relative w-full rounded-lg border px-4 py-3 text-base [&>svg]:absolute [&>svg]:left-4 [&>svg]:top-3.5 [&>svg]:size-4 [&>svg]:text-current [&>svg~*]:pl-7',
  {
    variants: {
      variant: {
        default: 'glass-panel text-card-foreground',
        destructive: 'border-danger/30 bg-danger-soft text-danger-strong',
        success: 'border-success/30 bg-success-soft text-success-strong',
        warning: 'border-warn/30 bg-warn-soft text-warn-strong',
      },
    },
    defaultVariants: { variant: 'default' },
  },
)

type AlertProps = VariantProps<typeof alertVariants>
const props = withDefaults(defineProps<{ variant?: AlertProps['variant']; class?: string }>(), { variant: 'default' })
</script>

<template>
  <div role="alert" :class="cn(alertVariants({ variant }), props.class)">
    <slot />
  </div>
</template>
