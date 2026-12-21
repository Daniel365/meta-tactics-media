<script setup lang="ts">
defineProps<{ label: string; value: string | number; hint?: string }>()
</script>

<template>
  <Card>
    <CardContent class="p-5">
      <p class="text-[13px] text-muted-foreground">{{ label }}</p>
      <p class="mt-1.5 text-2xl font-semibold tracking-tight">{{ value }}</p>
      <p v-if="hint" class="mt-1 text-[12px] text-muted-foreground">{{ hint }}</p>
    </CardContent>
  </Card>
</template>
