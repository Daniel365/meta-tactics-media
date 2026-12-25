<template>
  <span ref="rootRef" class="voice-input inline-flex items-center" @pointerdown.stop>
    <!-- 触发按钮：长按持续识别 / 点按开始再点结束。可通过 trigger slot 自定义外观 -->
    <slot name="trigger" :recording="active" :disabled="disabled" :start="onTriggerDown">
      <button
        ref="btnRef"
        type="button"
        class="inline-flex h-6 w-6 items-center justify-center rounded-md text-muted transition-colors hover:bg-selected hover:text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:opacity-50"
        :class="active ? 'bg-red-500/10 text-red-500' : ''"
        :aria-label="active ? '停止语音输入' : ariaLabel"
        :title="active ? hintText : (trigger === 'tap-toggle' ? '点按开始/停止语音输入' : '按住说话，文字实时填入；松手定稿')"
        :aria-pressed="active"
        :disabled="disabled"
        :data-testid="testId"
        @pointerdown.stop.prevent="onTriggerDown"
      >
        <Loader2 v-if="starting || phaseLabel === 'requesting' || phaseLabel === 'transcribing'" class="h-3.5 w-3.5 animate-spin" />
        <Square v-else-if="active && (tapToggleOn || trigger === 'tap-toggle')" class="h-3 w-3 fill-current" />
        <Mic v-else class="h-3.5 w-3.5" :class="active ? 'animate-pulse' : ''" />
      </button>
    </slot>

    <!-- 实时转写浮层：录音期间显示当前已识别文字（Teleport 到 body 避免被窄操作栏/对话框裁剪） -->
    <Teleport to="body">
      <transition name="voice-input-fade">
        <slot v-if="active && interimStyle !== 'hidden'" name="interim" :text="liveText" :is-final="false">
          <div
            class="pointer-events-none fixed z-[200] rounded-lg border border-border bg-popover px-3 py-2 text-left text-[12.5px] leading-snug text-popover-foreground shadow-lg"
            :style="popStyle"
            data-testid="input-voice-live"
            role="status"
            aria-live="polite"
          >
            <div class="flex items-start gap-1.5">
              <span v-if="!liveText" class="mt-1 inline-block h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-red-500"></span>
              <span class="min-w-0 break-words">{{ liveText || '正在听…' }}<span v-if="liveText" class="ml-0.5 inline-block animate-pulse text-primary">▍</span></span>
            </div>
            <div class="mt-1 pl-3 text-[10.5px] text-muted-foreground"><slot name="hint">{{ hintText }}</slot></div>
          </div>
        </slot>
      </transition>
    </Teleport>

    <span v-if="active" class="sr-only" role="status" aria-live="polite">{{ hintText }}</span>
  </span>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, useId, watch } from 'vue';
import { Loader2, Mic, Square } from 'lucide-vue-next';
import { useVoiceRecorder, type RecorderPhase } from '~/composables/useVoiceRecorder';
import {
  acquireVoiceInput,
  isVoiceInputHolder,
  onVoiceInputPreempt,
  releaseVoiceInput,
  type VoiceInputToken,
} from '~/composables/voiceInputCoordinator';
import { getSmartInput } from '~/composables/useSmartInputTargets';
import { notify } from '~/composables/useSession';

type InsertMode = 'at-cursor' | 'replace-selection' | 'append' | 'replace';
type TriggerMode = 'press-and-hold' | 'tap-toggle';

const props = withDefaults(defineProps<{
  /** v-model 写值（Copilot 等直接持有业务值的场景） */
  modelValue?: string;
  value?: string;
  /** smart target 写值（Input/Textarea 经 InputActions 接入）：写回该目标 DOM，走标准 input 事件同步 Vue v-model */
  targetId?: string;
  disabled?: boolean;
  id?: string;
  testId?: string;
  anchor?: 'input' | 'textarea';
  trigger?: TriggerMode;
  insertMode?: InsertMode;
  strategy?: 'interim-live' | 'final-only';
  interimStyle?: 'overlay' | 'hidden';
  maxDurationMs?: number;
  autoSubmit?: boolean;
  ariaLabel?: string;
  priority?: number;
  /** 实时文字浮层的定位锚点（CSS 选择器）；缺省用 targetId 或触发按钮。Copilot 传 #copilot-composer-input */
  anchorSelector?: string;
}>(), {
  modelValue: '', value: '', targetId: '', disabled: false,
  anchor: 'input', trigger: 'press-and-hold', insertMode: 'at-cursor',
  strategy: 'interim-live', interimStyle: 'overlay', maxDurationMs: 60000,
  autoSubmit: false, ariaLabel: '长按语音输入', priority: 0, anchorSelector: '',
});

const emit = defineEmits<{
  'update:modelValue': [value: string];
  'update:value': [value: string];
  'interim-change': [text: string];
  finalized: [text: string];
  submitted: [text: string];
  'recording-change': [recording: boolean];
  cancelled: [reason: string];
  error: [message: string];
}>();

const autoId = useId();
const instanceId = computed(() => props.id || props.targetId || String(autoId));
const btnTestId = computed(() => props.testId || 'input-voice-btn');

