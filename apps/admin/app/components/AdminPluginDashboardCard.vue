<script setup lang="ts">
import { Blocks } from 'lucide-vue-next'

/** 管理插件看板卡（dashboard-card slot）：巡检/提议待办汇总，点击进插件页。无权限时整卡隐藏。 */
const api = useAdminApi()
const data = ref<any>(null)
const hidden = ref(false)

onMounted(async () => {
  try {
    data.value = await api.get('/admin-plugins', { silent: true })
  } catch {
    hidden.value = true
  }
})

const pending = computed(() => (data.value?.proposals ?? []).filter((p: any) => p.status === 'pending').length)
const needConfirm = computed(() => (data.value?.plugins ?? []).filter((p: any) => !p.confirmed).length)
const lastRun = computed(() => data.value?.runs?.[0] ?? null)
</script>

<template>
  <Card v-if="!hidden && data">
    <CardContent class="flex flex-wrap items-center gap-3 p-4 text-[13px]">
      <Blocks class="size-5 shrink-0" />
      <div class="min-w-52 flex-1">
        <p class="font-medium">管理插件</p>
        <p class="text-muted-foreground">
          {{ data.plugins?.length ?? 0 }} 个插件 · 待确认提议 {{ pending }} 条
          <template v-if="needConfirm">· {{ needConfirm }} 个待确认权限</template>
          <template v-if="lastRun">· 最近运行：{{ lastRun.summary }}</template>
        </p>
      </div>
      <NuxtLink to="/plugins"><Button size="sm" variant="outline">打开插件页</Button></NuxtLink>
    </CardContent>
  </Card>
</template>
