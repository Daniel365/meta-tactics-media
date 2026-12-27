/**
 * 全局语音助手（P0）：单例状态机 + 唯一 Web Speech 适配层
 *
 * idle → waking → listening → transcribing → submitted → speaking → idle
 * 横切 abort：abort() 丢弃文本（调用 recognition.abort()），stop() 提交文本（返回转写）。
 * P1/P2 预留：tts / multiLanguage / externalEngine 接口位；本文件只实现 P0 行为。
 */
import { computed, reactive, shallowRef } from 'vue';
import { notify } from './useSession';
import { openAgent } from './useAgentEntry';
import { useAgentStore } from '~/stores/agent';

/** 语音定稿统一进个人 Agent：回填草稿或直接委托，后端分流 */
const setAgentDraft = (text: string) => { useAgentStore().draft = text; };
const sendAgentMessage = (text: string) => useAgentStore().sendMessage(text); 
import { bindSmartInputFocus, getActiveSmartInput } from './useSmartInputTargets';
import { useRemoteTranscribe, remoteTranscribeSupported, configureRemoteTranscribe } from './useRemoteTranscribe';

if (typeof window !== 'undefined') bindSmartInputFocus();

/**
 * 语音转写文本统一分发：
 * 有聚焦的智能输入框 → 回填到该输入框（at-cursor，绝不自动发送），返回 handled=true；
 * 没有 → 返回 handled=false，由各调用点保持旧的副驾兼容行为。
 */
function deliverTranscript(text: string): { handled: boolean } {
  const target = getActiveSmartInput();
  if (target) {
    target.insert(text, 'at-cursor');
    return { handled: true };
  }
  return { handled: false };
}

export type VoicePhase = 'idle' | 'waking' | 'listening' | 'transcribing' | 'submitted' | 'speaking' | 'abort';
export type VoiceSource = 'hotkey' | 'button' | 'bridge' | 'voice' | 'test' | 'push-to-talk';

/** 单例响应式状态：AppTopbar 与浮层、桥接必须共享同一份状态 */
const state = reactive({
  phase: 'idle' as VoicePhase,
  interim: '',
  finalText: '',
  error: null as string | null,
  reason: '',
  source: '' as VoiceSource | '',
  startedAt: 0,
  /** 按住说话：区分主动松手提交与点停止进入二次确认 */
  pushToTalk: false,
});

/** recognition 实例：shallowRef 避免 Vue 深度代理原生事件对象 */
const recognition = shallowRef<any>(null);
let wakeSeq = 0;
let autoConfirmTimer: ReturnType<typeof setTimeout> | null = null;
let fallbackFocusTimer: ReturnType<typeof setTimeout> | null = null;
let bindingCleanup: (() => void) | null = null;
/** 测试注入点：e2e 可注入 fake SpeechRecognition 构造器验证状态机 */
export const voiceEngineFactory = shallowRef<((opts: { lang: string; continuous: boolean; interimResults: boolean }) => any) | null>(null);
/** e2e 测试钩子：注入假识别引擎，验证状态机/PTT，不依赖浏览器麦克风权限 */
if (typeof window !== 'undefined') (window as any).__mdVoiceEngineFactory = voiceEngineFactory;

const exposed = {
  phase: computed(() => state.phase),
  interim: computed(() => state.interim),
  finalText: computed(() => state.finalText),
  error: computed(() => state.error),
  reason: computed(() => state.reason),
  startedAt: computed(() => state.startedAt),
  pushToTalk: computed(() => state.pushToTalk),
};

const clearAutoConfirm = () => {
  if (autoConfirmTimer) {
    clearTimeout(autoConfirmTimer);
    autoConfirmTimer = null;
  }
};
const clearFallbackFocus = () => {
  if (fallbackFocusTimer) {
    clearTimeout(fallbackFocusTimer);
    fallbackFocusTimer = null;
  }
};
const setPhase = (next: VoicePhase) => {
  state.phase = next;
};

