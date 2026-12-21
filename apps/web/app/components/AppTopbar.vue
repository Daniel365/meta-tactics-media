<template>
  <header class="sticky top-0 z-[115] flex h-14 min-h-14 items-center gap-1.5 border-b border-border bg-background/80 px-2 backdrop-blur-md supports-[backdrop-filter]:bg-background/65 sm:gap-2 sm:px-4">
    <button
      type="button"
      class="grid h-9 w-9 shrink-0 place-items-center rounded-lg text-muted-foreground hover:bg-secondary hover:text-foreground lg:hidden"
      aria-label="打开导航"
      @click="emit('toggle')"
    >
      <Menu class="h-4 w-4" />
    </button>

    <button
      type="button"
      class="hidden h-9 w-9 shrink-0 place-items-center rounded-lg text-muted-foreground hover:bg-secondary hover:text-foreground lg:grid"
      :aria-label="collapsed ? '展开侧栏' : '收起侧栏'"
      @click="emit('collapse')"
    >
      <PanelLeftClose v-if="!collapsed" class="h-4 w-4" />
      <PanelLeftOpen v-else class="h-4 w-4" />
    </button>

    <nav class="flex min-w-0 items-center gap-1.5 text-[12.5px]" aria-label="面包屑">
      <span class="flex shrink-0 items-center gap-1.5 rounded-full border border-border bg-secondary/60 px-2 py-0.5">
        <span class="h-1.5 w-1.5 rounded-full" :style="{ background: 'var(--accent)' }" />
        <span class="max-w-[14ch] truncate text-[11.5px] text-muted-foreground">{{ workspace?.name ?? 'AI自媒体工作台' }}</span>
      </span>
      <ChevronRight class="h-3 w-3 shrink-0 text-muted-foreground/60" />
      <b class="truncate font-semibold">{{ title }}</b>
    </nav>

    <div class="ml-auto flex items-center gap-1.5">
      <button
        type="button"
        class="flex h-9 items-center gap-1.5 rounded-lg border border-primary/30 bg-primary/5 px-2.5 text-[12.5px] text-primary transition-colors hover:bg-primary/10"
        :aria-label="`打开创作副驾（${isMac ? '⌘K' : 'Ctrl+K'}）`"
        @click="openCopilot('chat')"
      >
        <Sparkles class="h-3.5 w-3.5 shrink-0" />
        <span class="hidden truncate md:inline">问助手</span>
        <kbd class="hidden shrink-0 rounded border border-primary/25 px-1 py-0.5 font-mono text-[10px] lg:inline">{{ isMac ? '⌘K' : 'Ctrl K' }}</kbd>
      </button>

      <button
        type="button"
        class="flex h-9 items-center gap-2 rounded-lg border border-border bg-background px-2.5 text-[12.5px] text-muted-foreground transition-colors hover:border-ring/40 hover:text-foreground md:w-56 lg:w-64"
        role="search"
        @click="openSearch"
      >
        <Search class="h-3.5 w-3.5 shrink-0" />
        <span class="hidden truncate md:inline">搜索素材与稿件</span>
        <kbd class="ml-auto hidden shrink-0 rounded border border-border px-1 py-0.5 font-mono text-[10px] lg:inline">⌘F</kbd>
      </button>

      <div class="group/voice relative shrink-0">
        <button
          type="button"
          class="grid h-9 w-9 place-items-center rounded-lg border transition-colors"
          :class="voice.isActive.value
            ? 'border-destructive/50 bg-destructive/10 text-destructive'
            : voice.supported()
              ? 'border-border bg-background text-muted-foreground hover:border-ring/40 hover:text-foreground'
              : 'border-border bg-background text-muted-foreground/50'"
          :aria-label="voice.supported()
            ? (voice.isActive.value ? '停止语音输入' : `全局语音输入（${isMac ? '⌘⇧K' : 'Ctrl Shift K'}）`)
            : '当前浏览器不支持语音输入，点击改用输入框'"
          :aria-pressed="voice.isActive.value ? 'true' : 'false'"
          data-testid="voice-toggle"
          :title="voice.supported()
            ? (voice.isActive.value ? '停止语音输入' : `按住说话 / 轻点录音（${isMac ? '⌘⇧K' : 'Ctrl Shift K'}）`)
            : '当前浏览器不支持语音输入，点击改用输入框'"
          data-voice-button
          @click.prevent.stop="onVoiceClick"
          @pointerdown.prevent.stop="onVoicePress"
          @mousedown.prevent.stop="onVoicePress"
          @pointerup.stop="onVoiceRelease"
          @mouseup.stop="onVoiceRelease"
        >
          <MicOff v-if="voice.isActive.value" class="h-4 w-4" />
          <Mic v-else class="h-4 w-4" />
        </button>
        <!-- 悬浮提示：把触发键与两种手势说清楚，避免用户不知道怎么按 -->
        <div
          role="tooltip"
          class="pointer-events-none absolute right-0 top-full z-50 mt-2 w-[252px] rounded-lg border border-border bg-background p-3 text-left opacity-0 shadow-xl transition-opacity group-hover/voice:opacity-100 group-focus-within/voice:opacity-100"
        >
          <div class="flex items-center gap-1.5 text-[12px] font-semibold text-foreground">
            <Mic class="h-3.5 w-3.5" />全局语音输入
          </div>
          <p class="mt-1.5 text-[11px] leading-relaxed text-muted-foreground">
            按住按钮，或按
            <kbd class="rounded border border-border bg-secondary px-1 font-mono text-[10px] text-foreground">{{ isMac ? '⌘⇧K' : 'Ctrl Shift K' }}</kbd>
            ，说话后松开即自动发送。
          </p>
          <p class="mt-1 text-[11px] leading-relaxed text-muted-foreground">
            轻点一下开始、再点一下停止，文字只回填到输入框、不发送。
          </p>
          <p v-if="!voice.supported()" class="mt-1 text-[11px] leading-relaxed text-destructive">
            当前浏览器不支持，点击改用输入框输入。
          </p>
        </div>
      </div>

      <ProgressCenter />

      <Button variant="primary" class="h-9 shrink-0 rounded-lg" @click="open = true">
        <Plus class="h-4 w-4" /><span class="hidden sm:inline">新建</span>
      </Button>
    </div>
  </header>

  <!-- 全局创作流水线：顶栏下方居中的悬浮胶囊，展示全部配置环节，替代侧栏「创作流程」菜单 -->
  <div class="pointer-events-none sticky top-14 z-[114] flex justify-center px-4 pt-2">
    <PipelineContextBar />
  </div>

  <!-- 搜索面板 -->
  <Dialog v-model="searchOpen" title="搜索素材与稿件" description="输入关键词，回车在素材库里检索。">
    <form class="grid gap-3" @submit.prevent="doSearch">
      <div class="flex items-center gap-2 rounded-lg border border-input px-3">
        <Search class="h-4 w-4 shrink-0 text-muted-foreground" />
        <div class="min-w-0 flex-1">
          <Input v-model="keyword" autofocus placeholder="标题、正文关键词或作者" class="h-10 bg-transparent" smart target-id="global.search" :supports-ai="false" field-hint="全局搜索" />
        </div>
      </div>
      <div class="flex flex-wrap gap-1.5">
        <button v-for="s in suggestions" :key="s" type="button" class="rounded-full border border-border px-2.5 py-1 text-[11.5px] text-muted-foreground hover:border-ring/40 hover:text-foreground" @click="keyword = s">{{ s }}</button>
      </div>
      <div class="flex justify-end"><Button variant="primary" type="submit">搜索</Button></div>
    </form>
  </Dialog>

  <!-- 新建任务 -->
  <Dialog v-model="open" title="新建任务" description="从常用任务、榜单热点或采集工具直接开始。" class="sm:max-w-2xl">
    <div class="grid gap-5">
      <section v-for="g in groups" :key="g.title" class="grid gap-2">
        <h3 class="font-mono text-[10.5px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">{{ g.title }}</h3>
        <div class="grid gap-1.5 sm:grid-cols-2">
          <button
            v-for="item in g.items"
            :key="item.label"
            type="button"
            class="group grid gap-0.5 rounded-lg border border-border px-3 py-2 text-left transition-colors hover:border-ring/50 hover:bg-secondary"
            @click="runTask(item)"
          >
            <strong class="text-[12.5px] font-semibold leading-snug">{{ item.label }}</strong>
            <small v-if="item.hint" class="text-[10.5px] leading-snug text-muted-foreground">{{ item.hint }}</small>
          </button>
        </div>
      </section>
    </div>
  </Dialog>

  <!-- 全局语音监听浮层（状态机驱动） -->
  <VoiceOverlay
    :visible="['waking', 'listening', 'transcribing', 'submitted', 'speaking'].includes(voice.phase.value)"
    :phase="voice.phase.value"
    :interim="voice.interim.value"
    :final-text="voice.finalText.value"
    :push-to-talk="voice.pushToTalk.value"
    @press="voice.pressToTalk('push-to-talk')"
    @release="onVoiceRelease"
    @confirm="onVoiceConfirm"
    @retry="voice.retry()"
    @cancel="voice.abort('已取消')"
  />
