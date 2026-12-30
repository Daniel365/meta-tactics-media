/**
 * 知识库对接 P0 单测：Obsidian 测试 vault（临时目录 fixture）、ima mock 契约、
 * 权限分级、飞书固定 argv。不碰真实 vault/真实账号。
 * 运行：cd apps/api && npx tsx src/knowledge/knowledge.spec.ts
 */
import assert from 'node:assert';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  ImaClient, KnowledgeError, assertConnectorAction, detectVaults,
  larkCreateDocArgv, larkFetchDocArgv, listVaultFolders, obsidianExport,
  obsidianListNotes, obsidianReadNote, obsidianSearch, parseFeishuExternalId, parseFeishuSearchItems,
  sanitizeConfig,
} from './knowledge-core';
import {
  MIN_SEARCH_CONFIDENCE, bestParagraph, buildCitedDraft, crossRank, queryTerms, scoreTerms, termFreq,
} from './knowledge-index';
import {
  RECOMMENDED_RULES, normalizeWriteRule, renderNameTemplate, writeIdempotencyKey,
} from './knowledge-writeback';

async function main() {
  /* ---------- 权限分级 ---------- */
  const base = { provider: 'obsidian' as const, enabled: true, permissions: { read: true, import: false, write: false } };
  assertConnectorAction(base, 'search');
  assert.throws(() => assertConnectorAction(base, 'import'), /导入落库/);
  assert.throws(() => assertConnectorAction(base, 'export'), /回写导出/);
  assert.throws(
    () => assertConnectorAction({ ...base, enabled: false, permissions: { read: true, import: true, write: true } }, 'search'),
    /未启用/);
  assert.throws(() => assertConnectorAction(null, 'search'), /未启用/);
  assert.throws(
    () => assertConnectorAction({ provider: 'ima', enabled: true, permissions: { read: false, import: true, write: true } }, 'search'),
    /只读检索/);

  /* ---------- 配置白名单 ---------- */
  const cfg = sanitizeConfig('ima', { client_id: 'c1', api_key: 'k1', evil: 'x', target_knowledge_base_id: 'kb1' });
  assert.deepEqual(Object.keys(cfg).sort(), ['api_key', 'client_id', 'target_knowledge_base_id']);

  /* ---------- Obsidian 测试 vault ---------- */
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'metadream-vault-'));
  fs.mkdirSync(path.join(vault, '笔记'), { recursive: true });
  fs.mkdirSync(path.join(vault, '私密'), { recursive: true });
  fs.mkdirSync(path.join(vault, '.obsidian'), { recursive: true });
  fs.writeFileSync(path.join(vault, '笔记', '健身器材选题.md'),
    '---\ntitle: "健身器材选题"\nauthor: "George"\ntags: ["健身"]\n---\n\n健身器材赛道复盘正文，关键词哑铃。\n');
  fs.writeFileSync(path.join(vault, '私密', '日记.md'), '# 日记\n\n哑铃私密内容，不应被搜到。\n');
  fs.writeFileSync(path.join(vault, '.obsidian', 'config.md'), '哑铃配置\n');

  assert.deepEqual([...listVaultFolders(vault)].sort(), ['笔记', '私密'].sort());
  const config = { vault_path: vault, read_folders: ['笔记'], export_folder: '元弈梦媒' };
  const hits = obsidianSearch(config, '哑铃', 20);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].external_id, '笔记/健身器材选题.md');
  assert.equal(hits[0].title, '健身器材选题');
  assert.ok(hits[0].excerpt.includes('哑铃'));
  // 无勾选不全库扫
  assert.throws(() => obsidianSearch({ vault_path: vault, read_folders: [] }, '哑铃', 20), /勾选只读范围/);
  // 导入只读范围内的单篇；范围外拒绝；穿越拒绝
  const note = obsidianReadNote(config, '笔记/健身器材选题.md');
  assert.equal(note.author, 'George');
  assert.ok(note.content_markdown.includes('复盘正文'));
  assert.throws(() => obsidianReadNote(config, '私密/日记.md'), /不在已勾选/);
  assert.throws(() => obsidianReadNote(config, '../etc/passwd.md'), /穿越|超出/);
  assert.throws(() => obsidianReadNote(config, '.obsidian/config.md'), /\.obsidian/);

  // 导出：frontmatter 全下划线、附件落 附件/、幂等、手写段保留
  const meta = {
    title: '成稿一', source_platform: 'douyin', source_url: 'https://example.com/a',
    author: '作者甲', published_at: '2026-12-30T00:00:00.000Z',
    saved_at: '2026-12-30T01:00:00.000Z', saved_from: 'knowledge_obsidian',
    metadream_id: 'md_test1', tags: ['选题'],
  };
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
  const first = await obsidianExport({
    vault_path: vault, export_folder: '元弈梦媒', meta,
    content_markdown: '正文第一版。\n\n![封面](https://example.com/cover.png)\n\n![坏图](https://example.com/bad.png)',
    fetch_image: async (url) => (url.includes('bad') ? null : png),
  });
  assert.equal(first.conflict, false);
  assert.equal(first.attachments_saved, 1);
  assert.equal(first.attachments_failed.length, 1);
  const written = fs.readFileSync(first.path, 'utf8');
  for (const key of ['title:', 'source_platform:', 'source_url:', 'author:', 'published_at:', 'saved_at:', 'saved_from:', 'metadream_id:', 'tags:']) {
    assert.ok(written.includes(key), `frontmatter 缺 ${key}`);
  }
  assert.ok(written.includes('](附件/'));
  assert.ok(written.includes('https://example.com/bad.png'), '失败图片保留原链');
  assert.ok(fs.readdirSync(path.join(vault, '元弈梦媒', '附件')).length === 1);

  // 用户在手写段写字后，重复导出同内容幂等不产生副本
  fs.appendFileSync(first.path, '我自己的复盘，不要覆盖。\n');
  const again = await obsidianExport({
    vault_path: vault, export_folder: '元弈梦媒', meta,
    content_markdown: '正文第一版。\n\n![封面](https://example.com/cover.png)\n\n![坏图](https://example.com/bad.png)',
    previous_hash: first.content_hash,
    fetch_image: async (url) => (url.includes('bad') ? null : png),
  });
  assert.equal(again.updated, false);
  assert.equal(again.path, first.path);
  assert.ok(fs.readFileSync(first.path, 'utf8').includes('我自己的复盘'));

  // 内容更新（未手改托管段）：更新同一文件并保留手写段
  const updated = await obsidianExport({
    vault_path: vault, export_folder: '元弈梦媒', meta,
    content_markdown: '正文第二版。',
    previous_hash: first.content_hash,
  });
  assert.equal(updated.path, first.path);
  assert.equal(updated.conflict, false);
  const afterUpdate = fs.readFileSync(first.path, 'utf8');
  assert.ok(afterUpdate.includes('正文第二版'));
  assert.ok(afterUpdate.includes('我自己的复盘，不要覆盖'));

  // 手改托管段后再导出不同内容：冲突副本，原文件不被覆盖
  fs.writeFileSync(first.path, afterUpdate.replace('正文第二版', '我手改的正文'));
  const conflict = await obsidianExport({
    vault_path: vault, export_folder: '元弈梦媒', meta,
    content_markdown: '正文第三版。',
    previous_hash: updated.content_hash,
  });
  assert.equal(conflict.conflict, true);
  assert.ok(conflict.path.includes('冲突副本'));
  assert.ok(fs.readFileSync(first.path, 'utf8').includes('我手改的正文'));
  assert.ok(fs.readFileSync(conflict.path, 'utf8').includes('正文第三版'));

  // 导出文件夹穿越/.obsidian 拒绝；绝不写进 read_folders 手写笔记
  await assert.rejects(
    () => obsidianExport({ vault_path: vault, export_folder: '../外面', meta, content_markdown: 'x' }), /穿越|超出/);
  await assert.rejects(
    () => obsidianExport({ vault_path: vault, export_folder: '.obsidian', meta, content_markdown: 'x' }), /\.obsidian/);
  assert.ok(fs.readFileSync(path.join(vault, '笔记', '健身器材选题.md'), 'utf8').includes('复盘正文'));

  // detected_vaults：只读配置列表（临时 home fixture）
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'metadream-home-'));
  const cfgDir = path.join(home, 'Library', 'Application Support', 'obsidian');
  fs.mkdirSync(cfgDir, { recursive: true });
  fs.writeFileSync(path.join(cfgDir, 'obsidian.json'),
    JSON.stringify({ vaults: { abc: { path: vault, open: true } } }));
  const detected = detectVaults(home);
  assert.equal(detected.length, 1);
  assert.equal(detected[0].path, vault);

  /* ---------- 飞书固定 argv / 解析 ---------- */
  assert.deepEqual(
    larkCreateDocArgv({ title: '标题', target_folder_token: 'fld123' }),
    ['docs', '+create', '--as', 'user', '--title', '标题', '--doc-format', 'markdown',
      '--content', '-', '--parent-token', 'fld123']);
  assert.throws(() => larkCreateDocArgv({ title: 'x', target_folder_token: 'a; rm -rf /' }), /不合法/);
  assert.throws(() => larkFetchDocArgv('../../etc'), /不合法/);
  assert.deepEqual(parseFeishuExternalId('minute:abc123'), { kind: 'minute', token: 'abc123' });
  assert.deepEqual(
    parseFeishuExternalId('https://example.feishu.cn/docx/DocToken123'),
    { kind: 'doc', token: 'DocToken123' });
  const feishuItems = parseFeishuSearchItems(
    { items: [{ doc_token: 'tok1', title: '飞书文档一', url: 'https://example.feishu.cn/docx/tok1' }] },
    'doc', 20);
  assert.equal(feishuItems[0].external_id, 'tok1');
  assert.equal(feishuItems[0].provider, 'feishu');
  // lark-cli 1.0.101 真实搜索形状（2026-12-30 实测脱敏 fixture）
  const realShape = parseFeishuSearchItems({ results: [{
    entity_type: 'DOC',
    title_highlighted: '企业培训材料｜<h>元弈</h>健身',
    summary_highlighted: '模拟客户：<h>元弈</h>健身科技有限公司',
    result_meta: { token: 'DocToken123', url: 'https://my.feishu.cn/docx/DocToken123', update_time: 1798166426 },
  }] }, 'doc', 20);
  assert.equal(realShape[0].external_id, 'DocToken123');
  assert.equal(realShape[0].title, '企业培训材料｜元弈健身');
  assert.equal(realShape[0].source_url, 'https://my.feishu.cn/docx/DocToken123');
  assert.ok(realShape[0].excerpt.includes('元弈健身科技有限公司'));

  /* ---------- ima mock 契约 ---------- */
  const calls: Array<{ url: string; init: any }> = [];
  const mockFetch = async (url: string, init: any) => {
    calls.push({ url, init });
    const body = JSON.parse(init.body);
    const ok = (data: any) => ({ ok: true, status: 200, json: async () => ({ code: 0, msg: 'ok', data }) });
    if (url.endsWith('/openapi/note/v1/search_note_book')) {
      assert.equal(body.query_info.title, '健身');
      return ok({ docs: [{ doc: { basic_info: { docid: 'n1', title: '健身笔记', summary: '摘要', modify_time: 1767000000000 } } }] });
    }
    if (url.endsWith('/openapi/note/v1/get_doc_content')) {
      assert.equal(body.doc_id, 'n1');
      assert.equal(body.target_content_format, 0);
      return ok({ content: 'ima 笔记正文' });
    }
    if (url.endsWith('/openapi/note/v1/import_doc')) {
      assert.equal(body.content_format, 1);
      return ok({ doc_id: 'n2' });
    }
    if (url.endsWith('/openapi/wiki/v1/add_knowledge')) {
      assert.equal(body.media_type, 11);
      assert.equal(body.note_info.content_id, 'n2');
      assert.equal(body.knowledge_base_id, 'kb1');
      return ok({});
    }
    if (url.endsWith('/openapi/wiki/v1/search_knowledge')) {
      assert.equal(body.knowledge_base_id, 'kb1');
      return ok({ info_list: [{ media_id: 'm1', title: '库内条目', highlight_content: '<em>健身</em>器材' }] });
    }
    throw new Error(`unexpected url ${url}`);
  };
  const ima = new ImaClient('client-1', 'key-1', mockFetch as any);
  const imaHits = await ima.search('健身', 20);
  assert.equal(imaHits[0].external_id, 'note:n1');
  assert.equal(calls[0].init.headers['ima-openapi-clientid'], 'client-1');
  assert.equal(calls[0].init.headers['ima-openapi-apikey'], 'key-1');
  assert.ok(calls[0].url.startsWith('https://ima.qq.com/openapi/'));
  const imaNote = await ima.readNote('n1');
  assert.equal(imaNote.content_markdown, 'ima 笔记正文');
  const imaExport = await ima.exportNote('标题', '正文', 'kb1');
  assert.equal(imaExport.external_id, 'note:n2');
  const wikiHits = await ima.search('健身', 20, 'kb1');
  assert.equal(wikiHits[0].external_id, 'wiki:m1');
  assert.equal(wikiHits[0].excerpt, '健身器材');

  // 限流 20002 / 凭证失效 110037 明示；无凭证不假装
  const rateLimited = new ImaClient('c', 'k', (async () => ({
    ok: true, status: 200, json: async () => ({ code: 20002, msg: 'rate limit' }),
  })) as any);
  await assert.rejects(() => rateLimited.search('x', 5),
    (e: any) => e instanceof KnowledgeError && e.status === 429 && /20002/.test(e.message));
  const expired = new ImaClient('c', 'k', (async () => ({
    ok: true, status: 200, json: async () => ({ code: 110037, msg: 'apikey expired' }),
  })) as any);
  await assert.rejects(() => expired.search('x', 5),
    (e: any) => e instanceof KnowledgeError && e.status === 401 && /凭证已失效/.test(e.message));
  const noCred = new ImaClient('', '', mockFetch as any);
  await assert.rejects(() => noCred.search('x', 5), /未配置凭证/);

  /* ---------- P1 个人索引纯逻辑 ---------- */
  // 枚举只在勾选范围；无勾选返回空不全库扫
  const listed = obsidianListNotes(config);
  assert.equal(listed.length, 1);
  assert.equal(listed[0].external_id, '笔记/健身器材选题.md');
  assert.deepEqual(obsidianListNotes({ vault_path: vault, read_folders: [] }), []);
  // 词项哈希落库形态：不含明文词/正文
  const freq = termFreq('健身器材选题', '健身器材赛道复盘，关键词哑铃。');
  assert.ok(!JSON.stringify(freq).includes('哑铃'));
  const hit = scoreTerms(freq, '哑铃');
  assert.ok(hit.matched_terms > 0 && hit.confidence > 0);
  const miss = scoreTerms(freq, '量子计算');
  assert.equal(miss.confidence, 0);
  // 查询分词：CJK 长段只用双字，不拆单字假阳性；真实词不回退
  assert.deepEqual(queryTerms('不存在的词组'), ['不存', '存在', '在的', '的词', '词组']);
  assert.deepEqual(queryTerms('AI 选题'), ['ai', '选题']);
  const commonFreq = termFreq('自媒体选题', '这篇讲自媒体选题方法，存在很多误区，AI 工具也要会用。');
  const absent = scoreTerms(commonFreq, '不存在的词组zzqxw98765');
  assert.ok(absent.confidence < MIN_SEARCH_CONFIDENCE, `不存在词组置信应低于阈值，实际 ${absent.confidence}`);
  for (const term of ['AI', '选题', '自媒体']) {
    const real = scoreTerms(commonFreq, term);
    assert.ok(real.confidence >= MIN_SEARCH_CONFIDENCE, `${term} 应命中，实际 ${real.confidence}`);
  }
  // 段落级出处定位
  const best = bestParagraph('第一段讲天气不错适合出门。\n\n第二段讲哑铃训练要渐进超负荷。', '哑铃');
  assert.equal(best.paragraph_index, 1);
  assert.ok(best.paragraph.includes('渐进超负荷'));
  // 引用写稿带出处；无引用不编造
  const cited = buildCitedDraft('哑铃怎么练', [{
    provider: 'obsidian', external_id: '笔记/健身器材选题.md', title: '健身器材选题',
    source_url: null, paragraph_index: 1, excerpt: best.paragraph, confidence: 0.8,
  }]);
  assert.ok(cited.body.includes('出处 [1] 健身器材选题'));
  assert.ok(cited.body.includes('## 引用来源'));
  assert.ok(buildCitedDraft('x', []).body.includes('没有引用就不编造出处'));
  // 热点×你有料能写：有命中加权带理由，无命中保持原序不假装
  const topics = [{ title: '热点甲', reason: 'r1' }, { title: '热点乙', reason: 'r2' }];
  const ranked = crossRank(topics, new Map([['热点乙', [{
    provider: 'obsidian', external_id: 'a.md', title: '我的笔记', source_url: null,
    paragraph_index: 0, excerpt: 'x', confidence: 1,
  }]]]));
  assert.equal(ranked[0].title, '热点乙');
  assert.ok(ranked[0].cross_reason?.includes('你有料能写'));
  assert.equal(ranked[1].cross_reason, null);
  const plain = crossRank(topics, new Map());
  assert.deepEqual(plain.map((t) => t.title), ['热点甲', '热点乙']);

  /* ---------- 回写规则 P0 纯逻辑 ---------- */
  assert.equal(RECOMMENDED_RULES.length, 3);
  assert.throws(() => normalizeWriteRule({ data_type: 'finished_draft', provider: 'obsidian', trigger_type: 'on_complete' }), /P1\/P2/);
  assert.throws(() => normalizeWriteRule({ data_type: 'nope', provider: 'obsidian' }), /数据类型/);
  const rule = normalizeWriteRule({ data_type: 'finished_draft', provider: 'obsidian', target: { folder: '元弈梦媒/成稿' } });
  assert.equal(rule.trigger_type, 'manual');
  assert.equal(rule.conflict_strategy, 'copy');
  assert.equal(renderNameTemplate('{{date}}_{{title}}', { title: '成稿一', data_type: 'finished_draft', date: '2026-12-30' }), '2026-12-30_成稿一');
  const idem1 = writeIdempotencyKey('u1', 'r1', 'finished_draft', 'c1', 'obsidian');
  assert.equal(idem1, writeIdempotencyKey('u1', 'r1', 'finished_draft', 'c1', 'obsidian'));
  assert.notEqual(idem1, writeIdempotencyKey('u1', 'r1', 'finished_draft', 'c2', 'obsidian'));

  // 试写形态：命名模板文件名 + frontmatter 溯源 + 重复幂等 + 手改另存副本原文不动
  const wbMeta = {
    ...meta, title: '试写成稿', metadream_id: 'md_writeback1',
    data_type: 'finished_draft', written_at: '2026-12-30T02:00:00.000Z', write_rule_id: 'rule1',
  };
  const wb1 = await obsidianExport({
    vault_path: vault, export_folder: '元弈梦媒/成稿', meta: wbMeta,
    content_markdown: '试写正文第一版。', file_name: '2026-12-30_试写成稿', conflict_strategy: 'copy',
  });
  assert.ok(wb1.path.endsWith('元弈梦媒/成稿/2026-12-30_试写成稿.md'));
  const wbText = fs.readFileSync(wb1.path, 'utf8');
  for (const key of ['data_type:', 'written_at:', 'write_rule_id:']) assert.ok(wbText.includes(key), `frontmatter 缺 ${key}`);
  const wb2 = await obsidianExport({
    vault_path: vault, export_folder: '元弈梦媒/成稿', meta: wbMeta,
    content_markdown: '试写正文第一版。', file_name: '2026-12-30_试写成稿',
    previous_hash: wb1.content_hash, conflict_strategy: 'copy',
  });
  assert.equal(wb2.updated, false);
  assert.equal(wb2.path, wb1.path);
  // 用户手改正文+手写段后新版写入：默认另存副本，原文不动、手写段保留在副本
  fs.writeFileSync(wb1.path, wbText.replace('试写正文第一版。', '用户改过的正文。') + '我的手写心得。\n');
  const wb3 = await obsidianExport({
    vault_path: vault, export_folder: '元弈梦媒/成稿', meta: wbMeta,
    content_markdown: '试写正文第二版。', file_name: '2026-12-30_试写成稿',
    previous_hash: wb1.content_hash, conflict_strategy: 'copy',
  });
  assert.equal(wb3.conflict, true);
  assert.notEqual(wb3.path, wb1.path);
  assert.ok(fs.readFileSync(wb1.path, 'utf8').includes('用户改过的正文'));
  assert.ok(fs.readFileSync(wb3.path, 'utf8').includes('试写正文第二版'));
  assert.ok(fs.readFileSync(wb3.path, 'utf8').includes('我的手写心得'));
  // skip 策略：保留用户版
  const wb4 = await obsidianExport({
    vault_path: vault, export_folder: '元弈梦媒/成稿', meta: wbMeta,
    content_markdown: '试写正文第三版。', previous_hash: wb1.content_hash, conflict_strategy: 'skip',
  });
  assert.equal(wb4.updated, false);
  assert.ok(wb4.message.includes('skipped_conflict'));

  fs.rmSync(vault, { recursive: true, force: true });
  fs.rmSync(home, { recursive: true, force: true });
  console.log('knowledge.spec: all assertions passed');
}

main().catch((e) => { console.error(e); process.exit(1); });
