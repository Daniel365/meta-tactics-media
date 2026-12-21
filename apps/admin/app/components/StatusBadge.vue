<script setup lang="ts">
import { statusLabel, statusTone } from '~/utils/format'

defineProps<{ value: unknown }>()
</script>

<template>
  <Badge :variant="statusTone(value)">{{ statusLabel(value) }}</Badge>
</template>
