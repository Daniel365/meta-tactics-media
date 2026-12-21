<script setup lang="ts">
import { Inbox, LoaderCircle, TriangleAlert } from 'lucide-vue-next'

/** 列表三态：加载中 / 出错（可重试，403 显示无权限）/ 空状态 */
withDefaults(
  defineProps<{ loading?: boolean; error?: string; empty?: boolean; emptyText?: string }>(),
  { emptyText: '暂无数据' },
)
defineEmits<{ retry: [] }>()
</script>

<template>
  <div v-if="loading" class="grid gap-2 p-5">
    <Skeleton v-for="i in 5" :key="i" class="h-9 w-full" />
    <p class="flex items-center gap-2 pt-1 text-[13px] text-muted-foreground">
      <LoaderCircle class="size-4 animate-spin" />加载中…
    </p>
  </div>
  <div v-else-if="error" class="p-5">
    <Alert variant="destructive">
      <TriangleAlert class="size-4" />
      <AlertTitle>{{ error }}</AlertTitle>
      <AlertDescription>
        <Button variant="outline" size="sm" class="mt-2" @click="$emit('retry')">重试</Button>
      </AlertDescription>
    </Alert>
  </div>
  <div v-else-if="empty" class="grid justify-items-center gap-2 p-10 text-center text-muted-foreground">
    <Inbox class="size-6" />
    <p class="text-sm">{{ emptyText }}</p>
    <slot />
  </div>
</template>
