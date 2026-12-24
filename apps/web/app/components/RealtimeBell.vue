<template>
  <div class="relative shrink-0">
    <button
      type="button"
      class="relative grid h-9 w-9 place-items-center rounded-lg border border-border bg-background text-muted-foreground transition-colors hover:border-ring/40 hover:text-foreground"
      :aria-label="`通知（${realtime.statusLabel}，${realtime.unread} 条未读）`"
      :title="`实时连接：${realtime.statusLabel}${realtime.connected ? '' : '，数据可能延迟'}`"
      @click="toggle"
    >
      <Bell class="h-4 w-4" />
      <!-- 状态点只在有未读或连接异常时出现；已连接且全部已读时不显示绿点 -->
      <span
        v-if="realtime.unread || !realtime.connected"
        class="absolute bottom-1 right-1 h-2 w-2 rounded-full border border-background"
        :class="realtime.connected ? 'bg-emerald-500' : realtime.status === 'reconnecting' || realtime.status === 'connecting' ? 'bg-amber-500' : 'bg-red-500'"
        aria-hidden="true"
      />
      <span
        v-if="realtime.unread"
        class="absolute -right-1 -top-1 grid min-w-[16px] place-items-center rounded-full bg-destructive px-1 font-mono text-[10px] leading-4 text-white"
      >{{ realtime.unread > 99 ? '99+' : realtime.unread }}</span>
    </button>
    <div
      v-if="open"
      class="absolute right-0 top-full z-50 mt-2 w-[320px] rounded-xl border border-border bg-background p-2 shadow-xl"
    >
      <div class="flex items-center justify-between px-2 py-1">
        <b class="text-[12.5px]">通知</b>
        <span class="text-[11px] text-muted-foreground">{{ realtime.statusLabel }}</span>
      </div>
      <p v-if="!items.length" class="px-2 py-4 text-center text-[12px] text-muted-foreground">暂无通知</p>
      <ul v-else class="max-h-[320px] overflow-auto">
        <li
          v-for="n in items"
          :key="n.id"
          class="rounded-lg px-2 py-1.5 text-[12px]"
          :class="n.read_at ? 'text-muted-foreground' : 'bg-secondary/60'"
        >
          <p class="font-medium text-foreground">{{ n.title }}</p>
          <p v-if="n.body" class="text-muted-foreground">{{ n.body }}</p>
          <p class="font-mono text-[10px] text-muted-foreground">{{ String(n.created_at ?? '').replace('T', ' ').slice(0, 16) }}</p>
        </li>
      </ul>
      <button
        v-if="realtime.unread"
        type="button"
        class="mt-1 w-full rounded-lg px-2 py-1.5 text-[12px] text-primary hover:bg-secondary"
        @click="markAllRead"
      >全部标为已读</button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { Bell } from 'lucide-vue-next';
import { useRealtimeStore } from '~/stores/realtime';

/** 顶栏通知铃：状态点仅在有未读（绿）或连接异常（黄=重连中/红=断开）时显示，已连接且全部已读时无点；未读数 + 落库通知列表 */
const realtime = useRealtimeStore();
const api = useApi();
const open = ref(false);
const items = ref<any[]>([]);

async function load() {
  try {
    const data = await api.get<any>('/notifications?limit=30');
    items.value = data?.items ?? [];
    realtime.unread = Number(data?.unread ?? 0);
  } catch { /* 未登录/后端未就绪时静默 */ }
}
async function toggle() {
  open.value = !open.value;
  if (open.value) await load();
}
async function markAllRead() {
  try {
    const data = await api.post<any>('/notifications/read', {});
    realtime.unread = Number(data?.unread ?? 0);
    await load();
  } catch { /* 忽略 */ }
}
let offNew: (() => void) | null = null;
onMounted(() => {
  void load();
  offNew = realtime.on('notification:new', () => { if (open.value) void load(); });
});
onBeforeUnmount(() => offNew?.());
</script>
