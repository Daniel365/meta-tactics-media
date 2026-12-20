/**
 * 三 bug 真机回归（浏览器侧）：复制 / 一句话成片 / 产物验证
 *
 * 用法（从项目根）：
 *   ego-browser nodejs < e2e/bugfix-three-spec.mjs
 *
 * 分工（重要）：
 *   ego 的 nodejs 运行时对 127.0.0.1 的 fetch / http 请求会被挂住（无响应、不报错），
 *   所以凡是「直接打 API」的契约断言都放在 e2e/api-contract.mjs，用宿主机 node 跑。
 *   这里只放必须经过真实浏览器的用例：DOM、剪贴板、点击确认、产物验证。
 *
 * 覆盖点：
 *   B1 复制助手回复 —— 曾经因为 id 体系错位（assistant-<turnId> vs msg-N）静默失败
 *   B3 一句话成片 —— 曾经模型不出 tool_calls 只回固定话术；确认链还曾漏传 confirmed 导致第二步永不执行
 */
import { BASE, API, launch, gotoApp, makeRunner } from '/Applications/MyWork/meta-tactics/meta-tactics-media/e2e/ego-harness.mjs';

const WS = 'f4a0b135053e435cbc28156140a8c8a2';
const ONE_SHOT = 'deepseek flash 4.1 1214 它来了，听说媲美 gemini 4 neon，最强黑马，帮我做成视频';

/**
 * 打开创作副驾并等到输入框就绪。
 * dev 模式下首屏 hydration 比生产构建慢，固定 700ms 会偶发拿不到 #copilot-composer-input，
 * 所以这里改成轮询等待，而不是猜一个睡眠时间。
 */
async function openCopilot(page, { timeout = 15000 } = {}) {
  const deadline = Date.now() + timeout;
  let clicked = 'none';
  while (Date.now() < deadline) {
    const has = await page.evaluate(() => !!document.getElementById('copilot-composer-input'));
    if (has) return clicked;
    const clickedNow = await page.evaluate(() => {
      const pill = [...document.querySelectorAll('button')].find((b) =>
        /展开创作副驾/.test(b.getAttribute('aria-label') ?? ''),
      );
      if (pill) { pill.click(); return 'pill'; }
      const btn = [...document.querySelectorAll('button')].find((b) =>
        (b.getAttribute('aria-label') ?? '') === '打开创作副驾',
      );
      if (btn) { btn.click(); return 'header'; }
      return 'none';
    });
    if (clickedNow !== 'none') clicked = clickedNow;
    await page.waitForTimeout(400);
  }
  throw new Error(`副驾没打开（最后一次入口=${clicked}）`);
}

