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
      const [id, workspace_id, platform, title, author, url, kind, fans, likes, published_at, fulltext, saved, created_at, cover_url] = args;
      rows.push({ id, workspace_id, platform, title, author, url, kind, fans, likes, published_at, fulltext, saved, created_at, cover_url });
    }
    // source_images / UPDATE 在本测里只需不抛错
    return { changes: 1 };
  },
};

let gatewayCalls = 0;
const fakeGateway = {
  configured: true,
  parseArticles: async (items: { url: string; client_ref: string }[]) => {
    gatewayCalls++;
    return {
      job_id: 'parse_job_mock',
      mode: 'sync',
      summary: { total: items.length, succeeded: items.length, failed: 0, cache_hits: 0 },
      results: items.map((it) => ({ client_ref: it.client_ref, status: 'succeeded', content })),
      cost_fen: 0,
    };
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
  assert.ok(rows[0].fulltext.includes('正文内容'));

  // 防重复：同文带跟踪参数再存不建新行
  const again = await svc.saveParsedArticles('ws1', {
    urls: ['https://mp.weixin.qq.com/s/abc123?utm_source=share'],
  });
  assert.equal(again.duplicates, 1);
  assert.equal(rows.length, 1);
  assert.ok(gatewayCalls >= 3, '保存走服务端重解析，不收前端正文');

  console.log('article-parse-save.spec: all assertions passed');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