</template>

<script setup lang="ts">
import { ChevronRight, Menu, Mic, MicOff, PanelLeftClose, PanelLeftOpen, Plus, Search, Sparkles } from 'lucide-vue-next';
import { openCopilot } from '~/composables/useCopilot';
import { usePipeline } from '~/composables/usePipeline';
import { registerAgenticVoiceBridge } from '~/composables/useAgenticCopilot';
import { useVoiceAssistant, disposeVoiceAssistant } from '~/composables/useVoiceAssistant';
import VoiceOverlay from '~/components/voice/VoiceOverlay.vue';

defineProps<{ title: string; collapsed?: boolean }>();
const emit = defineEmits<{ toggle: []; collapse: [] }>();

const workspace = useWorkspace();
const route = useRoute();
const isMac = ref(false);
const keyword = ref('');
const open = ref(false);
const searchOpen = ref(false);
const voice = useVoiceAssistant();

const onVoiceConfirm = async () => {
  const phase = voice.phase.value;
  if (phase === 'listening') {
    // 浮层「说完，发送」= 停止录音并停在 transcribing 让用户核对定稿；
    // stop() 默认回 idle 是给输入框长按用的，这里必须 keepConfirm=true。
    await voice.stop(true);
    // stop 完成后进入 transcribing，等待用户二次确认；无文本则已回 idle
  } else if (phase === 'transcribing') {
    await voice.confirm();
  }
};