async function main() {
  const { browser, page, task } = await launch('bugfix3');
  const R = makeRunner('bugfix-three');

  try {
    /* ============ B3：一句话成片（真机） ============ */
    await R.run('B3-4', '真机一句话成片：两张确认卡 → 真实 MP4 落盘', async () => {
      await gotoApp(page, '/today');
      await openCopilot(page);
      await page.evaluate((msg) => {
        const ta = document.getElementById('copilot-composer-input');
        ta.focus(); ta.value = msg; ta.dispatchEvent(new Event('input', { bubbles: true }));
      }, ONE_SHOT);
      await page.waitForTimeout(150);
      await page.evaluate(() => {
        document.getElementById('copilot-composer-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }));
      });

      let jobId = null;
      for (let round = 1; round <= 4 && !jobId; round++) {
        let has = false;
        for (let i = 0; i < 80; i++) {
          has = await page.evaluate(() => !!document.querySelector('[data-confirm]'));
          if (has) break;
          await page.waitForTimeout(500);
        }
        if (!has) break;
        await page.evaluate(() => {
          const card = document.querySelector('[data-confirm]');
          [...card.querySelectorAll('button')].find((b) => /确认执行/.test(b.textContent ?? ''))?.click();
        });
        for (let i = 0; i < 120; i++) {
          const s = await page.evaluate(() => ({
            jobId: window.__METADREAM_COPILOT_LAST_JOB__ ?? null,
            hasConfirm: !!document.querySelector('[data-confirm]'),
          }));
          if (s.jobId) { jobId = s.jobId; break; }
          if (i > 6 && !s.hasConfirm) break;
          await page.waitForTimeout(500);
        }
      }
      if (!jobId) throw new Error('走完确认链也没拿到成片 jobId（第二步 produceVideo 没有真正执行）');
      console.log(`     jobId=${jobId}`);

      // 用页面自己的登录态查任务。注意：不能把整个轮询塞进一次 page.evaluate ——
      // 单次 evaluate 默认 15s 超时，渲染动辄 30s+，会被判成超时失败。
      // 这里每次只查一次状态，轮询节奏由宿主机控制。
      const wsId = await page.evaluate(async () => {
        const wsList = await fetch('/api/workspaces').then((r) => r.json()).catch(() => null);
        return (wsList?.items ?? wsList ?? [])[0]?.id ?? null;
      });
      if (!wsId) throw new Error('页面里拿不到当前工作区');

      let job = null;
      for (let i = 0; i < 60; i++) {
        job = await page.evaluate(async ([ws, jid]) => {
          try {
            return await fetch(`/api/workspaces/${ws}/production/jobs/${jid}`).then((r) => r.json());
          } catch (e) {
            return { error: String(e) };
          }
        }, [wsId, jobId]);
        if (job?.status === 'success' || job?.status === 'failed') break;
        await page.waitForTimeout(2000);
      }
      if (job?.status !== 'success') throw new Error(`成片任务未成功：${JSON.stringify(job).slice(0, 300)}`);
      const out = job.result?.output ?? job.output;
      if (!out || !/\.mp4$/.test(out)) throw new Error(`没有产出 mp4：${JSON.stringify(job).slice(0, 300)}`);
      if (!(job.result?.size > 100_000)) throw new Error(`mp4 太小，疑似占位文件：${job.result?.size}`);
      if (!(job.result?.duration > 5)) throw new Error(`时长异常：${job.result?.duration}`);
      console.log(`     ws=${wsId} ${job.result.size} bytes / ${job.result.duration}s / ${job.result.segments} 段`);
      console.log(`     ${out}`);
    });

    /* ============ B1：复制（真机） ============ */
    await R.run('B1-1', '点助手回复的复制按钮，剪贴板里真的出现助手正文', async () => {
      await gotoApp(page, '/today');
      const opened = await openCopilot(page);

      // 先把 clipboard.writeText 换成捕获器：验证「点了按钮之后到底写进去了什么」
      await page.evaluate(() => {
        window.__copied = [];
        const stub = { writeText: async (t) => { window.__copied.push(String(t)); }, readText: async () => window.__copied.at(-1) ?? '' };
        try { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: stub }); }
        catch { navigator.clipboard = stub; }
      });

      // 发一句话成片，等 turn 出来（这条路有 assistantText，才有助手侧复制按钮）
      await page.evaluate((msg) => {
        const ta = document.getElementById('copilot-composer-input');
        ta.focus();
        ta.value = msg;
        ta.dispatchEvent(new Event('input', { bubbles: true }));
      }, ONE_SHOT);
      await page.waitForTimeout(200);
      await page.evaluate(() => {
        const ta = document.getElementById('copilot-composer-input');
        ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }));
      });

      // 等助手侧操作条出现（data-message-id 以 assistant- 开头，title=复制）
      let btnReady = false;
      for (let i = 0; i < 40; i++) {
        btnReady = await page.evaluate(() =>
          !!document.querySelector('[data-message-actions] button[title="复制"][aria-label*="助手回复"]'),
        );
        if (btnReady) break;
        await page.waitForTimeout(300);
      }
      // 该用例同时是回归点：等待确认期间助手正文与复制入口必须可见（旧实现整块被 v-if="turn.outcome" 挡住）
      const visibleWhileConfirm = await page.evaluate(() => ({
        turnStatus: [...document.querySelectorAll('[data-turn-id]')].map((e) => e.getAttribute('data-status')),
        hasAssistantText: !!document.querySelector('[data-layer="L2-text"], [data-layer="L2"]'),
        surfaceText: (document.querySelector('[data-copilot-surface]')?.innerText ?? '').replace(/\s+/g, ' ').slice(0, 200),
      }));
      console.log(`     等待确认期可见性=${JSON.stringify(visibleWhileConfirm)}`);
      if (!visibleWhileConfirm.hasAssistantText) {
        throw new Error(`等待确认期间看不到助手说的话：${visibleWhileConfirm.surfaceText}`);
      }
      const snapshot = await page.evaluate(() => ({
        turns: [...document.querySelectorAll('[data-turn-id]')].map((e) => ({
          id: e.getAttribute('data-turn-id'),
          status: e.getAttribute('data-status'),
        })),
        assistantActions: [...document.querySelectorAll('[data-message-actions]')].map((e) => e.getAttribute('data-message-id')),
      }));
      if (!btnReady) throw new Error(`没等到助手侧复制按钮：${JSON.stringify(snapshot)}`);

      // 真点按钮（opacity-0 只是视觉隐藏，仍可点击）
      await page.evaluate(() => {
        document.querySelector('[data-message-actions] button[title="复制"][aria-label*="助手回复"]').click();
      });
      await page.waitForTimeout(500);

      const copied = await page.evaluate(() => ({
        list: window.__copied,
        bodyHasToast: document.body.innerText.includes('已复制'),
      }));
      console.log(`     turns=${JSON.stringify(snapshot.turns)} assistantActions=${JSON.stringify(snapshot.assistantActions)}`);
      console.log(`     copied=${JSON.stringify(copied.list).slice(0, 200)} toast=${copied.bodyHasToast}`);
      if (!copied.list.length) throw new Error('点了复制按钮但剪贴板里没写入任何内容（仍是静默失败）');
      const text = String(copied.list.at(-1));
      if (text.length < 4) throw new Error(`复制到的文本过短：${JSON.stringify(text)}`);
      // 助手侧绝不能复制成用户自己的提问
      if (text === ONE_SHOT) throw new Error('复制助手回复却拿到了用户原文');
      if (!/出片|口播稿|先生成/.test(text)) throw new Error(`复制到的不是助手正文：${text.slice(0, 80)}`);
    });

    await R.run('B1-2', '等待确认期间助手正文块真实存在于 DOM（修复前整块被挡住）', async () => {
      await gotoApp(page, '/today');
      await openCopilot(page);
      await page.evaluate((msg) => {
        const ta = document.getElementById('copilot-composer-input');
        ta.focus(); ta.value = msg; ta.dispatchEvent(new Event('input', { bubbles: true }));
      }, ONE_SHOT);
      await page.waitForTimeout(150);
      await page.evaluate(() => {
        document.getElementById('copilot-composer-input').dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }),
        );
      });

      // 等到 awaiting_confirm：这一刻最考验「助手说的话有没有被显示」
      let status = null;
      for (let i = 0; i < 60; i++) {
        status = await page.evaluate(() => {
          const turn = document.querySelector('[data-turn-id]');
          return {
            status: turn?.getAttribute('data-status') ?? null,
            hasConfirm: !!document.querySelector('[data-confirm]'),
            hasL2Text: !!document.querySelector('[data-layer="L2-text"]'),
            hasAssistantActions: !!document.querySelector('[data-message-actions] button[title="复制"][aria-label*="助手回复"]'),
            text: (document.querySelector('[data-layer="L2-text"]')?.innerText ?? '').replace(/\s+/g, ' ').slice(0, 120),
          };
        });
        if (status.hasConfirm) break;
        await page.waitForTimeout(500);
      }
      console.log(`     ${JSON.stringify(status)}`);
      if (status.status !== 'awaiting_confirm') throw new Error(`没进入等待确认状态：${JSON.stringify(status)}`);
      if (!status.hasL2Text) throw new Error('等待确认期间没有渲染助手正文块（data-layer="L2-text"）');
      if (!status.text) throw new Error('助手正文块是空的');
      if (!status.hasAssistantActions) throw new Error('等待确认期间助手侧没有复制入口');
    });

    await R.shot(page, 'final');
  } finally {
    await R.done(browser);
  }
}

async function __w(){ await main(); }
__w().then(()=>{}, (e)=>{ console.error(e); process.exit(1); });
