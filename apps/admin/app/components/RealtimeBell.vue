<template>
  <div class="relative shrink-0">
    <Button
      variant="ghost" size="icon" class="relative size-9 text-ink-secondary"
      :aria-label="`通知（${realtime.statusLabel}，${realtime.unread} 条未读）`"
      :title="`实时连接：${realtime.statusLabel}${realtime.connected ? '' : '，数据可能延迟'}`"
      @click="toggle"
    >
      <Bell class="size-4" :stroke-width="1.8" />
      <!-- 状态点只在有未读或连接异常时出现；已连接且全部已读时不显示绿点 -->
      <span
        v-if="realtime.unread || !realtime.connected"
        class="absolute bottom-1 right-1 size-2 rounded-full border border-background"
        :class="realtime.connected ? 'bg-emerald-500' : realtime.status === 'reconnecting' || realtime.status === 'connecting' ? 'bg-amber-500' : 'bg-red-500'"
        aria-hidden="true"
      />
      <span
        v-if="realtime.unread"
        class="absolute -right-0.5 -top-0.5 grid min-w-4 place-items-center rounded-full bg-destructive px-1 font-mono text-[10px] leading-4 text-white"
      >{{ realtime.unread > 99 ? '99+' : realtime.unread }}</span>
    </Button>
    <div
      v-if="open"
      class="absolute right-0 top-full z-50 mt-2 w-80 rounded-xl border border-border bg-background p-2 shadow-xl"
    >
      <div class="flex items-center justify-between px-2 py-1">
        <b class="text-[13px]">通知</b>
        <span class="text-[12px] text-muted-foreground">
          {{ realtime.statusLabel }}
        </span>
      </div>
      <div v-if="error" class="px-2 py-4 text-center text-[12px] text-destructive">
        <p>{{ error }}</p>
        <button type="button" class="mt-1 text-primary hover:underline" @click="load">重试</button>
      </div>
      <p v-else-if="!items.length" class="px-2 py-4 text-center text-[12px] text-muted-foreground">暂无通知</p>
      <ul v-else class="max-h-80 overflow-auto">
        <li
          v-for="n in items" :key="n.id"
          class="rounded-lg px-2 py-1.5 text-[12px]"
          :class="n.read_at ? 'text-muted-foreground' : 'bg-secondary/60'"
        >
          <p class="font-medium text-foreground">{{ n.title }}</p>
          <p v-if="n.body" class="text-muted-foreground">{{ n.body }}</p>
          <p class="font-mono text-[10px] text-muted-foreground">{{ String(n.created_at ?? '').replace('T', ' ').slice(0, 16) }}</p>
        </li>
      </ul>
      <Button v-if="realtime.unread" variant="ghost" size="sm" class="mt-1 w-full" @click="markAllRead">全部标为已读</Button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { Bell } from 'lucide-vue-next'
import { useRealtimeStore } from '~/stores/realtime'

/** 管理端顶栏通知铃：连接状态点 + 未读数 + 落库通知列表 */
const realtime = useRealtimeStore()
const api = useAdminApi()
const open = ref(false)
const items = ref<any[]>([])
const error = ref('')

async function load() {
  try {
    const data = await api.get('/realtime/notifications?limit=30', { silent: true })
    items.value = data?.items ?? []
    realtime.unread = Number(data?.unread ?? 0)
    error.value = ''
  } catch (e: any) {
    error.value = e?.status === 401 ? '登录已失效，请重新登录后查看通知' : `通知加载失败（${e?.status ?? '网络错误'}），请重试`
  }
}
async function toggle() {
  open.value = !open.value
  if (open.value) await load()
}
async function markAllRead() {
  try {
    const data = await api.post('/realtime/notifications/read', {}, { silent: true })
    realtime.unread = Number(data?.unread ?? 0)
    await load()
  } catch (e: any) {
    error.value = e?.status === 401 ? '登录已失效，请重新登录' : '标记已读失败，请重试'
  }
}
let offNew: (() => void) | null = null
onMounted(() => {
  void load()
  offNew = realtime.on('notification:new', () => { if (open.value) void load() })
})
onBeforeUnmount(() => { offNew?.() })
</script>
