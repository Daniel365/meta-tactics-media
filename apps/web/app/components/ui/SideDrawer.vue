<template>
  <Teleport :to="teleportTo" :disabled="!teleport">
    <!-- 遮罩：点空白处关闭（closeOnClickModal 控制） -->
    <Transition
      enter-active-class="transition duration-150"
      enter-from-class="opacity-0"
      leave-active-class="transition duration-100"
      leave-to-class="opacity-0"
    >
      <div
        v-if="modelValue && modal"
        class="fixed inset-0 bg-black/35"
        :style="{ zIndex }"
        :class="modalClass"
        aria-hidden="true"
        @click="onMaskClick"
      />
    </Transition>

    <Transition
      enter-active-class="transition duration-200 ease-out"
      enter-from-class="translate-x-full"
      leave-active-class="transition duration-150 ease-in"
      leave-to-class="translate-x-full"
    >
      <aside
        v-if="destroyOnClose ? modelValue : true"
        v-show="destroyOnClose ? true : modelValue"
        ref="panelRef"
        :class="cn('fixed inset-y-0 right-0 flex flex-col border-l border-border bg-popover text-popover-foreground shadow-2xl', $attrs.class as string)"
        :style="panelStyle"
        role="dialog"
        aria-modal="true"
        :aria-label="title || ariaLabel || undefined"
        :aria-labelledby="!title && $slots.title ? titleId : undefined"
        tabindex="-1"
      >
        <!-- 左边缘拖拽条：向左拖变宽，双击回到默认宽度 -->
        <div
          v-if="resizable"
          class="group absolute inset-y-0 left-0 z-20 w-1.5 -translate-x-1/2 cursor-col-resize touch-none select-none"
          :class="resizing ? 'bg-primary/60' : 'hover:bg-primary/40'"
          role="separator"
          aria-orientation="vertical"
          :aria-label="`拖拽调整宽度，当前 ${Math.round(currentWidth)} 像素`"
          data-drawer-resize
          @pointerdown="onResizeStart"
          @dblclick="resetWidth"
        />

        <!-- 头部 -->
        <header
          v-if="withHeader"
          class="flex shrink-0 items-start gap-3 border-b border-border px-4 py-3"
          data-drawer-header
        >
          <slot name="header">
            <div v-if="$slots.icon" class="mt-0.5 shrink-0 text-primary">
              <slot name="icon" />
            </div>
            <div class="grid min-w-0 flex-1 gap-0.5">
              <h2 :id="titleId" class="text-[14px] font-semibold leading-snug">
                <slot name="title">{{ title }}</slot>
              </h2>
              <p v-if="description || $slots.description" class="text-[11.5px] leading-relaxed text-muted-foreground">
                <slot name="description">{{ description }}</slot>
              </p>
            </div>
          </slot>

          <slot name="header-extra" />

          <button
            v-if="closable"
            type="button"
            class="-mr-1 grid h-6 w-6 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
            aria-label="关闭"
            data-drawer-close
            @click="close"
          >
            <X class="h-4 w-4" aria-hidden="true" />
          </button>
        </header>

        <!-- 内容区 -->
        <div
          ref="bodyRef"
          :class="cn('relative min-h-0 flex-1 overflow-y-auto overscroll-contain', padded && 'px-4 py-3.5', bodyClass)"
          data-drawer-body
        >
          <slot />
          <div v-if="loading" class="absolute inset-0 grid place-items-center bg-popover/70 backdrop-blur-[1px]">
            <Loader2 class="h-5 w-5 animate-spin text-muted-foreground" aria-hidden="true" />
          </div>
        </div>

        <!-- 底部按钮 -->
        <footer
          v-if="hasFooter"
          :class="cn('flex shrink-0 flex-wrap items-center gap-2 border-t border-border px-4 py-3', footerClass)"
          data-drawer-footer
        >
          <slot name="footer-left" />
          <slot name="footer" />
        </footer>
      </aside>
    </Transition>
  </Teleport>
</template>

<script lang="ts">
/**
 * 右侧抽屉外壳（全站唯一实现，对齐 Element Plus `el-drawer` + shadcn `Sheet`）。
 *
 * 用法见 docs/UI_FORM_CONVENTION.md。和旧 Sheet 的差异：
 *   - 宽度可预设（size）/ 可指定（width）/ 可拖拽（resizable，可记忆到 localStorage）
 *   - 补了 header-extra / footer-left / title / description 插槽，头部不必整块重写
 *   - 补了 lockScroll / destroyOnClose / closeOnClickModal / closeOnPressEscape / loading
 *   - class 透传到 aside（旧版双根节点，透传会失效并触发 Vue 警告）
 *
 * 层级用「打开序号」而非挂载顺序决定：嵌套抽屉后打开的在上层，一次 Esc 只关最上层。
 */
interface DrawerEntry {
  id: symbol;
  isOpen: () => boolean;
  close: () => void;
  openSeq: number;
}
const drawerStack: DrawerEntry[] = [];
let drawerSeq = 0;
/** 多个抽屉同时开着时，body 的滚动锁只能由最后一个解掉 */
let scrollLockCount = 0;
</script>