const recorder = useVoiceRecorder({ maxDurationMs: props.maxDurationMs });
const rootRef = ref<HTMLElement | null>(null);
const btnRef = ref<HTMLButtonElement | null>(null);
const active = ref(false);
const starting = ref(false);
const liveText = ref('');
const phaseLabel = ref<RecorderPhase>('idle');
const tapToggleOn = ref(false);
const pointerIsTouch = ref(false);
const popStyle = ref<Record<string, string>>({});

/** 文案随真实状态切换：等权限 / 持续监听（再点结束）/ 长按（松手定稿）/ 整理中 */
const hintText = computed(() => {
  if (starting.value || phaseLabel.value === 'requesting') return '正在开启麦克风…';
  if (phaseLabel.value === 'transcribing') return '正在整理文字…';
  if (tapToggleOn.value || props.trigger === 'tap-toggle') return '再点一次结束';
  if (pointerIsTouch.value) return '松手定稿 · 上滑取消';
  return '按住说话，松手定稿';
});

let token: VoiceInputToken | null = null;
let holding = false;
let downAt = 0;
let downY = 0;
let baseValue = '';
let baseCursor = 0;

const SWIPE_UP_PX = 60;

function getEl(): HTMLInputElement | HTMLTextAreaElement | null {
  if (!props.targetId) return null;
  const t = getSmartInput(props.targetId);
  const el = t?.el as HTMLInputElement | HTMLTextAreaElement | undefined;
  return el && 'value' in el ? el : null;
}

function currentValue(): string {
  const el = getEl();
  if (el) return el.value;
  // v-model 走 modelValue；value 作为非 v-model 场景的兼容入口。优先取有内容的那个。
  return String(props.modelValue || props.value || '');
}

let pendingWrite: string | null = null;
/** 唯一写值入口：targetId 模式走 DOM + input 事件（同步 Vue v-model），否则走 emit。
 *  组合输入（拼音未上屏）期间不写，等 compositionend 后补写最后一版，避免插入错位。 */
function writeValue(next: string) {
  const el = getEl();
  if (el) {
    if (el.dataset.composing === '1') {
      pendingWrite = next;
      el.addEventListener('compositionend', () => {
        if (pendingWrite !== null) { const v = pendingWrite; pendingWrite = null; writeValue(v); }
      }, { once: true });
      return;
    }
    if (el.value !== next) {
      el.value = next;
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }
  } else {
    emit('update:modelValue', next);
    emit('update:value', next);
  }
}

/** 基于长按开始时的基线值重建文本，interim 与 final 共用，绝不累加/丢原文。 */
function buildValue(text: string): string {
  const at = Math.min(baseCursor, baseValue.length);
  const before = baseValue.slice(0, at);
  const after = baseValue.slice(at);
  if (props.insertMode === 'replace' || props.insertMode === 'replace-selection') return text;
  if (props.insertMode === 'append') return (baseValue ? `${baseValue}\n` : '') + text;
  const joiner = before && !/\s$/.test(before) && text && !/^\s/.test(text) ? ' ' : '';
  return before + joiner + text + after;
}

function applyInterim(text: string) {
  if (!holding || !isVoiceInputHolder(token)) return;
  if (props.strategy === 'final-only') return;
  liveText.value = text;
  writeValue(buildValue(text));
  emit('interim-change', text);
}

/** 回滚临时文本到基线（取消 / 定稿前调用，避免重复）。 */
function rollbackInterim() {
  writeValue(baseValue);
  liveText.value = '';
}

function releaseToken() {
  if (token) { releaseVoiceInput(token); token = null; }
}

/** 实时浮层定位：Teleport 到 body 后用视口坐标 fixed 定位，避免被窄操作栏/对话框裁剪 */
function updatePopPos() {
  let rect: DOMRect | null = null;
  if (props.anchorSelector) {
    const a = document.querySelector(props.anchorSelector) as HTMLElement | null;
    if (a) rect = a.getBoundingClientRect();
  }
  if (!rect) {
    const el = getEl();
    if (el) rect = el.getBoundingClientRect();
  }
  if (!rect) {
    const b = btnRef.value?.getBoundingClientRect();
    if (b) rect = b;
  }
  if (!rect) return;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const width = Math.max(240, Math.min(380, Math.max(rect.width, 240)));
  const left = Math.max(8, Math.min(rect.left, vw - width - 8));
  const estH = 64;
  const above = props.anchor === 'textarea';
  let top = above ? rect.top - estH - 8 : rect.bottom + 8;
  // 首选一侧放不下时翻到另一侧（输入框贴底 / 大 textarea 占满视口）
  if (above ? top < 8 : top + estH > vh - 8) {
    top = above ? Math.min(rect.bottom + 8, vh - estH - 8) : Math.max(8, rect.top - estH - 8);
  }
  popStyle.value = {
    left: `${Math.round(left)}px`,
    top: `${Math.round(top)}px`,
    width: `${Math.round(width)}px`,
  };
}

