/**
 * 成稿页三问题回归（ego lite）
 *
 * 用法（从项目根）：
 *   ego-browser nodejs < e2e/writing-three-fixes-spec.mjs
 *
 * 覆盖：
 *   W1 从选题点进来要带原文 —— 后端 /writing/source/:sid 支持 sources.id 与 contents.id 两种 id，
 *      前端读 ?source= / ?pkg= 回填 textarea，并给出 sourceHint
 *   W2 篇幅是胶囊单选，且与「改稿目的」共用 ChipGroup 组件（不是 select）
 *   W3 技能真的生效 —— /skills?surface=writing 有可勾选技能，请求体带 skills[]，后端注入 SKILL.md 正文
 *   W4 违禁词检测 —— 命中必拦词时 verdict=blocked，保存定稿按钮禁用
 */
import { BASE, API, launch, gotoApp, makeRunner } from '/Applications/MyWork/meta-tactics/meta-tactics-media/e2e/ego-harness.mjs';

/**
 * 工作区不能用常量：demo 账号每次登录拿到的是它自己的工作台（w_6e12…），
 * 而 DEMO_USER_ID 回落指向 f4a0…，两者不同 → 浏览器里会 403「无权访问该工作台」。
 * 这里统一走「登录拿 sid → 用同一个 sid 查工作台列表」，API 与浏览器共用同一身份。
 */
let WS = '';
let SID = '';

