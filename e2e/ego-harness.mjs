/**
 * ego lite 版 e2e 底座（替换 harness.mjs 的 Chrome/playwright-core 路径）
 *
 * 用法（从项目根）：
 *   ego-browser nodejs < e2e/<suite>.mjs
 *
 * 不启动 Chrome、不 import playwright-core；只用 ego lite 的 taskSpace/page。
 * 为了少改 suite，提供 Playwright 风格的 page.locator(...) 子集：
 *   .filter({ hasText } | { has }) / .first() / .last() / .locator() / .count() /
 *   .innerText() / .isVisible() / .boundingBox() / .getAttribute() / .waitFor() /
 *   .click() / .fill() / .press() / .focus() / .hover()
 * 以及 page.keyboard.press、page.mouse.*、page.waitForTimeout（ego 原生已有）。
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

export const BASE = 'http://127.0.0.1:3100';
export const API = 'http://127.0.0.1:3101';
export const EVIDENCE = '/tmp/metadream-e2e';
mkdirSync(EVIDENCE, { recursive: true });

const RESOLVE_SRC = `(spec) => {
  const toRegex = (h) => (h.re ? new RegExp(h.source, h.flags) : null);
  const matchesText = (el, h) => {
    const txt = (el.innerText ?? el.textContent ?? '').replace(/\\s+/g, ' ').trim();
    if (h.re) return toRegex(h).test(txt);
    return txt.toLowerCase().includes(String(h.text).toLowerCase());
  };
  const evalXPath = (root, expr) => {
    const out = [];
    const ctx = root === document ? document : root;
    const res = document.evaluate(expr, ctx, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
    for (let i = 0; i < res.snapshotLength; i++) out.push(res.snapshotItem(i));
    return out;
  };
  let nodes = [document];
  for (const step of spec.steps) {
    const next = [];
    const seen = new Set();
    const push = (n) => { if (n && n.nodeType === 1 && !seen.has(n)) { seen.add(n); next.push(n); } };
    if (step.xpath) {
      for (const root of nodes) for (const n of evalXPath(root, step.xpath)) push(n);
    } else {
      for (const root of nodes) {
        const list = root === document ? document.querySelectorAll(step.css) : root.querySelectorAll(step.css);
        for (const n of list) push(n);
      }
    }
    nodes = next;
  }
  for (const f of spec.filters || []) {
    if (f.hasText) {
      const h = f.hasText;
      const hh = h && h.constructor && h.constructor.name === 'RegExp'
        ? { re: true, source: h.source, flags: h.flags }
        : h;
      nodes = nodes.filter((el) => matchesText(el, hh));
    }
    if (f.hasSteps) nodes = nodes.filter((el) => {
      let inner = [el];
      for (const step of f.hasSteps) {
        const next = [];
        for (const root of inner) {
          const list = step.xpath ? evalXPath(root, step.xpath) : root.querySelectorAll(step.css);
          for (const n of list) if (!next.includes(n)) next.push(n);
        }
        inner = next;
      }
      return inner.length > 0;
    });
  }
  if (spec.nth === 'first') nodes = nodes.slice(0, 1);
  else if (spec.nth === 'last') nodes = nodes.slice(-1);
  return nodes;
}`;

const RESOLVE_FN_TEXT = RESOLVE_SRC;

async function resolveNodes(page, spec) {
  return page.evaluate(
    ({ spec, src }) => {
      // eslint-disable-next-line no-new-func
      const resolve = eval(src);
      return resolve(spec).length;
    },
    { spec, src: RESOLVE_FN_TEXT },
  );
}

function nextHitId() {
  if (!globalThis.__egoHitSeq) globalThis.__egoHitSeq = 0;
  return String(++globalThis.__egoHitSeq);
}

/** 在页面里解析 locator，并把命中元素打上 data-ego-hit，返回可被 ego 原生 page.click/fill 使用的选择器 */
async function markTarget(page, spec, index = 0) {
  const token = nextHitId();
  const res = await page.evaluate(
    ({ spec, src, token, index }) => {
      const resolve = eval(src);
      const nodes = resolve(spec);
      if (!nodes.length) return { ok: false, count: 0, reason: 'no nodes' };
      const el = index === -1 ? nodes[nodes.length - 1] : nodes[index];
      if (!el) return { ok: false, count: nodes.length, reason: 'index out of range' };
      if (typeof token === 'string') el.setAttribute('data-ego-hit', token);
      const r = el.getBoundingClientRect();
      return {
        ok: true,
        count: nodes.length,
        rect: { x: r.x, y: r.y, width: r.width, height: r.height },
        tag: el.tagName,
      };
    },
    { spec, src: RESOLVE_FN_TEXT, token, index },
  );
  if (!res.ok) throw new Error(`locator 无匹配元素: ${JSON.stringify(spec)} (${res.reason || ''})`);
  return { token, selector: `[data-ego-hit="${token}"]`, count: res.count, rect: res.rect };
}

