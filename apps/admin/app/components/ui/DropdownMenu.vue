<script setup lang="ts">
import { DropdownMenuRoot } from 'reka-ui'

const props = withDefaults(defineProps<{ modal?: boolean }>(), { modal: true })
const open = defineModel<boolean>('open', { default: false })
</script>

<template>
  <DropdownMenuRoot v-model:open="open" :modal="props.modal">
    <slot />
  </DropdownMenuRoot>
</template>
