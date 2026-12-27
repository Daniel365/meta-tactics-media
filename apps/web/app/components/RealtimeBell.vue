<template>
  <div class="relative shrink-0">
    <button
      type="button"
      class="relative grid h-9 w-9 place-items-center rounded-lg border border-border bg-background text-muted-foreground transition-colors hover:border-ring/40 hover:text-foreground"
      :aria-label="`通知（${realtime.statusLabel}，${realtime.unread} 条未读）`"
      :aria-expanded="open"
      aria-haspopup="dialog"
      :title="realtime.connected ? '通知' : `实时连接：${realtime.statusLabel}，数据可能延迟`"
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

    <!-- 通知右侧侧边栏（抽屉）：遮罩点击 / Esc / 关闭钮关闭。
         z-[121] 与 SideDrawer 同层：盖住顶栏 z-[115]/流水线胶囊 z-[114]/移动侧栏 z-[117]/副驾胶囊 z-[92]/toast z-[95]/Dialog z-[120]，
         低于工作台切换 z-[125]/媒体预览 z-[130]/语音浮层 z-[200]。勿降回 z-[90]——会被顶栏压住抽屉标题与关闭钮。 -->
    <Teleport to="body">
      <Transition name="bell-drawer">
        <div v-if="open" class="fixed inset-0 z-[121]">
          <div class="bell-drawer-overlay absolute inset-0 bg-black/40 backdrop-blur-[2px]" aria-hidden="true" @click="close" />
          <aside
            class="bell-drawer-panel absolute right-0 top-0 flex h-full max-w-[92vw] flex-col border-l border-border bg-background shadow-2xl"
            :style="{ width: `${drawerWidth}px` }"
            role="dialog"
            aria-modal="true"
            aria-label="通知"
          >
            <div
              class="bell-drawer-resize"
              role="separator"
              aria-orientation="vertical"
              aria-label="拖拽调整通知栏宽度"
              :aria-valuenow="drawerWidth"
              tabindex="0"
              title="拖拽调整宽度，双击恢复默认"
              @pointerdown="startResize"
              @dblclick="resetWidth"
              @keydown="onResizeKeydown"
            />
            <header class="flex items-center gap-2 border-b border-border px-4 py-3">
              <b class="text-[14px]">通知</b>
              <span v-if="realtime.unread" class="rounded-full bg-destructive px-1.5 font-mono text-[10px] leading-4 text-white">{{ realtime.unread > 99 ? '99+' : realtime.unread }}</span>
              <span v-if="!realtime.connected" class="text-[11px] text-muted-foreground">{{ realtime.statusLabel }}</span>
              <button
                type="button"
                class="ml-auto grid h-8 w-8 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
                aria-label="关闭通知"
                @click="close"
              >
                <X class="h-4 w-4" />
              </button>
            </header>
            <div class="min-h-0 flex-1 overflow-y-auto px-3 py-2">
              <div v-if="error" class="px-2 py-8 text-center text-[12px] text-destructive">
                <p>{{ error }}</p>
                <button type="button" class="mt-1 text-primary hover:underline" @click="load">重试</button>
              </div>
              <p v-else-if="!items.length" class="px-2 py-8 text-center text-[12px] text-muted-foreground">暂无通知</p>
              <ul v-else class="space-y-1">
                <li
                  v-for="n in items"
                  :key="n.id"
                  class="rounded-lg px-3 py-2 text-[12px]"
                  :class="n.read_at ? 'text-muted-foreground' : 'bg-secondary/60'"
                >
                  <p class="font-medium text-foreground">{{ n.title }}</p>
                  <p v-if="n.body" class="mt-0.5 leading-relaxed text-muted-foreground">{{ n.body }}</p>
                  <p class="mt-1 font-mono text-[10px] text-muted-foreground">{{ String(n.created_at ?? '').replace('T', ' ').slice(0, 16) }}</p>
                </li>
              </ul>
            </div>
            <footer v-if="realtime.unread" class="border-t border-border px-4 py-3">
              <button
                type="button"
                class="w-full rounded-lg px-2 py-1.5 text-[12px] text-primary hover:bg-secondary"
                @click="markAllRead"
              >全部标为已读</button>
            </footer>
          </aside>
        </div>
      </Transition>
    </Teleport>
  </div>
</template>

<script setup lang="ts">
import { Bell, X } from 'lucide-vue-next';
import { useRealtimeStore } from '~/stores/realtime';

/** 顶栏通知铃：点击打开右侧侧边栏；状态点仅在有未读（绿）或连接异常（黄=重连中/红=断开）时显示 */
const realtime = useRealtimeStore();
const api = useApi();
const open = ref(false);
const items = ref<any[]>([]);

