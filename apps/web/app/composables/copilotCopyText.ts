/**
 * 复制文本解析：把「各种 id 形态」归一成真正要复制的那段文字。
 *
 * 抽成纯函数的原因：这段逻辑出过一个很难发现的 bug——助手回复永远复制不出来，
 * 因为 id 体系有三套并存，而旧实现只认其中一套，落空后静默 return false，
 * 用户看到的是「按钮点了没反应」。放进纯函数才能脱离浏览器直接测。
 *
 * 三套 id：
 *   msg-N                常规消息。用户消息的 id 就是 turn.messageId（形如 msg-12）
 *   assistant-<turnId>   CopilotTurnBlock 用 'assistant-' + turn.id 合成助手消息 id
 *   turn-xxx             直接传 turn.id（openTurns 里持有的就是它）
 */

export interface CopyTextMessage {
  id: string;
  content?: string;
}

export interface CopyTextTurn {
  id: string;
  messageId?: string;
  userText?: string;
  assistantText?: string;
  outcome?: { summary?: string };
}

export interface CopyTextResult {
  text: string;
  /** 命中的是哪一路，便于排查与日志 */
  source: 'message' | 'assistant-text' | 'outcome-summary' | 'user-text' | 'none';
  /** 为空时给用户看的提示语，调用方负责弹出 */
  reason?: string;
}

const EMPTY_REASON = '这条内容还没生成完，暂时没有可复制的文字';

export function resolveCopyText(
  rawId: string,
  messages: CopyTextMessage[],
  turns: CopyTextTurn[],
): CopyTextResult {
  const raw = String(rawId ?? '');
  if (!raw) return { text: '', source: 'none', reason: EMPTY_REASON };

  const isAssistant = raw.startsWith('assistant-');
  const bare = isAssistant ? raw.slice('assistant-'.length) : raw;

  // ① 消息表直配：raw 与 bare 都试，因为消息 id 可能是 msg-N，也可能被外部传入时带了前缀
  const msg = messages.find((m) => m.id === raw) ?? messages.find((m) => m.id === bare);
  if (msg && (msg.content ?? '').length > 0) {
    return { text: msg.content ?? '', source: 'message' };
  }

  // ② 按 turn 解析：assistant-<turnId> 与 turnId 都能命中 turn 本体
  const turn =
    turns.find((t) => t.id === bare) ??
    turns.find((t) => t.id === raw) ??
    (isAssistant ? undefined : turns.find((t) => t.messageId === raw));

  if (turn) {
    // 用户消息 id 命中的 turn 先复制用户原文，不能退成助手回复
    if (!isAssistant && turn.messageId === raw && (turn.userText ?? '').length > 0) {
      return { text: turn.userText ?? '', source: 'user-text' };
    }
    if ((turn.assistantText ?? '').length > 0) {
      return { text: turn.assistantText ?? '', source: 'assistant-text' };
    }
    if ((turn.outcome?.summary ?? '').length > 0) {
      return { text: turn.outcome?.summary ?? '', source: 'outcome-summary' };
    }
    // 用户消息：assistant 前缀的 id 不该退回用户原文，否则「复制助手回复」会复制成自己的提问
    if (!isAssistant && (turn.userText ?? '').length > 0) {
      return { text: turn.userText ?? '', source: 'user-text' };
    }
  }

  return { text: '', source: 'none', reason: EMPTY_REASON };
}
