/**
 * 文章解析保存入库 mock 单测：假 DB + 假网关（§4 契约形状），不碰真实库/密钥。
 * 运行：cd apps/api && npx tsx src/sources/article-parse-save.spec.ts
 */
import assert from 'node:assert';
import { SourcesService } from './sources.service';

const content = {
  content_type: 'article',
  platform: 'wechat_mp',
  canonical_url: 'https://mp.weixin.qq.com/s/abc123',
  source_url: 'https://mp.weixin.qq.com/s/abc123?scene=1',
  title: '标题示例',
  author: { name: '作者甲' },
  publisher: { name: '示例公众号' },
  published_at: '2026-12-25T00:00:00+08:00',
  markdown: '# 标题示例\n\n正文内容，足够长的一段文字用于入库验证。',
  text: '标题示例 正文内容',
  cover_url: 'https://img.example.com/cover.png',
  images: [{ url: 'https://img.example.com/1.png', order: 1 }],
  metrics: { likes: 12 },
  word_count: 3200,
  provenance: { channel: 'direct_wechat', cache_hit: false },
};

const rows: any[] = [];
const fakeDb = {
  all: (_sql: string, workspaceId: string) => rows.filter((r) => r.workspace_id === workspaceId),
  get: (_sql: string, id: string, workspaceId?: string) =>
    rows.find((r) => r.id === id && (!workspaceId || r.workspace_id === workspaceId)),
  run: (sql: string, ...args: any[]) => {
    if (sql.startsWith('INSERT INTO sources')) {
      // 按列名映射，不写死位置：统一模型加列后假 DB 不用跟着改
      const cols = sql.match(/INSERT INTO sources \(([^)]+)\)/)?.[1].split(',').map((c) => c.trim()) ?? [];
      const row: any = {};
      cols.forEach((c, i) => { row[c] = args[i]; });
      rows.push(row);
    }
    // source_images / UPDATE 在本测里只需不抛错
    return { changes: 1 };
  },
};

let gatewayCalls = 0;
const jobs = new Map<string, any>();
let jobSeq = 0;
const contentFor = (url: string) =>
  url.includes('mp.weixin.qq.com')
    ? content
    : { ...content, platform: 'juejin', canonical_url: url, source_url: url, title: `标题 ${url}` };
const fakeGateway = {
  configured: true,
  jobs,
  parseArticles: async (items: { url: string; client_ref: string }[], _ctx: any, _idem: any, mode = 'sync') => {
    gatewayCalls++;
    if (mode === 'async') {
      const jobId = `parse_job_mock${++jobSeq}`;
      jobs.set(jobId, {
        job_id: jobId,
        status: 'partial',
        total: items.length,
        results: items.map((it, i) => ({
          client_ref: it.client_ref,
          url: it.url,
          status: i === items.length - 1 ? 'failed' : 'succeeded',
          ...(i === items.length - 1
            ? { error: { code: 'parse_empty', message: 'empty' } }
            : { content: contentFor(it.url) }),
        })),
      });
      return { job_id: jobId, mode: 'async', status: 'queued', total: items.length };
    }
    return {
      job_id: 'parse_job_mock',
      mode: 'sync',
      summary: { total: items.length, succeeded: items.length, failed: 0, cache_hits: 0 },
      results: items.map((it) => ({ client_ref: it.client_ref, status: 'succeeded', content: contentFor(it.url) })),
      cost_fen: 0,
    };
  },
  parseJob: async (jobId: string) => {
    const job = jobs.get(jobId);
    if (!job) { const e: any = new Error('not found'); e.status = 404; throw e; }
    return job;
  },
  cancelParseJob: async (jobId: string) => {
    const job = jobs.get(jobId);
    for (const r of job.results) if (r.status === 'queued') r.status = 'cancelled';
    job.status = 'cancelled';
    return { job_id: jobId, status: job.status };
  },
  retryParseJob: async (jobId: string) => {
    const job = jobs.get(jobId);
    let retried = 0;
    for (const r of job.results) {
      if (r.status === 'failed') { r.status = 'succeeded'; r.content = contentFor(r.url); delete r.error; retried++; }
    }
    if (!retried) throw new Error('gateway: 该任务没有失败条目可重试');
    job.status = 'succeeded';
    return { job_id: jobId, status: job.status, retried };
  },
};