/** 通知栏宽度可拖拽伸缩（左边缘），本地记住，双击恢复默认 380 */
const WIDTH_KEY = 'yuanyi-notification-drawer-width';
const drawerWidth = ref(380);
function clampWidth(v: number) {
  const max = Math.min(760, Math.floor(window.innerWidth * 0.92));
  return Math.round(Math.min(Math.max(v, Math.min(300, max)), max));
}
function persistWidth() {
  try { localStorage.setItem(WIDTH_KEY, String(drawerWidth.value)); } catch { /* 隐私模式忽略 */ }
}
function startResize(e: PointerEvent) {
  if (e.button !== 0) return;
  e.preventDefault();
  const startX = e.clientX;
  const startW = drawerWidth.value;
  const move = (ev: PointerEvent) => { drawerWidth.value = clampWidth(startW + startX - ev.clientX); };
  const up = () => {
    window.removeEventListener('pointermove', move);
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
    persistWidth();
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up, { once: true });
  document.body.style.cursor = 'ew-resize';
  document.body.style.userSelect = 'none';
}
function resetWidth() {
  drawerWidth.value = clampWidth(380);
  persistWidth();
}
function onResizeKeydown(e: KeyboardEvent) {
  const step = e.shiftKey ? 48 : 16;
  if (e.key === 'ArrowLeft') drawerWidth.value = clampWidth(drawerWidth.value + step);
  else if (e.key === 'ArrowRight') drawerWidth.value = clampWidth(drawerWidth.value - step);
  else return;
  e.preventDefault();
  persistWidth();
}
function onWindowResize() {
  drawerWidth.value = clampWidth(drawerWidth.value);
}
const error = ref('');

async function load() {
  try {
    const data = await api.get<any>('/notifications?limit=30');
    items.value = data?.items ?? [];
    realtime.unread = Number(data?.unread ?? 0);
    error.value = '';
  } catch (e: any) {
    // 失败明示，不再静默吞错假装暂无通知
    error.value = e?.status === 401 ? '登录已失效，请重新登录后查看通知' : `通知加载失败（${e?.status ?? '网络错误'}），请重试`;
  }
}
async function toggle() {
  open.value = !open.value;
  if (open.value) await load();
}
function close() {
  open.value = false;
}
function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape' && open.value) close();
}
watch(open, (v) => {
  if (import.meta.client) document.body.style.overflow = v ? 'hidden' : '';
});
async function markAllRead() {
  try {
    const data = await api.post<any>('/notifications/read', {});
    realtime.unread = Number(data?.unread ?? 0);
    await load();
  } catch (e: any) {
    error.value = e?.status === 401 ? '登录已失效，请重新登录' : '标记已读失败，请重试';
  }
}
let offNew: (() => void) | null = null;
let offResync: (() => void) | null = null;
onMounted(() => {
  try {
    const saved = Number(localStorage.getItem(WIDTH_KEY));
    if (saved) drawerWidth.value = clampWidth(saved);
  } catch { /* 隐私模式忽略 */ }
  window.addEventListener('resize', onWindowResize);
  void load();
  offNew = realtime.on('notification:new', () => { void load(); });
  offResync = realtime.onResync(() => { void load(); });
  window.addEventListener('keydown', onKeydown);
});
onBeforeUnmount(() => {
  offNew?.();
  offResync?.();
  window.removeEventListener('keydown', onKeydown);
  window.removeEventListener('resize', onWindowResize);
  if (import.meta.client) document.body.style.overflow = '';
});
</script>

<style scoped>
.bell-drawer-enter-active .bell-drawer-overlay,
.bell-drawer-leave-active .bell-drawer-overlay {
  transition: opacity 0.2s ease;
}
.bell-drawer-enter-from .bell-drawer-overlay,
.bell-drawer-leave-to .bell-drawer-overlay {
  opacity: 0;
}
.bell-drawer-enter-active .bell-drawer-panel,
.bell-drawer-leave-active .bell-drawer-panel {
  transition: transform 0.22s cubic-bezier(0.3, 0.7, 0.2, 1);
}
.bell-drawer-enter-from .bell-drawer-panel,
.bell-drawer-leave-to .bell-drawer-panel {
  transform: translateX(100%);
}
.bell-drawer-resize {
  position: absolute;
  left: 0;
  top: 0;
  height: 100%;
  width: 10px;
  transform: translateX(-50%);
  cursor: ew-resize;
  touch-action: none;
  z-index: 20;
  outline: none;
}
.bell-drawer-resize::after {
  content: '';
  position: absolute;
  left: 50%;
  top: 50%;
  width: 3px;
  height: 44px;
  border-radius: 999px;
  transform: translate(-50%, -50%);
  background: currentColor;
  opacity: 0;
  transition: opacity 0.15s ease;
}
.bell-drawer-resize:hover::after,
.bell-drawer-resize:focus-visible::after,
.bell-drawer-resize:active::after {
  opacity: 0.35;
}
</style>