/** 按住说话：按下唤醒、松手发送；pointer 与 mouse 事件做一次性去重 */
let voicePointerHeld = false;
/** 按下时刻：用于区分「按住说话」与「轻点录音」 */
let voicePressedAt = 0;
/** 轻点手势会同时触发 click：标记跳过同一次手势的 click */
let suppressNextVoiceClick = false;
/** 轻点阈值：小于它视为点按（tap-to-record），大于等于视为按住说话 */
const TAP_THRESHOLD_MS = 280;
const onVoicePress = () => {
  if (voicePointerHeld) return;
  voicePointerHeld = true;
  voicePressedAt = Date.now();
  // 无语音 API 时立即走键盘降级：不让按钮先抢走副驾输入框焦点导致面板收起
  if (!voice.supported()) {
    voicePointerHeld = false;
    void voice.toggle('button');
    return;
  }
  // 已经在轻点录音中：这一下是「停止」，不要重新唤醒（否则会把自己切回按住说话）
  const phase = voice.phase.value;
  if ((phase === 'listening' || phase === 'transcribing') && !voice.pushToTalk.value) return;
  void voice.pressToTalk('push-to-talk');
};
const onVoiceRelease = () => {
  if (!voicePointerHeld) return;
  voicePointerHeld = false;
  const held = Date.now() - voicePressedAt;
  if (held < TAP_THRESHOLD_MS) {
    // 轻点：后续 click 事件由这次手势产生，跳过，避免刚开始就被当成「停止」
    suppressNextVoiceClick = true;
    const p = voice.phase.value;
    if ((p === 'listening' || p === 'transcribing') && !voice.pushToTalk.value) {
      // 第二次轻点 = 停止并回填文字（不自动发送）
      void voice.finishTap();
    } else {
      // 第一次轻点 = 切成持续监听，松手不停止
      voice.setTapMode();
    }
    return;
  }
  void voice.releaseToTalk();
};
const onVoiceClick = () => {
  // PTT 走 pointerdown/up；无 API 的降级已由 onVoicePress 同步处理。
  // 轻点手势产生的 click 已在 onVoiceRelease 处理过，这里跳过以免刚唤醒就停止。
  if (suppressNextVoiceClick) {
    suppressNextVoiceClick = false;
    return;
  }
  const p = voice.phase.value;
  if (p === 'idle') {
    // 纯 click 入口（键盘回车 / 无障碍激活 / 脚本点击）：直接进轻点录音
    if (!voice.supported()) {
      void voice.toggle('button');
      return;
    }
    void voice.pressToTalk('push-to-talk').then(() => voice.setTapMode());
    return;
  }
  if ((p === 'listening' || p === 'transcribing') && !voice.pushToTalk.value) {
    void voice.finishTap();
  }
};

/** 语音按钮的外部点击排除由 CopilotDock 自行判断；此处不再 stopPropagation，
 *  否则 window 捕获阶段会拦截按钮自身的 pointerdown，导致按住说话无法唤醒。 */

/** 打开搜索时用 URL ?q= 回填，关闭后清空；搜索词在结果页由 sources.vue 回显 */
const openSearch = () => {
  keyword.value = String(route.query.q ?? '');
  searchOpen.value = true;
};

