<template>
  <TooltipProvider>
    <NuxtLayout>
      <NuxtPage />
    </NuxtLayout>
    <ConfirmDialog />
    <Sonner />
  </TooltipProvider>
</template>

<script setup lang="ts">
import { useRealtimeStore } from '~/stores/realtime'

// 实时连接随管理员登录态启停
const auth = useAuth()
const realtime = useRealtimeStore()
watch(
  () => auth.admin.value?.id,
  (id) => { if (id) realtime.start(); else realtime.stop() },
  { immediate: true },
)
</script>