function cleanupGlobalListeners() {
  window.removeEventListener('pointerup', onGlobalUp);
  window.removeEventListener('pointercancel', onGlobalCancel);
  window.removeEventListener('pointermove', onGlobalMove);
  window.removeEventListener('keydown', onGlobalKey, true);
  window.removeEventListener('resize', updatePopPos);
  window.removeEventListener('scroll', updatePopPos, true);
}

let swipedUp = false;
function onGlobalMove(ev: PointerEvent) {
  if (!holding) return;
  if (ev.clientY - downY < -SWIPE_UP_PX) swipedUp = true;
}

function onGlobalKey(ev: KeyboardEvent) {
  if (ev.key !== 'Escape') return;
  ev.preventDefault();
  ev.stopPropagation();
  cancel('escape');
}

async function onTriggerDown(ev?: PointerEvent) {
  // 持续监听（点按/tap-toggle/极短点击进入）时，再点一次＝停止并定稿；必须先于 holding 拦截判断
  if (holding && tapToggleOn.value) {
    tapToggleOn.value = false;
    await finish();
    return;
  }
  if (props.disabled || holding) return;

  const acquired = acquireVoiceInput(instanceId.value, props.priority);
  if (!acquired) {
    notify('其它输入框正在录音，请先结束当前录音');
    return;
  }
  token = acquired;
  holding = true;
  active.value = true;
  starting.value = true;
  tapToggleOn.value = false;
  pointerIsTouch.value = ev?.pointerType === 'touch';
  downAt = Date.now();
  downY = ev?.clientY ?? 0;
  swipedUp = false;
  baseValue = currentValue();
  baseCursor = getEl()?.selectionStart ?? baseValue.length;
  liveText.value = '';
  emit('recording-change', true);

  window.addEventListener('pointerup', onGlobalUp, { once: true });
  window.addEventListener('pointercancel', onGlobalCancel, { once: true });
  window.addEventListener('pointermove', onGlobalMove);
  window.addEventListener('keydown', onGlobalKey, true);
  window.addEventListener('resize', updatePopPos);
  window.addEventListener('scroll', updatePopPos, true);
  updatePopPos();

  try {
    await recorder.start({
      onPartial: applyInterim,
      onFinal: (text) => { if (text) emit('finalized', text); },
      onTimeout: () => { void finish(); },
      onError: (code, msg) => {
        emit('error', msg);
        notify(code === 'permission' ? msg : `语音识别失败：${msg}`);
      },
      onPhase: (p) => { phaseLabel.value = p; },
    });
    starting.value = false;
  } catch {
    starting.value = false;
    if (holding) {
      holding = false;
      tapToggleOn.value = false;
      rollbackInterim();
      active.value = false;
      liveText.value = '';
      releaseToken();
      cleanupGlobalListeners();
      emit('recording-change', false);
    }
  }
}

async function finish() {
  if (!holding) return;
  holding = false;
  tapToggleOn.value = false;
  cleanupGlobalListeners();

  // 还在等麦克风权限时结束：直接中止，避免后台录音泄漏
  if (starting.value || phaseLabel.value === 'requesting') {
    recorder.abort();
    starting.value = false;
    rollbackInterim();
    active.value = false;
    liveText.value = '';
    phaseLabel.value = 'idle';
    releaseToken();
    emit('recording-change', false);
    emit('cancelled', 'button');
    return;
  }

  let text = '';
  try {
    text = await recorder.stop();
  } catch {
    text = '';
  }
  const final = String(text ?? '').trim();
  rollbackInterim();
  active.value = false;
  liveText.value = '';
  releaseToken();
  emit('recording-change', false);

  if (!final) {
    notify('没有识别到内容，请靠近麦克风再说一次');
    emit('cancelled', 'no-speech');
    return;
  }
  writeValue(buildValue(final));
  emit('finalized', final);
  if (props.autoSubmit) emit('submitted', final);
}

function cancel(reason = 'gesture') {
  if (!holding && !tapToggleOn.value) return;
  holding = false;
  tapToggleOn.value = false;
  recorder.abort();
  starting.value = false;
  rollbackInterim();
  active.value = false;
  liveText.value = '';
  releaseToken();
  cleanupGlobalListeners();
  emit('recording-change', false);
  emit('cancelled', reason);
}

function onGlobalUp() {
  if (!holding) return;
  if (swipedUp) { cancel('gesture'); return; }
  if (props.trigger === 'tap-toggle') {
    tapToggleOn.value = true;
    return;
  }
  if (Date.now() - downAt < 250) {
    tapToggleOn.value = true; // 极短点击：切持续监听，再点一次结束
    return;
  }
  void finish();
}
function onGlobalCancel() { cancel('gesture'); }

const unwatchPreempt = onVoiceInputPreempt((id, preemptedToken) => {
  if (id === instanceId.value && token === preemptedToken) cancel('preempted');
});

watch(active, (v) => { if (v) updatePopPos(); });

onBeforeUnmount(() => {
  unwatchPreempt();
  if (holding) recorder.abort();
  releaseToken();
  cleanupGlobalListeners();
});

defineExpose({ start: onTriggerDown, stop: finish, cancel });
</script>