const suggestions = ['口播开头', '低粉爆款', 'AI 选题', '公众号排版'];
const groups = [
  {
    title: '常用',
    items: [
      { label: '一键找选题', hint: '用已采榜单和口播研究选题', to: '/sources' },
      { label: '按选题写文案', hint: '新建一条流水线从零开始，不带旧稿', to: '/writing?mode=original', freshPipeline: true },
      { label: '文案改写', hint: '新建一条流水线，贴原稿按定位改成三版', to: '/writing?mode=rewrite', freshPipeline: true },
      { label: '自己的账号复盘', hint: '打开未完成记录，单条重试', to: '/publish' },
      { label: '爆款衍生与热点切入', hint: '用已采榜单和口播研究选题', to: '/repurpose' },
      { label: '公众号长文', to: '/repurpose' },
    ],
  },
  {
    title: '榜单热点',
    items: [
      { label: '低粉爆款', to: '/sources' },
      { label: '今日选题', to: '/sources?view=topics' },
      { label: '视频热榜', hint: '查看已采作品排行', to: '/sources' },
      { label: '上升热点', to: '/sources' },
      { label: '高点赞率', to: '/sources' },
      { label: '趋势榜', to: '/sources' },
    ],
  },
  {
    title: '采集工具',
    items: [
      { label: '关键词搜索', to: '/sources' },
      { label: '多条链接导入', to: '/sources' },
      { label: '视频封面出图', to: '/cover' },
      { label: 'IP 风格分析', to: '/styles' },
      { label: '补提失败任务', hint: '打开未完成记录，单条重试', to: '/tasks' },
      { label: '积分与账单', to: '/billing' },
    ],
  },
];

const creatingTask = ref(false);
const runTask = async (item: any) => {
  if (creatingTask.value) return;
  open.value = false;
  // 新建写稿必须先建一条空流水线并带 content 进入：
  // 否则流程条/进度中心仍显示主推旧线标题，成稿草稿也会串到上一条。
  if (item.freshPipeline) {
    creatingTask.value = true;
    try {
      const wsId = String(workspace.value?.id ?? (await ensureWorkspace())?.id ?? '');
      const threadId = wsId ? await usePipeline(wsId).create() : '';
      if (threadId) {
        const sep = item.to.includes('?') ? '&' : '?';
        await navigateTo(`${item.to}${sep}content=${encodeURIComponent(threadId)}&from=pipeline`);
        return;
      }
      notify('新建流水线失败，请重试');
      return;
    } catch (e: any) {
      notify(e?.message ?? '新建流水线失败，请重试');
      return;
    } finally {
      creatingTask.value = false;
    }
  }
  navigateTo(item.to);
};

const doSearch = () => {
  const q = keyword.value.trim();
  if (!q) return;
  searchOpen.value = false;
  navigateTo(`/sources?q=${encodeURIComponent(q)}`);
};

const isEditableTarget = (t: EventTarget | null) => {
  const el = t as HTMLElement | null;
  if (!el) return false;
  const tag = el.tagName?.toLowerCase();
  return tag === 'input' || tag === 'textarea' || el.isContentEditable === true;
};
const isVoiceHotkey = (e: KeyboardEvent) => (e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'k';

/** 快捷键按住保持：keydown 唤醒（忽略 repeat），keyup 松手提交；输入框内不误触发 */
let hotkeyHeld = false;
const onKey = (e: KeyboardEvent) => {
  if (e.isComposing) return;
  if (isVoiceHotkey(e)) {
    // 全局语音热键：输入框聚焦时也要能用（副驾面板打开时焦点天然在输入框）。
    // ⌘/Ctrl+Shift+K 是显式组合键，不与普通打字冲突，不因可编辑目标而吞掉。
    e.preventDefault();
    e.stopPropagation();
    if (e.repeat || hotkeyHeld) return;
    hotkeyHeld = true;
    void voice.pressToTalk('hotkey');
    return;
  }
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f' && !isEditableTarget(e.target)) {
    e.preventDefault();
    openSearch();
  } else if (e.key === 'Escape' && voice.isActive.value) {
    e.preventDefault();
    voice.abort('已取消');
  }
};
const onKeyUp = (e: KeyboardEvent) => {
  if (e.key.toLowerCase() === 'k' && hotkeyHeld) {
    hotkeyHeld = false;
    void voice.releaseToTalk();
  }
};

const onVisibility = () => {
  if (document.hidden && voice.isActive.value) voice.abort('页面隐藏，已取消');
};

onMounted(() => {
  isMac.value = /Mac|iPhone|iPad/.test(navigator.platform);
  registerAgenticVoiceBridge(voice.bridge);
  // 捕获阶段监听：副驾 composer 在输入框内对 keydown 调 stopPropagation，
  // 冒泡阶段收不到 ⌘/Ctrl+Shift+K；捕获阶段先于 composer 处理，保证全局热键在输入框聚焦时也可用。
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('keyup', onKeyUp, true);
  document.addEventListener('visibilitychange', onVisibility);
});
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey, true);
  window.removeEventListener('keyup', onKeyUp, true);
  document.removeEventListener('visibilitychange', onVisibility);
  registerAgenticVoiceBridge(null);
  disposeVoiceAssistant();
});
watch(searchOpen, (v) => {
  if (!v) keyword.value = '';
});
</script>