const post = async (path, body) => {
  const r = await fetch(`${API}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: `metadream_sid=${SID}` },
    body: JSON.stringify(body ?? {}),
  });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* 非 JSON */ }
  return { status: r.status, json, text };
};
const get = async (path) => {
  const r = await fetch(`${API}${path}`, { headers: { cookie: `metadream_sid=${SID}` } });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* 非 JSON */ }
  return { status: r.status, json, text };
};

/** 造一条带 fulltext 的选题，返回 sources.id */
const makeSource = async (url, title, fulltext) => {
  const r = await post(`/api/workspaces/${WS}/sources`, { url, title, platform: 'douyin', kind: 'work', fulltext, saved: 1 });
  if (r.status >= 400) throw new Error(`造选题失败 status=${r.status} ${r.text.slice(0, 200)}`);
  const sid = r.json?.id ?? r.json?.source?.id;
  if (!sid) throw new Error(`造选题没返回 id: ${r.text.slice(0, 200)}`);
  return sid;
};

async function main() {
  const { browser, page, task } = await launch('writing3');
  const R = makeRunner('writing-three-fixes');

  // 先确定本次会话的真实工作区
  const login = await fetch(`${API}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'demo@metadream.local' }),
  }).then((r) => r.json());
  SID = login?.sid;
  if (!SID) throw new Error('demo 登录没拿到 sid');
  const wsList = await get('/api/workspaces');
  const wsArr = Array.isArray(wsList.json) ? wsList.json : wsList.json?.workspaces ?? [];
  WS = wsArr[0]?.id ?? '';
  if (!WS) throw new Error(`拿不到工作区：${wsList.text.slice(0, 200)}`);
  console.log(`  workspace=${WS}`);

  try {
    /* ============ W1a：后端能把选题（sources.id）的原文交出来 ============ */
    await R.run('W1a', '后端 /writing/source/:sid 支持选题 id，不再 404「原稿不存在」', async () => {
      // 造一条带 fulltext 的选题，确保测的是 sources 分支而不是 contents
      const sid = await makeSource(`https://example.com/e2e-${Date.now()}`, 'E2E 选题原文带入', '这是 E2E 造出来的选题正文，用来验证从选题点进成稿页能带进原文。');

      const r = await get(`/api/workspaces/${WS}/writing/source/${sid}`);
      if (r.status !== 200) throw new Error(`status=${r.status} ${r.text.slice(0, 200)}`);
      if (r.json.kind !== 'source') throw new Error(`kind=${r.json.kind}，期望 source（说明走的是选题分支）`);
      if (!String(r.json.text ?? '').includes('E2E 造出来的选题正文')) {
        throw new Error(`原文没带出来：${JSON.stringify(r.json).slice(0, 200)}`);
      }
      if (r.json.has_fulltext !== true) throw new Error('has_fulltext 应为 true');
      console.log(`     kind=${r.json.kind} hasFulltext=${r.json.has_fulltext} len=${r.json.text.length}`);
    });

    /* ============ W1b：前端从 ?source= 进来要回填原文并给提示 ============ */
    await R.run('W1b', '前端 ?source=<选题id> 进入成稿页，原稿框被回填 + 出现带入提示', async () => {
      const sid = await makeSource(`https://example.com/e2e-ui-${Date.now()}`, 'E2E 选题 UI 带入', 'E2E_UI_MARKER 这段文字必须出现在成稿页的原稿输入框里。');

      await gotoApp(page, `writing?mode=rewrite&source=${encodeURIComponent(sid)}`);
      await page.waitForTimeout(1500);

      const hint = page.locator('[data-source-hint]');
      if (!(await hint.count())) throw new Error('没有出现 data-source-hint 提示条');
      const hintText = await hint.innerText();
      if (!/已带入/.test(hintText)) throw new Error(`提示文案不对：${hintText}`);

      const val = await page.evaluate(() => {
        const tas = [...document.querySelectorAll('textarea')];
        const hit = tas.find((t) => (t.value || '').includes('E2E_UI_MARKER'));
        return hit ? hit.value : '';
      });
      if (!val.includes('E2E_UI_MARKER')) throw new Error(`原稿框没被回填，实际值前 80 字：${val.slice(0, 80)}`);
      console.log(`     hint=${hintText.slice(0, 40)} textareaLen=${val.length}`);
    });

    /* ============ W2：篇幅是胶囊单选，且与改稿目的共用组件 ============ */
    await R.run('W2', '篇幅改成胶囊单选，与「改稿目的」同构（共用 ChipGroup），不再是下拉', async () => {
      await gotoApp(page, 'writing?mode=rewrite');
      await page.waitForTimeout(1200);

      // 篇幅组：aria-label=篇幅，里面必须是 button，且不能有 select
      const shape = await page.evaluate(() => {
        const group = document.querySelector('[role="group"][aria-label="篇幅"]');
        const goal = document.querySelector('[role="group"][aria-label="改稿目的"]');
        const label = [...document.querySelectorAll('label')].find((l) => (l.textContent || '').trim().startsWith('篇幅'));
        return {
          hasGroup: !!group,
          buttons: group ? group.querySelectorAll('button').length : 0,
          firstBtn: group?.querySelector('button')?.textContent?.trim() ?? '',
          selectedBtn: group?.querySelector('button[aria-pressed="true"]')?.textContent?.trim() ?? '',
          hasSelect: label ? !!label.querySelector('select') : false,
          goalButtons: goal ? goal.querySelectorAll('button').length : 0,
          // 两个组件的 class 结构应同源（都来自 ChipGroup 的 rounded-full）
          groupRound: group ? /rounded-full/.test(group.querySelector('button')?.className ?? '') : false,
          goalRound: goal ? /rounded-full/.test(goal.querySelector('button')?.className ?? '') : false,
        };
      });
      if (!shape.hasGroup) throw new Error('找不到 aria-label=篇幅 的胶囊组');
      if (shape.hasSelect) throw new Error('篇幅仍然是 select 下拉');
      if (shape.buttons < 3) throw new Error(`篇幅胶囊只有 ${shape.buttons} 个`);
      if (!shape.selectedBtn) throw new Error('篇幅胶囊没有选中态（aria-pressed=true）');
      if (!shape.groupRound || !shape.goalRound) throw new Error('篇幅与改稿目的的胶囊样式不同源，说明没共用组件');
      console.log(`     篇幅按钮=${shape.buttons} 选中=${shape.selectedBtn} 目的按钮=${shape.goalButtons}`);

      // 点「更短」要真的切换选中态
      const clicked = await page.evaluate(() => {
        const group = document.querySelector('[role="group"][aria-label="篇幅"]');
        const btn = [...(group?.querySelectorAll('button') ?? [])].find((b) => (b.textContent || '').includes('更短'));
        if (!btn) return false;
        btn.click();
        return true;
      });
      if (!clicked) throw new Error('点不到「更短」');
      await page.waitForTimeout(400);
      const after = await page.evaluate(() => {
        const group = document.querySelector('[role="group"][aria-label="篇幅"]');
        return group?.querySelector('button[aria-pressed="true"]')?.textContent?.trim() ?? '';
      });
      if (!/更短/.test(after)) throw new Error(`点「更短」后选中态是 ${after}`);
    });

    /* ============ W3：技能在成稿页可见、可勾选、且真的进请求体 ============ */
    await R.run('W3', '成稿页能勾选技能，请求体带 skills[]，后端按技能正文注入', async () => {
      const list = await get('/api/skills?surface=writing');
      if (list.status !== 200) throw new Error(`/api/skills?surface=writing status=${list.status}`);
      const skills = list.json?.skills ?? [];
      if (!skills.length) throw new Error('成稿环节没有任何可用技能（系统管理的 skill 依然没体现）');
      // 列表只带 bodyLength，正文走详情接口
      const withBody = await get('/api/skills');
      const rich = (withBody.json?.skills ?? []).filter((s) => (s.bodyLength ?? 0) > 20);
      if (!rich.length) throw new Error('技能没有正文，勾选了也注入不出任何内容');
      const one = await get(`/api/skills/${encodeURIComponent(rich[0].id)}`);
      if (!String(one.json?.skill?.body ?? '').trim()) throw new Error(`技能 ${rich[0].id} 详情里没有 body`);

      await gotoApp(page, 'writing?mode=rewrite');
      await page.waitForTimeout(1500);

      // 详情折叠块里要能看到技能胶囊
      const chips = await page.evaluate(() => {
        const group = document.querySelector('[role="group"][aria-label="改稿技能"]');
        return {
          exists: !!group,
          count: group ? group.querySelectorAll('button').length : 0,
          labels: group ? [...group.querySelectorAll('button')].map((b) => (b.textContent || '').trim()) : [],
        };
      });
      if (!chips.exists || chips.count === 0) throw new Error('成稿页没有可勾选的技能胶囊');
      console.log(`     技能=${chips.labels.join(' / ')}`);

      // 勾选状态要反映到请求：抓一次 POST /writing 的 body
      const captured = await page.evaluate(async (ws) => {
        const orig = window.fetch;
        let body = null;
        window.fetch = async (input, init) => {
          try {
            const url = typeof input === 'string' ? input : input?.url ?? '';
            if (/\/writing$/.test(url) && init?.method === 'POST') body = init.body;
          } catch { /* ignore */ }
          return orig(input, init);
        };
        const btn = [...document.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === '开始改写');
        btn?.click();
        await new Promise((r) => setTimeout(r, 1200));
        window.fetch = orig;
        return body;
      }, WS);
      if (!captured) throw new Error('没抓到 /writing 请求（按钮没点到或请求路径变了）');
      const parsed = JSON.parse(captured);
      if (!Array.isArray(parsed.skills)) throw new Error(`请求体没有 skills[]：${captured.slice(0, 200)}`);
      if (!parsed.skills.length) throw new Error('skills[] 是空数组，勾选的技能没传上去');
      // 后端 DTO 字段也要对齐，否则 UI 选的改稿目的依然进不了 prompt
      if (!Array.isArray(parsed.goals)) throw new Error(`请求体缺 goals[]：${captured.slice(0, 200)}`);
      if (parsed.length !== 'keep' && parsed.length !== 'shorter' && parsed.length !== 'longer') {
        throw new Error(`length=${parsed.length} 不是后端枚举值`);
      }
      console.log(`     skills=${JSON.stringify(parsed.skills)} goals=${JSON.stringify(parsed.goals)} length=${parsed.length}`);

      // 后端真的把正文拼进 system：直接问接口要「模型会收到的那段」
      const inject = await get(`/api/skills/inject-preview?surface=writing&ids=${encodeURIComponent(parsed.skills.join(','))}`);
      if (inject.status !== 200) throw new Error(`inject-preview status=${inject.status}`);
      if (!/本次必须遵循的技能/.test(inject.json.text)) throw new Error('注入串里没有「本次必须遵循的技能」段');
      if (!/开头 3 秒必须给出信息增量/.test(inject.json.text)) {
        throw new Error(`注入串里没有技能正文（只有摘要？）长度=${inject.json.length}`);
      }
      console.log(`     injectLen=${inject.json.length}`);
    });

    /* ============ W4：违禁词检测在成稿页拦得住 ============ */
    await R.run('W4', '成稿正文命中必拦词时 verdict=blocked，保存定稿被禁用', async () => {
      const r = await post(`/api/workspaces/${WS}/compliance/check`, {
        text: '全网最好的减肥产品，三天瘦十斤，保证有效，加微信 abc12345，仅限今天最后三天！',
        platforms: 'douyin,xiaohongshu',
      });
      if (r.status >= 400) throw new Error(`检测接口 status=${r.status} ${r.text.slice(0, 200)}`);
      if (r.json.verdict !== 'blocked') throw new Error(`verdict=${r.json.verdict}，期望 blocked`);
      if (!r.json.summary?.block) throw new Error('summary.block 为 0，必拦词没命中');
      const cats = [...new Set(r.json.hits.map((h) => h.category))];
      if (!cats.includes('ad-law')) throw new Error(`没命中广告法分类，实际：${cats.join(',')}`);
      console.log(`     block=${r.json.summary.block} warn=${r.json.summary.warn} 分类=${cats.join(',')}`);

      // 干净文本必须 pass，否则规则误报会让人关掉功能
      const clean = await post(`/api/workspaces/${WS}/compliance/check`, {
        text: '今天聊一个很具体的问题：为什么你的口播前三秒留不住人。我拿三个账号的后台数据说。',
        platforms: 'douyin',
      });
      if (clean.json.verdict === 'blocked') throw new Error('干净文本被判 blocked，误报');

      // UI 上：面板要渲染，且把必拦文本贴进原稿框后要真的列出命中
      await gotoApp(page, 'writing?mode=rewrite');
      await page.waitForTimeout(1200);
      const mounted = await page.evaluate(() => !!document.querySelector('[data-compliance-panel]'));
      if (!mounted) throw new Error('成稿页没有挂 CompliancePanel');

      await page.evaluate(() => {
        const ta = [...document.querySelectorAll('textarea')].find((t) => /粘贴原稿/.test(t.placeholder || ''));
        if (!ta) return;
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
        setter.call(ta, '全网最好的减肥产品，三天瘦十斤，保证有效，加微信 abc12345，仅限今天最后三天！');
        ta.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await page.waitForTimeout(1600);

      const ui = await page.evaluate(() => {
        const p = document.querySelector('[data-compliance-panel]');
        return {
          verdict: p?.querySelector('[data-compliance-verdict]')?.textContent?.trim() ?? '',
          hits: p?.querySelectorAll('[data-compliance-hits] li').length ?? 0,
        };
      });
      if (!/必拦/.test(ui.verdict)) throw new Error(`面板 verdict 文案=${ui.verdict || '(空)'}，期望含「必拦」`);
      if (ui.hits < 3) throw new Error(`面板只列了 ${ui.hits} 条命中，词库没接上`);
      console.log(`     panel verdict=${ui.verdict} hits=${ui.hits}`);
    });

    /* ============ W4b：命中必拦时定稿按钮真的 disabled ============ */
    await R.run('W4b', '有结果且命中必拦时「保存定稿」被禁用并给出拦截原因', async () => {
      // 造一条干净稿件，走「历史稿件 → 载入结果」这条真实路径拿到 result
      const mk = await post(`/api/workspaces/${WS}/writing`, {
        mode: 'original',
        topic: 'E2E 定稿拦截验证',
        text: '',
        goals: ['更适合口播'],
        length: 'keep',
      });
      if (mk.status >= 400) throw new Error(`造稿失败 status=${mk.status} ${mk.text.slice(0, 200)}`);
      const jobId = mk.json?.job_id;
      let contentId = mk.json?.content_id ?? '';
      if (!contentId && jobId) {
        for (let i = 0; i < 40 && !contentId; i += 1) {
          await new Promise((r) => setTimeout(r, 400));
          const job = await get(`/api/workspaces/${WS}/jobs/${jobId}`);
          const st = job.json?.status ?? job.json?.job?.status;
          if (st === 'done' || st === 'success' || st === 'finished') {
            contentId = job.json?.result?.content_id ?? job.json?.content_id ?? '';
          }
          if (st === 'failed' || st === 'error') throw new Error(`生成任务失败：${job.text.slice(0, 200)}`);
        }
      }
      if (!contentId) throw new Error(`任务没产出 content_id：${JSON.stringify(mk.json).slice(0, 200)}`);

      // start() 返回的 content_id 是预生成 id，落库在后台任务里完成。
      // 本机配了 AI_LOCAL_AGENT=codex 时一次生成要 30~60s（codex 超时 90s），轮询窗口必须够宽，
      // 否则会误判成「没落库」。标题也由模型生成，不能用 topic 猜，只能回查真实那一行。
      let mine = null;
      for (let i = 0; i < 180 && !mine; i += 1) {
        const one = await get(`/api/workspaces/${WS}/contents/${contentId}`);
        if (one.status === 200) mine = one.json ?? null;
        if (!mine) await new Promise((r) => setTimeout(r, 500));
      }
      if (!mine) throw new Error(`新稿件没落库（等 90s 仍未生成）：${contentId}`);

      await gotoApp(page, 'writing?mode=rewrite');
      await page.waitForTimeout(1200);
      await page.evaluate(() => {
        const btn = [...document.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === '历史稿件');
        btn?.click();
      });
      await page.waitForTimeout(900);
      const opened = await page.evaluate((title) => {
        const btns = [...document.querySelectorAll('button')].filter((b) => (b.textContent || '').includes(title));
        if (!btns.length) return false;
        btns[0].click();
        return true;
      }, String(mine.title).slice(0, 18));
      if (!opened) throw new Error(`历史稿件里找不到刚生成的稿件：${mine.title}`);
      await page.waitForTimeout(1400);

      // 切到编辑视图，把正文改成必拦文本
      await page.evaluate(() => {
        const seg = [...document.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === '编辑定稿');
        seg?.click();
      });
      await page.waitForTimeout(500);
      const filled = await page.evaluate(() => {
        const tas = [...document.querySelectorAll('textarea')].filter((t) => (t.value || '').length > 20);
        const ta = tas[tas.length - 1];
        if (!ta) return false;
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
        setter.call(ta, '全网最好的减肥产品，三天瘦十斤，保证有效，加微信 abc12345。');
        ta.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      });
      if (!filled) throw new Error('找不到可编辑的正文输入框');
      await page.waitForTimeout(1800);

      const state = await page.evaluate(() => {
        const btn = [...document.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === '保存定稿');
        const blocked = document.querySelector('[data-final-blocked]');
        const verdict = document.querySelector('[data-compliance-verdict]')?.textContent?.trim() ?? '';
        return { found: !!btn, disabled: btn?.disabled ?? null, blockedHint: !!blocked, verdict };
      });
      if (!state.found) throw new Error('找不到「保存定稿」按钮');
      if (!/必拦/.test(state.verdict)) throw new Error(`verdict 没变成必拦：${state.verdict}`);
      if (state.disabled !== true) throw new Error('命中必拦词但「保存定稿」没被禁用');
      if (!state.blockedHint) throw new Error('没有显示拦截原因');
      console.log(`     verdict=${state.verdict} disabled=${state.disabled} 拦截提示=${state.blockedHint}`);
    });
    /* ============ W5：词库扩容后的真实能力（变体 / 平台差异 / 性能 / 误报） ============ */
    await R.run('W5', '干扰符变体照样命中、平台分级真的不同、长文检测不拖慢、正常表达不误报', async () => {
      // 1) 归一化层：空格 / 零宽 / 星号 / 间隔号 / 全角空格 / 连字符 六种拆字变体都要命中
      const variants = ['最 好', '最\u200b好', '最*好', '最·好', '最\u3000好', '最-好'];
      for (const v of variants) {
        const r = await post(`/api/workspaces/${WS}/compliance/check`, { text: v, platforms: 'douyin' });
        if (r.json.verdict !== 'blocked') throw new Error(`变体「${v}」没命中，verdict=${r.json.verdict}`);
      }

      // 2) 抗干扰二次匹配：词内插数字，归一化抹不掉，靠 gapPattern 兜
      const gap = await post(`/api/workspaces/${WS}/compliance/check`, { text: '这款最1好', platforms: 'douyin' });
      if (!gap.json.hits.some((h) => h.word.includes('1'))) {
        throw new Error(`「最1好」没被抗干扰层抓到：${JSON.stringify(gap.json.hits.map((h) => h.word))}`);
      }

      // 3) 坐标必须能回切原文：hits[].index/length 给 UI 高亮用，切出来去掉干扰符要等于命中词
      const span = await post(`/api/workspaces/${WS}/compliance/check`, { text: '这款最 好，那个最*好', platforms: 'douyin' });
      const src = '这款最 好，那个最*好';
      for (const h of span.json.hits) {
        const seg = src.slice(h.index, h.index + h.length).replace(/[\s\u200b*·\u3000-]/g, '');
        if (seg !== h.word) throw new Error(`坐标错位：slice=${seg} word=${h.word} index=${h.index} len=${h.length}`);
      }

      // 4) 平台分级：同一句话，视频号必拦、知乎仅标注 —— 证明 platformOverrides 生效而不是摆设
      const probe = '这是全网最好的选择';
      const grade = {};
      for (const p of ['wechat_channels', 'douyin', 'bilibili', 'zhihu']) {
        const r = await post(`/api/workspaces/${WS}/compliance/check`, { text: probe, platforms: p });
        grade[p] = r.json.verdict;
      }
      if (grade.wechat_channels !== 'blocked') throw new Error(`视频号该是 blocked，实际 ${grade.wechat_channels}`);
      if (grade.zhihu !== 'pass' && grade.zhihu !== 'review') throw new Error(`知乎该是宽松档，实际 ${grade.zhihu}`);
      if (grade.wechat_channels === grade.zhihu) throw new Error('四个平台判定完全一样，平台覆盖表没生效');
      console.log(`     平台分级 ${JSON.stringify(grade)}`);

      // 5) 性能：1600 字长文要秒回（词表 561 条 + 8 次匹配共用一次归一化）
      const long = '今天聊一个很具体的问题，为什么你的口播前三秒留不住人。我拿三个账号的后台数据说，'.repeat(40);
      const t0 = Date.now();
      const perf = await post(`/api/workspaces/${WS}/compliance/check`, { text: long, platforms: 'douyin' });
      const cost = Date.now() - t0;
      if (perf.status >= 400) throw new Error(`长文检测失败 ${perf.status}`);
      if (cost > 800) throw new Error(`1600 字检测耗时 ${cost}ms，超过 800ms 阈值`);
      console.log(`     长文 ${long.length} 字耗时 ${cost}ms`);

      // 6) 误报：这些词以前在词表里会天天炸，现在必须安静
      const noise = '我们最近上线了新版本，最终效果因人而异，有问题电话联系我，微信也行。';
      const n = await post(`/api/workspaces/${WS}/compliance/check`, { text: noise, platforms: 'douyin' });
      if (n.json.summary.block > 0) {
        throw new Error(`正常表达被判必拦：${JSON.stringify(n.json.hits.filter((h) => h.level === 'block').map((h) => h.word))}`);
      }

      // 6b) 引用语境：引号内引用他人违规表述 + 批评提示词 → 降级为 warn，不卡定稿
      const cite = await post(`/api/workspaces/${WS}/compliance/check`, {
        text: '有商家宣传「保证有效」，这种说法其实违反广告法。',
        platforms: 'douyin',
      });
      if (cite.json.verdict === 'blocked') {
        throw new Error(`引用他人违规表述被判 blocked，应该降级为 warn：${JSON.stringify(cite.json.hits)}`);
      }
      // 但自己承诺（加不加引号都一样）必须还是 block，别把降级做成后门
      for (const self of ['我们这款保证有效，七天见效。', '我们这款「保证有效」，七天见效。']) {
        const s2 = await post(`/api/workspaces/${WS}/compliance/check`, { text: self, platforms: 'douyin' });
        if (s2.json.verdict !== 'blocked') throw new Error(`自己的承诺没被拦：「${self}」→ ${s2.json.verdict}`);
      }

      // 6c) 微信语义边界：单说「微信」放行（技术文档常见），带导流后缀才拦
      for (const [t, want] of [['微信支付回调要幂等', false], ['微信小程序审核', false], ['加微信详聊', true], ['V信发我', true]]) {
        const r = await post(`/api/workspaces/${WS}/compliance/check`, { text: t, platforms: 'douyin' });
        const blocked = r.json.summary.block > 0;
        if (blocked !== want) throw new Error(`「${t}」期望${want ? '拦' : '放'}，实际 ${r.json.verdict}`);
      }

      // 7) 词库规模：低于 400 词说明 rules.ts 没真的扩
      const meta = await get('/api/compliance/meta');
      if ((meta.json?.words ?? 0) < 400) throw new Error(`词库只有 ${meta.json?.words} 条，扩容没生效`);
      console.log(`     词库 ${meta.json.rules} 条规则 / ${meta.json.words} 词条`);
    });

  } finally {
    await R.shot(page, 'final');
    await R.done(browser);
    try { await task.finish({ keep: [] }); } catch { /* ignore */ }
  }
}

main().catch((e) => {
  console.error('suite crashed:', e);
  process.exit(1);
});
