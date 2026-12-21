<script setup lang="ts">
import { Primitive } from 'reka-ui'
import { cn } from '~/lib/utils'

const props = withDefaults(defineProps<{ class?: string; as?: string; asChild?: boolean }>(), { as: 'a' })
</script>

<template>
  <Primitive :as="as" :as-child="asChild" :class="cn('transition-colors hover:text-foreground', props.class)">
    <slot />
  </Primitive>
</template>