<script setup lang="ts">
import { Loader2, X } from 'lucide-vue-next';
import { cn } from '~/lib/utils';
import { isTopOverlay, pushOverlay, removeOverlay } from '~/composables/useOverlayStack';

defineOptions({ inheritAttrs: false });

export type SideDrawerSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl' | 'full';

const props = withDefaults(
  defineProps<{
    /** 开关状态 */
    modelValue: boolean;
    title?: string;
    description?: string;
    /** 预设宽度：xs 360 / sm 420 / md 560 / lg 720 / xl 920 / full 满屏 */
    size?: SideDrawerSize;
    /** 兼容旧 Sheet 的 wide（= size="md"） */
    wide?: boolean;
    /** 显式宽度：数字按 px 处理，字符串按 CSS 长度 */
    width?: number | string;
    minWidth?: number;
    maxWidth?: number;
    /** 左边缘可拖拽调宽（默认开） */
    resizable?: boolean;
    /** 记住用户拖出来的宽度（localStorage 键后缀，不给就不记） */
    storageKey?: string;
    withHeader?: boolean;
    closable?: boolean;
    modal?: boolean;
    closeOnClickModal?: boolean;
    closeOnPressEscape?: boolean;
    lockScroll?: boolean;
    destroyOnClose?: boolean;
    loading?: boolean;
    /** 内容区默认内边距，传 false 由调用方自己排 */
    padded?: boolean;
    bodyClass?: string;
    footerAlign?: 'start' | 'center' | 'end' | 'between';
    modalClass?: string;
    zIndex?: number;
    ariaLabel?: string;
    teleport?: boolean;
    teleportTo?: string;
  }>(),
  {
    size: undefined,
    wide: false,
    width: undefined,
    minWidth: 320,
    maxWidth: 1200,
    resizable: true,
    withHeader: true,
    closable: true,
    modal: true,
    closeOnClickModal: true,
    closeOnPressEscape: true,
    lockScroll: true,
    destroyOnClose: false,
    loading: false,
    padded: true,
    footerAlign: 'end',
    zIndex: 121,
    teleport: true,
    teleportTo: 'body',
  },
);

const emit = defineEmits<{
  'update:modelValue': [boolean];
  open: [];
  close: [];
  /** 拖拽过程中持续触发（宽度 px） */
  resize: [width: number];
  'resize-end': [width: number];
  'click-modal': [];
}>();

const slots = useSlots();

const PRESET: Record<SideDrawerSize, number> = { xs: 360, sm: 420, md: 560, lg: 720, xl: 920, full: 0 };
const titleId = useId();

const hasFooter = computed(() => Boolean(slots.footer || slots['footer-left']));

const footerClass = computed(
  () =>
    ({
      start: 'justify-start',
      center: 'justify-center',
      end: 'justify-end',
      between: 'justify-between',
    })[props.footerAlign],
);

/* ---------- 宽度：预设 / 显式 / 用户拖拽，三者优先级 user > width > size ---------- */

const panelRef = ref<HTMLElement | null>(null);
const bodyRef = ref<HTMLElement | null>(null);
const resizing = ref(false);

const defaultWidth = computed(() => {
  const preset = PRESET[props.size ?? (props.wide ? 'md' : 'sm')];
  if (props.size === 'full') return 0;
  if (typeof props.width === 'number') return props.width;
  if (typeof props.width === 'string' && /^\d+$/.test(props.width)) return Number(props.width);
  return preset;
});

const storageKey = computed(() => (props.storageKey ? `metadream-drawer-w:${props.storageKey}` : ''));