const getCtor = () => {
  const injected = voiceEngineFactory.value;
  if (injected) return injected;
  if (typeof window === 'undefined') return null;
  return (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition || null;
};

export const voiceSupported = () =>
  (remoteTranscribeSupported() || Boolean(getCtor())) &&
  (typeof window === 'undefined' || window.isSecureContext !== false);

// setup 阶段注入 apiBase（远程转写端点），避免在事件回调中调用 useRuntimeConfig。
if (typeof window !== 'undefined') {
  try { configureRemoteTranscribe(String(useRuntimeConfig().public.apiBase || '/api')); }
  catch { /* 无 Nuxt 上下文（如单测）时用默认 /api */ }
}

/**
 * 降级：语音根本没能用 = 没产生任何文本 = 绝不弹 Agent、绝不自动发送、绝不抢焦点。
 * 只把 reason 以 toast 提示给用户（如"麦克风权限被拒绝，请在浏览器地址栏允许后重试"），
 * 让用户自己决定去开权限还是改用键盘，而不是在用户还没说话时自作主张弹一个 Agent 对话窗。
 * 注：真正说完话、拿到定稿文本后的去向（回填 smart 输入框 / 回填副驾）由 confirm/toggle/onend 各自负责，与此处无关。
 */
const fallbackToKeyboard = (reason: string, opts?: { notify?: boolean }) => {
  clearAutoConfirm();
  // 降级=本轮没产生文本：必须兑现 stop() 的等待 Promise（传空串），
  // 否则等待 stop() 返回值的调用方（如输入框长按松手）会永久挂起。
  settleStop('');
  bindingCleanup?.();
  bindingCleanup = null;
  recognition.value = null;
  state.error = reason;
  state.reason = reason;
  state.interim = '';
  state.finalText = '';
  state.pushToTalk = false;
  setPhase('idle');
  clearFallbackFocus();
  if (opts?.notify !== false) notify(reason);
};

const preflight = async (): Promise<string | null> => {
  if (typeof window === 'undefined') return '当前环境不支持语音识别，请用键盘输入';
  if (!window.isSecureContext) return '语音识别需要 HTTPS 或 localhost，请用键盘输入';
  // 主引擎是 MediaRecorder + 后端转写：没有 SpeechRecognition 也照样能用。
  // 只有「测试注入引擎」或「原生兜底」才要求 Ctor 存在。
  const canRemote = !voiceEngineFactory.value && remoteTranscribeSupported();
  const Ctor = getCtor();
  if (!canRemote && !Ctor) return '当前浏览器不支持语音识别，请用键盘输入';
  try {
    if (navigator.permissions?.query) {
      const status = await navigator.permissions.query({ name: 'microphone' as PermissionName });
      if (status.state === 'denied') return '麦克风权限被拒绝，请在浏览器地址栏允许后重试';
    }
  } catch { /* 权限 API 不可用时继续由引擎自行决定 */ }
  return null;
};

/** 卸载单个 recognition 的事件绑定，避免 end/error 回调残留到下一次唤醒 */
function unbindRecognition(r: any) {
  if (!r) return;
  r.onstart = null;
  r.onresult = null;
  r.onerror = null;
  r.onend = null;
  try { r.abort?.(); } catch { /* noop */ }
}

function teardownEngine({ abort = true } = {}) {
  clearAutoConfirm();
  bindingCleanup?.();
  bindingCleanup = null;
  const r = recognition.value;
  recognition.value = null;
  if (r && abort) {
    try { r.abort?.(); } catch { /* noop */ }
  }
}

/** stop() 的 Promise：resolve 当前定稿文本；引擎 end 时兑现 */
let stopResolve: ((text: string) => void) | null = null;
function settleStop(text: string) {
  const resolve = stopResolve;
  stopResolve = null;
  resolve?.(text);
  return text;
}

function bindRecognition(r: any, seq: number, resolveReady: () => void, rejectReady: (err: Error) => void) {
  let finalText = '';
  let interimText = '';
  let ready = false;
  let intentionalEnd = false;

  const syncPreview = () => {
    state.interim = [finalText, interimText].filter(Boolean).join(' ').trim();
  };

  r.lang = 'zh-CN';
  r.continuous = false; // once 语义：Chrome 静音强制 end 不再被当作用户提交
  r.interimResults = true;
  r.maxAlternatives = 1;

  r.onstart = () => {
    if (seq !== wakeSeq) return;
    if (!ready) {
      ready = true;
      setPhase('listening');
      resolveReady();
    }
  };

  r.onresult = (event: any) => {
    if (seq !== wakeSeq) return;
    let finals = '';
    let interims = '';
    for (let i = Number(event?.resultIndex ?? 0); i < (event?.results?.length ?? 0); i++) {
      const item = event.results[i];
      const text = String(item?.[0]?.transcript ?? '').trim();
      if (!text) continue;
      if (item.isFinal) finals += `${text} `;
      else interims += `${text} `;
    }
    if (finals) finalText = `${finalText}${finals}`.trim();
    interimText = interims.trim();
    syncPreview();
  };

  r.onerror = (event: any) => {
    if (seq !== wakeSeq) return;
    const code = String(event?.error ?? 'unknown');
    // no-speech/aborted 内部消化；仅真正的错误才降级
    if (code === 'no-speech' || code === 'aborted') {
      r.onend?.();
      return;
    }
    const reasonMap: Record<string, string> = {
      'not-allowed': '麦克风权限被拒绝，请在浏览器地址栏允许后重试',
      'service-not-allowed': '麦克风服务不可用，请用键盘输入',
      network: '语音识别服务网络异常，请用键盘输入',
      'audio-capture': '未检测到麦克风，请用键盘输入',
    };
    const reason = reasonMap[code] ?? `语音识别失败（${code}），请用键盘输入`;
    settleStop('');
    if (!ready) rejectReady(new Error(reason));
    else fallbackToKeyboard(reason);
  };

  r.onend = () => {
    if (seq !== wakeSeq) return;
    if (!ready) {
      ready = true;
      setPhase('listening');
      resolveReady();
    }
    const text = [finalText, interimText].filter(Boolean).join(' ').trim();
    state.finalText = text;
    state.interim = '';
    if (intentionalEnd) {
      bindingCleanup = null;
      recognition.value = null;
      r.onresult = null;
      r.onend = null;
      r.onerror = null;
      r.onstart = null;
      if (!text) {
        // 0 结果自动 abort：不提交、不残留监听
        bindingCleanup = null;
        recognition.value = null;
        abort('没有识别到内容');
        return;
      }
      setPhase('transcribing');
      settleStop(text);
      return;
    }
    // 非用户 end（Chrome 强制 end / 用户说完停顿）：绝不自动提交。
    // 按住说话 → 进 transcribing 等松手 confirm；轻点（tap）→ 直接回填输入框可编辑，不发送。
    if (text) {
      state.finalText = text;
      if (state.pushToTalk) {
        setPhase('transcribing');
        settleStop(text);
      } else {
        if (!deliverTranscript(text).handled) {
          setAgenticCopilotInput(text);
          openAgenticCopilot('chat');
        }
        state.finalText = '';
        state.interim = '';
        setPhase('idle');
      }
    } else {
      // 0 结果：abort 清理实例，不提交、不残留
      bindingCleanup = null;
      recognition.value = null;
      abort('没有识别到内容');
      return;
    }
    bindingCleanup = null;
    recognition.value = null;
  };

  bindingCleanup = () => {
    try { r.onstart = null; r.onresult = null; r.onerror = null; r.onend = null; } catch { /* noop */ }
  };

  // 标记用户主动 stop：必须在 recognition.stop() 之前置位
  (r as any).__mdStop = () => {
    intentionalEnd = true;
    try { r.stop(); } catch { r.onend?.(); }
  };

  return {
    userStop: () => (r as any).__mdStop(),
    forceAbort: () => { intentionalEnd = false; unbindRecognition(r); },
  };
}

let engineHandle: ReturnType<typeof bindRecognition> | null = null;

/** 唤醒：权限/HTTPS 预检 → 创建引擎 → listening；失败走键盘降级 */
async function wake(source: VoiceSource = 'button', opts?: { lang?: string; continuous?: boolean }): Promise<void> {
  if (state.phase === 'waking' || state.phase === 'listening' || state.phase === 'transcribing') return;
  const seq = ++wakeSeq;
  clearAutoConfirm();
  clearFallbackFocus();
  state.error = null;
  state.reason = '';
  state.source = source;
  state.interim = '';
  state.finalText = '';
  // 按住说话：pointer PTT 与 Cmd/Ctrl+Shift+K 快捷键都是 keydown 唤醒/keyup 发送
  state.pushToTalk = source === 'push-to-talk' || source === 'hotkey';
  setPhase('waking');

  const problem = await preflight();
  if (seq !== wakeSeq) return;
  if (problem) {
    fallbackToKeyboard(problem);
    return;
  }

  // 主引擎：MediaRecorder 录音 + 后端 faster-whisper 转写（稳定、离线可用、中文准）。
  // 仅当没有测试注入引擎时才走主引擎；原生 SpeechRecognition 留作不支持录音时的兜底。
  const useRemote = !voiceEngineFactory.value && remoteTranscribeSupported();
  if (useRemote) {
    const remote = useRemoteTranscribe();
    try {
      // 先请求麦克风权限并起录音，再进入 listening（跳过 2500ms 的引擎事件超时）。
      // onPartial：录音期间每 ~3s 的增量转写结果写进 state.interim，全局浮层实时上屏。
      await remote.start((text) => {
        if (seq !== wakeSeq) return;
        state.interim = text;
      });
      if (seq !== wakeSeq) { remote.cancel(); return; }
      setPhase('listening');
      // 绑定一次性的 stop/abort：由 stop()/abort() 调用。
      engineHandle = {
        userStop: () => {
          // 松手立刻进 transcribing：转写要几秒，先给用户「识别中…」反馈，别让人以为卡死/关掉了。
          setPhase('transcribing');
          // 远端 stop 走异步转写；把结果交给 settleStop。
          remote.stop().then((text) => {
            if (seq !== wakeSeq) return;
            state.finalText = text;
            if (!text) {
              // 保留 remote.error（后端明确原因）优先，避免吞成通用文案。
              fallbackToKeyboard(remote.error.value || '没有识别到内容，请靠近麦克风再说一次');
            } else {
              settleStop(text);
            }
          }).catch((e) => {
            // 后端明确原因（静音/麦克风没声音/识别失败）原样 toast，让用户知道下一步做什么。
            if (seq === wakeSeq) fallbackToKeyboard(e instanceof Error ? e.message : String(e));
          });
        },
        forceAbort: () => remote.cancel(),
      };
    } catch (e) {
      if (seq !== wakeSeq) return;
      fallbackToKeyboard(`语音识别启动失败：${e instanceof Error ? e.message : String(e)}`);
    }
    return;
  }

  const Ctor = getCtor();
  if (!Ctor) {
    fallbackToKeyboard('当前浏览器不支持语音识别，请用键盘输入');
    return;
  }
  let r: any;
  try {
    r = new Ctor();
  } catch (e) {
    fallbackToKeyboard(`语音识别启动失败：${String(e)}`);
    return;
  }
  if (seq !== wakeSeq) {
    unbindRecognition(r);
    return;
  }
  recognition.value = r;
  state.startedAt = Date.now();
  const ready = new Promise<void>((resolve, reject) => {
    engineHandle = bindRecognition(r, seq, resolve, reject);
  });
  try {
    r.start();
    await Promise.race([
      ready,
      new Promise<void>((_, reject) => setTimeout(() => reject(new Error('语音引擎启动超时')), 2500)),
    ]);
  } catch (e) {
    if (seq !== wakeSeq) return;
    fallbackToKeyboard(`语音识别启动失败：${e instanceof Error ? e.message : String(e)}`);
  }
}

/**
 * 用户主动提交：调用 recognition.stop()（保留结果），返回转写文本。
 * @param keepConfirm 全局 PTT 松手要停在 transcribing 等二次确认；输入框长按回填则直接回 idle。
 */
async function stop(keepConfirm = false): Promise<string> {
  if (state.phase !== 'listening' && state.phase !== 'transcribing') return state.finalText || '';
  if (!recognition.value && !engineHandle) return settleStop(state.finalText || state.interim || '');
  const textPromise = new Promise<string>((resolve) => { stopResolve = resolve; });
  engineHandle?.userStop();
  const text = await textPromise;
  state.finalText = text;
  state.interim = '';
  // 输入框长按等调用方不走 confirm()：直接回 idle，避免按钮一直转。
  // 全局 PTT 传 keepConfirm=true 停在 transcribing，由 releaseToTalk 判断是否 confirm。
  if (!keepConfirm) setPhase('idle');
  return text;
}

/** 丢弃：调用 recognition.abort()，绝不提交 */
function abort(reason = '已取消') {
  wakeSeq++;
  clearAutoConfirm();
  engineHandle?.forceAbort();
  engineHandle = null;
  teardownEngine({ abort: true });
  settleStop('');
  state.interim = '';
  state.finalText = '';
  state.error = null;
  state.reason = reason;
  state.pushToTalk = false;
  setPhase('idle');
}

/** 重说：abort 丢弃后重新唤醒 */
async function retry(): Promise<void> {
  abort('重新监听');
  await wake('button');
}

/** 确认：把定稿文本交给唯一提交口 sendAgenticCopilot */
async function confirm(): Promise<void> {
  const text = state.finalText.trim();
  if (!text) {
    abort('没有识别到内容');
    return;
  }
  clearAutoConfirm();
  engineHandle?.forceAbort();
  engineHandle = null;
  teardownEngine({ abort: true });
  state.finalText = '';
  state.interim = '';
  state.pushToTalk = false;
  setPhase('submitted');
  // 有聚焦的智能输入框：回填到该输入框，不自动发送
  if (deliverTranscript(text).handled) {
    setPhase('idle');
    return;
  }
  // 否则进我的 Agent 并发送委托
  setAgentDraft(text);
  try {
    await sendAgentMessage(text);
    void openAgent('chat'); 
    // P1 接口位：turnDone → speaking（TTS 开关开启时）
    setPhase('idle');
  } catch (e) {
    state.error = `语音提交失败：${String(e)}`;
    setPhase('idle');
  }
}

/** 等待引擎从 waking 真正进入 listening；PTT 快速按放时 wake 还在跑 preflight/start */
async function waitForListening(timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  while (state.phase === 'waking' && Date.now() - start < timeoutMs) {
    await new Promise((r) => setTimeout(r, 30));
  }
}

/** toggle：listening/transcribing 时 stop；其余唤醒 */
async function toggle(source: VoiceSource = 'button'): Promise<void> {
  if (state.phase === 'listening' || state.phase === 'transcribing') {
    const text = await stop();
    // tap-to-record：点一下开始、再点一下停止，文字回填输入框但不自动发送（对齐 ChatGPT/Claude）
    if (text && !state.pushToTalk) {
      if (!deliverTranscript(text).handled) {
        setAgentDraft(text);
        void openAgent('chat');
      }
      state.finalText = '';
      state.interim = '';
      state.pushToTalk = false;
      setPhase('idle');
    }
  } else if (state.phase === 'waking') {
    abort();
  } else {
    await wake(source);
  }
}

/** 轻点：把这一轮从「按住说话」切成「持续监听」，松手不 stop、不提交 */
function setTapMode(): void {
  if (state.phase === 'waking' || state.phase === 'listening') state.pushToTalk = false;
}

/** 轻点停止：stop 后把文本回填输入框（可编辑），不自动发送 */
async function finishTap(): Promise<void> {
  const text = await stop();
  const final = String(text ?? '').trim();
  if (!final) {
    abort('没有识别到内容');
    return;
  }
  if (!deliverTranscript(final).handled) {
    setAgentDraft(final);
    void openAgent('chat');
  }
  state.finalText = '';
  state.interim = '';
  state.pushToTalk = false;
  setPhase('idle');
}

/**
 * 按住说话（push-to-talk）：按下唤醒，松手 stop + confirm 一次提交。
 * 幂等：同一轮只发送一次；无 API/无权限时 wake 自行走键盘降级，松手不崩溃。
 * 快速按放：若松手时还在 waking（preflight/start 未完成），先等引擎进入 listening 再 stop，
 * 否则 stop() 在 waking 阶段直接返回空文本，phase 停在 waking → 丢字且不发送。
 */
let releaseSeq = 0;
async function pressToTalk(source: VoiceSource = 'push-to-talk'): Promise<void> {
  await wake(source);
}
async function releaseToTalk(): Promise<void> {
  const seq = ++releaseSeq;
  if (state.phase === 'waking') await waitForListening();
  if (seq !== releaseSeq) return;
  // tap 模式：松手不停止，继续听；由用户再点一次或说完停顿收尾
  if (!state.pushToTalk && state.phase === 'listening') return;
  if (state.phase === 'waking' || state.phase === 'listening' || state.phase === 'transcribing') {
    await stop(true); // 全局 PTT 松手保留 transcribing，供下方确认
  }
  if (seq !== releaseSeq) return;
  // 仅按住说话松手自动发送；点「说完，发送」仍停在 transcribing 等二次确认
  if (state.pushToTalk && state.phase === 'transcribing') await confirm();
}

/** 注册到 copilot 工具桥的 adapter：start 唤醒并等待用户 stop，stop 返回 Promise<string> */
const bridge = {
  async start(opts?: { lang?: string; continuous?: boolean }): Promise<string> {
    await wake('bridge', opts);
    return stop(); // 等用户说完；resolve 定稿文本
  },
  async stop(): Promise<string> {
    if (state.phase === 'listening' || state.phase === 'transcribing') return await stop();
    return state.finalText || '';
  },
  abort: () => abort('桥接取消'),
};

/** P1/P2 预留接口（不实现） */
export const voiceExtensions = {
  /** P1：TTS 播报开关 + barge-in，当前只记录状态 */
  tts: { enabled: false, speak: (_text: string) => Promise.resolve(), stop: () => {} },
  /** P1：多语言切换，当前固定 zh-CN */
  language: { current: 'zh-CN', set: (_lang: string) => {} },
  /** P2：可替换 STT 引擎工厂（WebSocket 流式） */
  externalEngine: null as null | ((opts: any) => any),
};

export function useVoiceAssistant() {
  return {
    ...exposed,
    isActive: computed(() => state.phase === 'listening' || state.phase === 'transcribing' || state.phase === 'waking'),
    supported: voiceSupported,
    wake,
    stop,
    abort,
    confirm,
    retry,
    toggle,
    pressToTalk,
    releaseToTalk,
    setTapMode,
    finishTap,
    bridge,
    /** 测试钩子：直接注入中间/定稿文本，不改变状态机语义 */
    __testFeed(text: string, final = false) {
      if (final) state.finalText = text;
      else state.interim = text;
    },
  };
}

/** 卸载清理：置 idle、abort 引擎、清定时器。供组件 onBeforeUnmount 调用 */
export function disposeVoiceAssistant() {
  abort('组件卸载');
  clearFallbackFocus();
}
