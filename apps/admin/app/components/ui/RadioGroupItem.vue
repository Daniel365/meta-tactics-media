<script setup lang="ts">
import { RadioGroupIndicator, RadioGroupItem as RekaRadioGroupItem } from 'reka-ui'
import { cn } from '~/lib/utils'

const props = defineProps<{ class?: string; value: string; disabled?: boolean }>()
</script>

<template>
  <RekaRadioGroupItem
    :value="value"
    :disabled="disabled"
    :class="cn('aspect-square size-4 shrink-0 cursor-pointer rounded-full border border-input bg-[var(--field)] text-primary shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50', props.class)"
  >
    <RadioGroupIndicator class="flex items-center justify-center">
      <span class="block size-2 rounded-full bg-current" />
    </RadioGroupIndicator>
  </RekaRadioGroupItem>
</template>
