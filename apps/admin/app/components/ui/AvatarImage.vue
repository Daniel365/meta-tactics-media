<script setup lang="ts">
import { AvatarImage as RekaImage } from 'reka-ui'
import { cn } from '~/lib/utils'

const props = defineProps<{ class?: string; src?: string; alt?: string }>()
</script>

<template>
  <RekaImage :src="src ?? ''" :alt="alt" :class="cn('aspect-square size-full object-cover', props.class)" />
</template>