async function unmark(page, token) {
  await page.evaluate((t) => document.querySelector(`[data-ego-hit="${t}"]`)?.removeAttribute('data-ego-hit'), token).catch(() => {});
}

function locator(page, spec) {
  const self = {
    _spec: spec,
    locator(sel) {
      // Playwright 语义：.locator() 重新在子范围内查询，不继承父级的 filter/nth
      const step = sel.startsWith('xpath=') ? { xpath: sel.slice(6) } : { css: sel };
      return locator(page, { steps: [...spec.steps, step] });
    },
    filter(opts = {}) {
      const filters = [...(spec.filters || [])];
      if (opts.hasText) {
        if (opts.hasText instanceof RegExp) {
          filters.push({ hasText: { re: true, source: opts.hasText.source, flags: opts.hasText.flags } });
        } else {
          filters.push({ hasText: { text: String(opts.hasText) } });
        }
      }
      if (opts.has && opts.has._spec) {
        filters.push({ hasSteps: [...spec.steps, ...opts.has._spec.steps] });
        // 嵌套 has 的匹配需要相对候选元素，这里 steps 的 css 会在候选节点内 querySelectorAll，
        // 所以把外层 steps 清掉（候选本身已经由外层过滤出来了）。
        filters[filters.length - 1].hasSteps = opts.has._spec.steps;
      }
      const { nth: _n, ...rest } = spec;
      return locator(page, { ...rest, filters });
    },
    first() { const { nth: _n, ...rest } = spec; return locator(page, { ...rest, nth: 'first' }); },
    last() { const { nth: _n, ...rest } = spec; return locator(page, { ...rest, nth: 'last' }); },
    async count() { return resolveNodes(page, spec); },
    async innerText() {
      const count = await resolveNodes(page, spec);
      if (!count) throw new Error(`innerText: locator 无匹配: ${JSON.stringify(spec)}`);
      const index = spec.nth === 'last' ? -1 : spec.nth === 'first' ? 0 : (spec.nth ?? 0);
      return page.evaluate(({ spec, src, index }) => {
        const resolve = eval(src);
        const nodes = resolve(spec);
        const el = index === -1 ? nodes[nodes.length - 1] : nodes[index];
        return (el?.innerText ?? el?.textContent ?? '').trim();
      }, { spec, src: RESOLVE_FN_TEXT, index });
    },
    async textContent() {
      const count = await resolveNodes(page, spec);
      if (!count) return null;
      return page.evaluate(({ spec, src }) => {
        const resolve = eval(src);
        const nodes = resolve(spec);
        return nodes[0]?.textContent ?? null;
      }, { spec, src: RESOLVE_FN_TEXT });
    },
    async isVisible() {
      const index = spec.nth === 'last' ? -1 : 0;
      return page.evaluate(({ spec, src, index }) => {
        const resolve = eval(src);
        const nodes = resolve(spec);
        const el = index === -1 ? nodes[nodes.length - 1] : nodes[index];
        if (!el) return false;
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none';
      }, { spec, src: RESOLVE_FN_TEXT, index });
    },
    async boundingBox() {
      const count = await resolveNodes(page, spec);
      if (!count) return null;
      const index = spec.nth === 'last' ? -1 : 0;
      return page.evaluate(({ spec, src, index }) => {
        const resolve = eval(src);
        const nodes = resolve(spec);
        const el = index === -1 ? nodes[nodes.length - 1] : nodes[index];
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { x: r.x, y: r.y, width: r.width, height: r.height };
      }, { spec, src: RESOLVE_FN_TEXT, index });
    },
    async getAttribute(name) {
      const index = spec.nth === 'last' ? -1 : 0;
      return page.evaluate(({ spec, src, index, name }) => {
        const resolve = eval(src);
        const nodes = resolve(spec);
        const el = index === -1 ? nodes[nodes.length - 1] : nodes[index];
        return el ? el.getAttribute(name) : null;
      }, { spec, src: RESOLVE_FN_TEXT, index, name });
    },
    async waitFor({ timeout = 5000, state = 'visible' } = {}) {
      const start = Date.now();
      while (Date.now() - start < timeout) {
        const ok = await page.evaluate(({ spec, src, state }) => {
          const resolve = eval(src);
          const nodes = resolve(spec);
          if (!nodes.length) return state === 'detached';
          if (state === 'attached') return true;
          const el = nodes[nodes.length - 1];
          const r = el.getBoundingClientRect();
          const cs = getComputedStyle(el);
          const vis = r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none';
          return state === 'hidden' ? !vis : vis;
        }, { spec, src: RESOLVE_FN_TEXT, state });
        if (ok) return true;
        await page.waitForTimeout(100);
      }
      throw new Error(`locator waitFor timeout (${timeout}ms, state=${state}): ${JSON.stringify(spec)}`);
    },
    async click(opts = {}) {
      const count = await resolveNodes(page, spec);
      if (globalThis.__EGO_DEBUG__) console.log('    [click]', JSON.stringify(spec), 'count=', count);
      if (!count) throw new Error(`click: locator 无匹配: ${JSON.stringify(spec)}`);
      const index = spec.nth === 'last' ? -1 : 0;
      const { token, selector } = await markTarget(page, spec, index);
      try {
        const rec = await page.click(selector, { force: !!opts.force, timeout: opts.timeout ?? 5000 });
        if (rec && rec.error) console.log('    [ego.click rec]', JSON.stringify(rec).slice(0, 300));
      } finally {
        await unmark(page, token);
      }
    },
    async fill(value, opts = {}) {
      const { token, selector } = await markTarget(page, spec, 0);
      try {
        await page.fill(selector, value, { clearFirst: opts.clearFirst !== false, timeout: opts.timeout ?? 5000 });
      } finally {
        await unmark(page, token);
      }
    },
    async press(chord, opts = {}) {
      const { token, selector } = await markTarget(page, spec, 0);
      try {
        await page.press(selector, chord, { timeout: opts.timeout ?? 5000 });
      } finally {
        await unmark(page, token);
      }
    },
    async focus() {
      const { token, selector } = await markTarget(page, spec, 0);
      try { await page.focus(selector); } finally { await unmark(page, token); }
    },
    async hover(opts = {}) {
      const index = spec.nth === 'last' ? -1 : 0;
      const { token, selector } = await markTarget(page, spec, index);
      try {
        await page.hover(selector, { force: !!opts.force, timeout: opts.timeout ?? 5000 });
      } finally {
        await unmark(page, token);
      }
    },
  };
  return self;
}

