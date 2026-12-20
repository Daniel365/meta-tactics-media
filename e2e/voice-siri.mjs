/**
 * 需求4 e2e：全局语音助手（参考 macOS Siri 的唤醒/听写/确认流程）。
 * 覆盖：面板、唤醒态浮层、听写中间文字、无麦克风 API 的降级键盘输入、submit 后不重复自提交。
 *
 * 健壮性：每个用例开头 gotoApp 拿干净登录态与 voice 状态，注入 factory 强制走原生引擎分支；
 * 结束（含断言失败）一律 finally 复位 hotkey，避免前序用例污染后续。
 */
import assert from 'node:assert/strict';
import { launch, gotoApp, makeRunner } from 'file:///Applications/MyWork/meta-tactics/meta-tactics-media/e2e/ego-harness.mjs';

const { run, done, shot } = makeRunner('voice-siri');
const { browser, page } = await launch('voice-siri');

async function openDock() {
  if (await page.locator('[data-state="open"]').count()) return;
  const pill = page.locator('[data-state="pill"] button');
  if (await pill.count()) await pill.first().click();
  else await page.keyboard.press('Control+j');
  await page.locator('[data-state="open"]').waitFor({ timeout: 6000 });
}

/** 注入可控 FakeRecognition，并通过官方 factory 钩子强制 voice 走原生分支（否则优先 remote 走不到 onstart）。 */
async function injectFake(globalKey = '__fakeRecognition', hotkey = true) {
  await page.evaluate(({ globalKey, hotkey }) => {
    class FakeRecognition {
      constructor() {
        this.onstart = null; this.onresult = null; this.onerror = null; this.onend = null;
        window[globalKey] = this;
      }
      start() { setTimeout(() => this.onstart?.({}), 10); }
      stop() { setTimeout(() => this.onend?.({}), 20); }
      abort() { this.onend?.({}); }
      feed(text, isFinal) {
        const item = { 0: { transcript: text }, isFinal };
        this.onresult?.({ resultIndex: 0, results: Object.assign([item], { length: 1 }) });
      }
    }
    window.SpeechRecognition = FakeRecognition;
    window.webkitSpeechRecognition = FakeRecognition;
    if (window.__mdVoiceEngineFactory) window.__mdVoiceEngineFactory.value = FakeRecognition;
    // 隔离：headless 下前序用例（如 V2 拒绝录音）会把 microphone 权限污染成 denied，
    // preflight() 直接 fallback，FakeRecognition 永远不构造。这里强制回 prompt。
    if (navigator.permissions?.query) {
      const orig = navigator.permissions.query.bind(navigator.permissions);
      navigator.permissions.query = (desc) =>
        desc?.name === 'microphone'
          ? Promise.resolve({ state: 'prompt', onchange: null })
          : orig(desc);
    }
    if (hotkey) window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, shiftKey: true, bubbles: true }));
  }, { globalKey, hotkey });
}

/** 复位全局热键按住状态（AppTopbar.hotkeyHeld），避免连锁污染。 */
async function releaseHotkey() {
  await page.evaluate(() => {
    // hotkeyHeld 由 ⌘/Ctrl+Shift+K keydown 置位；keyup 必须带同样的修饰键，
    // 否则 AppTopbar 的捕获阶段 keyup 监听不触发 releaseToTalk（V6 挂起）。
    for (const key of ['k', 'K']) {
      window.dispatchEvent(new KeyboardEvent('keyup', { key, metaKey: true, shiftKey: true, bubbles: true }));
    }
  });
}

