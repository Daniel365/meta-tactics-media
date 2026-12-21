<script setup lang="ts">
import { TabsRoot } from 'reka-ui'
import { cn } from '~/lib/utils'

const props = withDefaults(
  defineProps<{
    class?: string
    defaultValue?: string
    orientation?: 'horizontal' | 'vertical'
    activationMode?: 'automatic' | 'manual'
  }>(),
  { orientation: 'horizontal', activationMode: 'automatic' },
)
const model = defineModel<string>({ default: undefined })
</script>

<template>
  <TabsRoot
    v-model="model"
    :default-value="defaultValue"
    :orientation="orientation"
    :activation-mode="activationMode"
    :class="cn('flex flex-col gap-2', props.class)"
  >
    <slot />
  </TabsRoot>
</template>