const readStoredWidth = (): number | null => {
  if (!storageKey.value) return null;
  try {
    const raw = localStorage.getItem(storageKey.value);
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
};

const currentWidth = ref(defaultWidth.value || 0);

const viewportMax = () => (typeof window === 'undefined' ? props.maxWidth : Math.max(props.minWidth, Math.min(window.innerWidth - 48, props.maxWidth)));

const clampWidth = (n: number) => Math.min(Math.max(n, props.minWidth), viewportMax());

/** size="full" 或显式字符串宽度：交给 CSS，不参与拖拽计算 */
const isFluid = computed(() => props.size === 'full' || (typeof props.width === 'string' && !/^\d+$/.test(props.width)));

const panelStyle = computed<Record<string, string>>(() => {
  const style: Record<string, string> = { zIndex: String(props.zIndex + 1) };
  if (isFluid.value) {
    style.width = props.size === 'full' ? '100%' : String(props.width);
    return style;
  }
  style.width = `${currentWidth.value || defaultWidth.value}px`;
  return style;
});

const syncWidth = () => {
  if (isFluid.value) return;
  const stored = readStoredWidth();
  currentWidth.value = clampWidth(stored ?? defaultWidth.value);
};

watch([defaultWidth, () => props.minWidth, () => props.maxWidth], syncWidth);

const resetWidth = () => {
  currentWidth.value = clampWidth(defaultWidth.value);
  if (storageKey.value) {
    try {
      localStorage.removeItem(storageKey.value);
    } catch {
      /* noop */
    }
  }
  emit('resize', currentWidth.value);
  emit('resize-end', currentWidth.value);
};

/* ---------- 拖拽调宽 ---------- */

/** 按下时的起点：宽度与指针 x。按位移增量算，不假设抽屉贴着窗口右边。 */
let dragStartX = 0;
let dragStartWidth = 0;

const onResizeStart = (e: PointerEvent) => {
  if (isFluid.value) return;
  e.preventDefault();
  e.stopPropagation();
  resizing.value = true;
  dragStartX = e.clientX;
  dragStartWidth = currentWidth.value || defaultWidth.value;
  // 指针捕获只是锦上添花（拖出窗口仍跟手）；某些环境下会抛 InvalidPointerId，不能让它打断拖拽
  try {
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
  } catch {
    /* noop */
  }
  window.addEventListener('pointermove', onResizeMove, true);
  window.addEventListener('pointerup', onResizeEnd, { once: true });
  window.addEventListener('pointercancel', onResizeEnd, { once: true });
};

const onResizeMove = (e: PointerEvent) => {
  if (!resizing.value) return;
  // 右对齐抽屉：鼠标往左移动多少，抽屉就变宽多少
  currentWidth.value = clampWidth(dragStartWidth + (dragStartX - e.clientX));
  emit('resize', currentWidth.value);
};

const onResizeEnd = () => {
  if (!resizing.value) return;
  resizing.value = false;
  window.removeEventListener('pointermove', onResizeMove, true);
  if (storageKey.value) {
    try {
      localStorage.setItem(storageKey.value, String(Math.round(currentWidth.value)));
    } catch {
      /* noop */
    }
  }
  emit('resize-end', currentWidth.value);
};

/* ---------- 开关与层级 ---------- */

const setOpen = (v: boolean) => {
  if (v === props.modelValue) return;
  emit('update:modelValue', v);
  emit(v ? 'open' : 'close');
};

const close = () => setOpen(false);

const onMaskClick = () => {
  emit('click-modal');
  if (props.closeOnClickModal) close();
};

const entry: DrawerEntry = { id: Symbol('drawer'), isOpen: () => props.modelValue, close, openSeq: -1 };
/** 统一 ESC 栈用的稳定 id（与 Dialog 的栈共享，导入弹窗盖在抽屉上时先关弹窗） */
const overlayId = `drawer:${useId()}`;

const onKey = (e: KeyboardEvent) => {
  if (e.key !== 'Escape' || !props.modelValue || !props.closeOnPressEscape) return;
  // 栈顶 = 当前打开层中 openSeq 最大者；只有它响应，嵌套一次 Esc 只关最上层
  let top: DrawerEntry | undefined;
  for (const item of drawerStack) {
    if (item.isOpen() && (!top || item.openSeq > top.openSeq)) top = item;
  }
  // 还要确保没有更上层的 Dialog 盖着（Dialog 也注册进同一个 overlay 栈）
  if (top?.id === entry.id && isTopOverlay(overlayId)) {
    e.stopPropagation();
    close();
  }
};

/* ---------- 滚动锁 ---------- */

const lock = () => {
  if (typeof document === 'undefined') return;
  if (scrollLockCount++ === 0) document.body.style.overflow = 'hidden';
};
const unlock = () => {
  if (typeof document === 'undefined') return;
  if (--scrollLockCount <= 0) {
    scrollLockCount = 0;
    document.body.style.overflow = '';
  }
};
let locked = false;

watch(
  () => props.modelValue,
  (open) => {
    if (open) {
      entry.openSeq = ++drawerSeq;
      pushOverlay(overlayId);
    } else {
      removeOverlay(overlayId);
    }
    if (open && props.lockScroll && !locked) {
      lock();
      locked = true;
    } else if (!open && locked) {
      unlock();
      locked = false;
    }
  },
  { immediate: true },
);

// 窗口变小：把拖宽的抽屉收回来，避免撑出屏幕
const onWindowResize = () => {
  if (!isFluid.value && currentWidth.value > viewportMax()) currentWidth.value = viewportMax();
};

onMounted(() => {
  syncWidth();
  drawerStack.push(entry);
  window.addEventListener('keydown', onKey);
  window.addEventListener('resize', onWindowResize);
  if (props.modelValue && props.lockScroll && !locked) {
    lock();
    locked = true;
  }
});

onBeforeUnmount(() => {
  const i = drawerStack.indexOf(entry);
  if (i >= 0) drawerStack.splice(i, 1);
  removeOverlay(overlayId);
  window.removeEventListener('keydown', onKey);
  window.removeEventListener('resize', onWindowResize);
  window.removeEventListener('pointermove', onResizeMove, true);
  if (locked) {
    unlock();
    locked = false;
  }
});

defineExpose({
  open: () => setOpen(true),
  close,
  resetWidth,
  getWidth: () => currentWidth.value,
  bodyEl: () => bodyRef.value,
  panelEl: () => panelRef.value,
});
</script>