const svc = new SourcesService(
  fakeDb as any,
  {} as any,
  {} as any,
  fakeGateway as any,
  {} as any,
  undefined,
  undefined,
);

async function main() {
  // 预览：逐篇成功 + 坏行人话失败
  const preview = await svc.parseArticles('ws1', {
    text: 'https://mp.weixin.qq.com/s/abc123?scene=1\n不是链接',
  });
  assert.equal(preview.succeeded, 1);
  assert.equal(preview.failed, 1);
  assert.equal(preview.results[0].preview.platform, 'wechat');
  assert.equal(preview.results[0].preview.title, '标题示例');
  assert.match(preview.results[1].error, /没有 http/);

  // 保存：服务端重解析入库，标平台/原文链接/saved
  const saved = await svc.saveParsedArticles('ws1', { urls: ['https://mp.weixin.qq.com/s/abc123?scene=1'] });
  assert.equal(saved.saved, 1);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].platform, 'wechat');
  assert.equal(rows[0].url, 'https://mp.weixin.qq.com/s/abc123');
  assert.equal(rows[0].author, '示例公众号');
  assert.equal(rows[0].saved, 1);
  assert.equal(rows[0].saved_from, 'article_parse');
  assert.ok(rows[0].saved_at);
  assert.ok(rows[0].fulltext.includes('正文内容'));

  // 防重复：同文带跟踪参数再存不建新行
  const again = await svc.saveParsedArticles('ws1', {
    urls: ['https://mp.weixin.qq.com/s/abc123?utm_source=share'],
  });
  assert.equal(again.duplicates, 1);
  assert.equal(rows.length, 1);
  assert.ok(gatewayCalls >= 3, '保存走服务端重解析，不收前端正文');

  // P1 async：>5 篇建任务回 job_id，逐篇 queued；查进度逐篇状态+预览
  const six = Array.from({ length: 6 }, (_, i) => `https://juejin.cn/post/async${i}`);
  const created: any = await svc.parseArticles('ws1', { urls: six });
  assert.equal(created.mode, 'async');
  assert.ok(created.job_id.startsWith('parse_job_'));
  assert.equal(created.results.filter((r: any) => r.status === 'queued').length, 6);
  const progress: any = await svc.articleParseJob('ws1', created.job_id);
  assert.equal(progress.succeeded, 5);
  assert.equal(progress.failed, 1);
  assert.equal(progress.results[0].preview.title, `标题 ${six[0]}`);
  // workspace 隔离：别的 workspace 查同一 job 只得「不存在」
  await assert.rejects(() => svc.articleParseJob('ws2', created.job_id), /不存在/);
  await assert.rejects(() => svc.cancelArticleParseJob('ws2', created.job_id), /不存在/);
  // 重试失败后全成功；再重试明示没有失败条目
  const retried: any = await svc.retryArticleParseJob('ws1', created.job_id);
  assert.equal(retried.retried, 1);
  assert.equal(retried.succeeded, 6);
  await assert.rejects(() => svc.retryArticleParseJob('ws1', created.job_id), /没有失败条目/);
  // 按 job 结果保存（不收前端正文）：6 篇入库，再存全 duplicate 不建新行
  const before = rows.length;
  const savedJob: any = await svc.saveParsedArticles('ws1', { job_id: created.job_id });
  assert.equal(savedJob.saved, 6);
  assert.equal(rows.length, before + 6);
  const savedJobAgain: any = await svc.saveParsedArticles('ws1', { job_id: created.job_id });
  assert.equal(savedJobAgain.duplicates, 6);
  assert.equal(rows.length, before + 6);
  await assert.rejects(() => svc.saveParsedArticles('ws2', { job_id: created.job_id }), /不存在/);
  // 取消：queued 条目变 cancelled，已完成保留
  const sixB = Array.from({ length: 6 }, (_, i) => `https://juejin.cn/post/cancel${i}`);
  const createdB: any = await svc.parseArticles('ws1', { urls: sixB });
  jobs.get(createdB.job_id).results[0].status = 'queued';
  delete jobs.get(createdB.job_id).results[0].content;
  const cancelled: any = await svc.cancelArticleParseJob('ws1', createdB.job_id);
  assert.equal(cancelled.cancelled, 1);
  assert.equal(cancelled.results[0].status, 'cancelled');

  console.log('article-parse-save.spec: all assertions passed');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
