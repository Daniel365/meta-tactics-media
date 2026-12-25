/**
 * 元弈全能输入框 v1.0.0（2026-12-25）— 智能目标 insert 共用实现。
 * Input / Textarea 原各写一份近重复 insert，抽到这里；单行/多行差异只有 append 分隔符。
 * 中文输入法组合（composition）期间不插入，等 compositionend 后再补插，避免拼音未上屏错位。
 */
import type { SmartInsertMode } from '~/composables/useSmartInputTargets';

export function createSmartInsert(el: HTMLInputElement | HTMLTextAreaElement, kind: 'input' | 'textarea') {
  let pending: { text: string; mode: SmartInsertMode } | null = null;

  const doInsert = (text: string, mode: SmartInsertMode = 'at-cursor') => {
    const start = el.selectionStart ?? el.value.length;
    const end = el.selectionEnd ?? start;
    let from = start;
    let to = end;
    let insertText = text;
    if (mode === 'replace' || mode === 'replace-selection') { from = 0; to = el.value.length; }
    if (mode === 'append') {
      from = el.value.length;
      to = el.value.length;
      insertText = (el.value ? (kind === 'textarea' ? '\n' : ' ') : '') + text;
    }
    const joinerRe = kind === 'textarea' ? /[\s\n]$/ : /\s$/;
    const leadRe = kind === 'textarea' ? /^[\s\n]/ : /^\s/;
    if (mode === 'at-cursor' && start === end && start > 0 && !joinerRe.test(el.value.slice(0, start)) && !leadRe.test(text)) {
      insertText = ' ' + text;
    }
    el.setRangeText(insertText, from, to, 'end');
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };

  return (text: string, mode: SmartInsertMode = 'at-cursor') => {
    if (el.dataset.composing === '1') {
      pending = { text, mode };
      el.addEventListener('compositionend', () => {
        if (pending) { const p = pending; pending = null; doInsert(p.text, p.mode); }
      }, { once: true });
      return;
    }
    doInsert(text, mode);
  };
}