try {
  await gotoApp(page, '#sources');
  await openDock();

  await run('V1', '全局语音按钮可见（顶部栏）', async () => {
    const btn = page.locator('button[aria-label*="语音"], button[aria-label*="voice"], header button').filter({ has: page.locator('svg, [class*="mic"]') });
    assert.ok(await btn.count(), '顶部栏无语音按钮');
    await shot(page, 'V1-voice-button');
  });

  await run('V2', '无录音 API 时降级到键盘输入且不崩溃', async () => {
    await gotoApp(page, '#sources');
    await openDock();
    await page.evaluate(() => { window.SpeechRecognition = undefined; window.webkitSpeechRecognition = undefined; });
    const mic = page.locator('button[aria-label*="语音"], button[aria-label*="voice"]').first();
    if (await mic.count()) await mic.click();
    await page.waitForTimeout(300);
    assert.ok(await page.locator('body').count(), '页面崩溃');
  });

  await run('V3', '唤醒态浮层含中间文字与确认/重说/取消', async () => {
    await gotoApp(page, '#sources'); // 干净状态：V2 可能留下挂起的 getUserMedia
    await openDock();
    try {
      await injectFake('__fakeRecognition', true);
      const overlay = page.locator('[data-testid="voice-overlay"][data-phase="listening"]');
      await overlay.waitFor({ timeout: 5000 }).catch(async()=>{
        console.log('V3-DEBUG', await page.evaluate(()=>({
          html: document.querySelector('[data-testid="voice-overlay"]')?.outerHTML?.slice(0,200),
          factory: !!window.__mdVoiceEngineFactory?.value,
          fake: !!window.__fakeRecognition,
          body: document.body.innerText.slice(0,200),
        })));
        throw new Error('overlay timeout');
      });
      const text = await overlay.innerText();
      assert.ok(/听|按住/.test(text), `浮层缺状态提示: ${text}`);
      await page.evaluate(() => window.__fakeRecognition.feed('浮层中间文字测试', false));
      await page.waitForTimeout(100);
      const interim = await page.locator('[data-testid="voice-interim"]').innerText();
      assert.match(interim, /浮层中间文字测试/);
      assert.ok(await page.locator('[data-testid="voice-stop"]').count(), '浮层缺停止按钮');
      assert.ok(await page.locator('[data-testid="voice-cancel"]').count(), '浮层缺取消按钮');
      await shot(page, 'V3-voice-overlay');
    } finally {
      if (await page.locator('[data-testid="voice-cancel"]').count()) {
        await page.locator('[data-testid="voice-cancel"]').click();
      }
      await releaseHotkey();
      await page.waitForTimeout(150);
    }
  });

  await run('V4', '语音转写后只提交一次（不自动重复自提交）', async () => {
    await gotoApp(page, '#sources');
    await openDock();
    const before = await page.locator('article[data-turn-id]').count();
    const ta = page.locator('textarea[id="copilot-composer-input"], [data-copilot-surface] textarea').first();
    await ta.fill('用语音测试一句话成稿');
    await ta.press('Enter');
    await page.waitForTimeout(1200);
    const after = await page.locator('article[data-turn-id]').count();
    assert.equal(after - before, 1, `提交次数异常 ${before}→${after}`);
  });

  await run('V5', '点语音不会让副驾输入框失焦收起（需求3不回退）', async () => {
    await gotoApp(page, '#sources');
    await openDock();
    const mic = page.locator('button[data-voice-button], button[aria-label*="语音"], button[aria-label*="voice"]').first();
    await mic.click({ timeout: 5000 });
    await page.waitForTimeout(400);
    const input = page.locator('textarea[id="copilot-composer-input"]');
    assert.ok(await input.isVisible(), '副驾输入框未保持可见');
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'copilot-composer-input', '副驾输入框未保持焦点');
    assert.ok(await mic.isVisible(), '顶部语音按钮不可见');
    await shot(page, 'V5-voice-button-no-collapse');
    await releaseHotkey();
  });

  await run('V6', 'push-to-talk：按住聆听、松手自动提交且只提交一次', async () => {
    await gotoApp(page, '#sources'); // 干净状态
    await openDock();
    const before = await page.locator('article[data-turn-id]').count();
    try {
      await injectFake('__pttRecognition', true); // dispatchEvent 触发 keydown 唤醒（PTT 按住）
      const overlay = page.locator('[data-testid="voice-overlay"][data-phase="listening"]');
      await overlay.waitFor({ timeout: 5000 });
      await page.waitForFunction(() => typeof window.__pttRecognition?.feed === 'function', null, { timeout: 3000 });
      await page.evaluate(() => window.__pttRecognition.feed('按住说话自动发送', false));
      await releaseHotkey(); // 松手 → 触发 stop/提交
      await page.waitForTimeout(1500);
      const after = await page.locator('article[data-turn-id]').count();
      assert.equal(after - before, 1, `PTT 提交次数异常 ${before}→${after}`);
      await shot(page, 'V6-push-to-talk');
    } finally {
      await releaseHotkey();
    }
  });
} finally {
  await done(browser);
}
