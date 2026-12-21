<script setup lang="ts">
import { DropdownMenuCheckboxItem as RekaItem, DropdownMenuItemIndicator } from 'reka-ui'
import { Check } from 'lucide-vue-next'
import { cn } from '~/lib/utils'

const props = defineProps<{ class?: string; disabled?: boolean }>()
const model = defineModel<boolean>({ default: false })
const emit = defineEmits<{ select: [event: Event] }>()
</script>

<template>
  <RekaItem
    v-model="model"
    :disabled="disabled"
    :class="cn('relative flex w-full cursor-pointer select-none items-center rounded-sm py-1.5 pl-8 pr-2 text-base outline-none transition-colors data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-50', props.class)"
    @select="emit('select', $event)"
  >
    <span class="absolute left-2 flex size-4 items-center justify-center">
      <DropdownMenuItemIndicator>
        <Check class="size-4" />
      </DropdownMenuItemIndicator>
    </span>
    <slot />
  </RekaItem>
</template>