export async function launch(suite = 'ego') {
  const task = await taskSpace(`md-e2e-${suite}-${Date.now()}`);
  const page = task.page('p1');
  await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  page.locator = (sel) => locator(page, { steps: [sel.startsWith('xpath=') ? { xpath: sel.slice(6) } : { css: sel }] });
  const browser = {
    async close() {
      try { await task.finish({ keep: [] }); } catch (e) { /* ignore */ }
    },
  };
  return { browser, ctx: null, page, task };
}

export async function ensureLogin(page) {
  // 统一走「邮箱登录即注册」：API 已禁止无密码免登，旧 /auth/login 入口要求账号先存在。
  const r = await fetch(`${API}/api/auth/email/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'demo@metadream.local', password: 'demo123456' }),
  });
  const body = await r.json().catch(() => ({}));
  const sid = body.sid;
  if (!sid) throw new Error(`demo login 未拿到 sid: status=${r.status} body=${JSON.stringify(body)}`);
  await page.cdp('Network.enable');
  await page.cdp('Network.setCookie', { name: 'metadream_sid', value: sid, domain: '127.0.0.1', path: '/', httpOnly: true });
  return sid;
}

export async function gotoApp(page, route = '') {
  await ensureLogin(page);
  const path = String(route).replace(/^#/, '').replace(/^\/+/, '');
  const url = `${BASE}/${path}`;
  // ego lite 对 127.0.0.1 偶发首帧导航超时（停在 chrome://new-tab-page）；
  // 重试同一 URL 即可提交挂起的导航。最多 4 次，每次失败后 short wait。
  let navigated = false;
  for (let attempt = 0; attempt < 4 && !navigated; attempt++) {
    try {
      // ego 提示：挂起的导航要用「更长超时」的 goto 才能提交，故重试时递增。
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 + attempt * 15000 });
      navigated = true;
    } catch (e) {
      const msg = String(e?.message || e);
      if (!/navigat|time[d ]?out|did not answer/i.test(msg)) throw e;
      if (attempt === 3) throw e;
      await page.waitForTimeout(500);
    }
  }
  await page.waitForTimeout(1200);
  if ((await page.url()).includes('/login')) {
    await ensureLogin(page);
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForTimeout(1200);
  }
}

export function makeRunner(name) {
  const results = [];
  let current = null;
  const run = async (id, title, fn) => {
    current = { id, title, status: 'PASS', detail: '' };
    try {
      await fn();
      console.log(`  [PASS] ${id} ${title}`);
    } catch (e) {
      current.status = 'FAIL';
      current.detail = e?.message || String(e);
      console.log(`  [FAIL] ${id} ${title} :: ${current.detail}`);
    }
    results.push(current);
  };
  const done = async (browser) => {
    const report = {
      suite: name, at: new Date().toISOString(), engine: 'ego-lite',
      total: results.length, pass: results.filter((r) => r.status === 'PASS').length, results,
    };
    writeFileSync(resolve(EVIDENCE, `${name}.json`), JSON.stringify(report, null, 2));
    await browser?.close?.();
    console.log(`\n== ${name}: ${report.pass}/${report.total} PASS ==`);
    process.exitCode = report.pass === report.total ? 0 : 1;
    return report;
  };
  const shot = async (page, tag) => page.screenshot({ path: resolve(EVIDENCE, `${name}-${tag}.png`), fullPage: true });
  return { run, done, shot, results };
}
