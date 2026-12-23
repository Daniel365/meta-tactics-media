<template>
  <component :is="tag" :class="cn(buttonVariants({ variant: props.variant, size: props.size }), $attrs.class as string)" v-bind="rest" :type="tag === 'button' ? (($attrs.type as string) || 'button') : undefined">
    <slot />
  </component>
</template>

<script setup lang="ts">
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '~/lib/utils';

const buttonVariants = cva(
  'inline-flex cursor-pointer select-none items-center justify-center gap-1.5 whitespace-nowrap rounded-lg font-medium transition-colors disabled:pointer-events-none disabled:opacity-50 [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        default: 'border border-input bg-background text-foreground hover:bg-secondary',
        primary: 'border border-primary bg-primary text-primary-foreground hover:bg-primary/90',
        secondary: 'border border-transparent bg-secondary text-secondary-foreground hover:bg-secondary/70',
        ghost: 'border border-transparent bg-transparent text-muted-foreground hover:bg-secondary hover:text-foreground',
        outline: 'border border-border bg-transparent text-foreground hover:bg-secondary',
        dark: 'border border-primary bg-primary text-primary-foreground hover:bg-primary/90',
        destructive: 'border border-destructive/30 bg-destructive/10 text-destructive hover:bg-destructive/15',
        link: 'border-0 bg-transparent p-0 text-foreground underline-offset-4 hover:underline',
      },
      size: {
        default: 'h-9 px-3.5 text-[13px]',
        sm: 'h-7 px-2.5 text-[12px]',
        lg: 'h-11 px-5 text-[13.5px]',
        icon: 'h-9 w-9',
      },
    },
    defaultVariants: { variant: 'default', size: 'default' },
  },
);

const props = withDefaults(
  defineProps<{ variant?: VariantProps<typeof buttonVariants>['variant']; size?: VariantProps<typeof buttonVariants>['size']; as?: string }>(),
  { variant: 'default', size: 'default', as: 'button' },
);

// 不要解构 props：variant/size 随筛选状态变化时要保持响应式（解构会冻结在挂载值）
const tag = computed(() => props.as);
const rest = computed(() => {
  const { variant: _variant, size: _size, as: _as, ...others } = props as Record<string, unknown>;
  return others;
});
</script>
