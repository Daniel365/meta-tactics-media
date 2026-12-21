<script setup lang="ts">
import { PopoverRoot } from 'reka-ui'

const props = defineProps<{ modal?: boolean }>()
const open = defineModel<boolean>('open', { default: false })
</script>

<template>
  <PopoverRoot v-model:open="open" :modal="props.modal">
    <slot />
  </PopoverRoot>
</template>
