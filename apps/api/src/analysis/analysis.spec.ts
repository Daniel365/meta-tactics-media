/**
 * 用户授权分析工作流纯逻辑单测：node dist/analysis/analysis.spec.js
 * 覆盖范围整单拒绝、敏感审计标记、报价双通道、蒸馏六类+否定清单、
 * 交叉机会/缺口/风险、简报 3+5、风格缺样本 null、定时静默与增量哈希、导出。
 */
import assert from 'node:assert/strict';
import {
  AnalysisItem, ScopeNode, buildConclusion, buildDecisionBrief, buildTopics, crossAnalysis,
  distillProfile, evolutionTimeline, exportProfileMarkdown, inQuietHours, itemsContentHash,
  nextWeeklyRun, quoteAnalysis, scopeParentCount, styleReport, validateSelectedLeaves,
} from './analysis-core';

let passed = 0;
const check = (name: string, fn: () => void) => {
  fn();
  passed++;
  console.log(`ok - ${name}`);
};

const leaf = (id: string, extra: Partial<ScopeNode> = {}): ScopeNode => ({
  node_id: id, node_level: 'content_type', display_name: id, item_count: 3,
  updated_at: null, is_sensitive: false, is_disabled: false, disabled_reason: null,
  children: [], ...extra,
});
const tree: ScopeNode[] = [{
  node_id: 'knowledge', node_level: 'source', display_name: '知识连接', item_count: 9,
  updated_at: null, is_sensitive: false, is_disabled: false, disabled_reason: null,
  children: [{
    node_id: 'knowledge:obsidian', node_level: 'group', display_name: 'Obsidian',
    item_count: 9, updated_at: null, is_sensitive: false, is_disabled: false,
    disabled_reason: null,
    children: [
      leaf('knowledge:obsidian:AutoCut'),
      leaf('knowledge:obsidian:私密日记', { is_sensitive: true }),
      leaf('knowledge:ima:__none__', { is_disabled: true, item_count: null }),
    ],
  }],
}];

check('范围校验：正常叶通过，敏感叶单独标记', () => {
  const r = validateSelectedLeaves(tree, ['knowledge:obsidian:AutoCut', 'knowledge:obsidian:私密日记']);
  assert.equal(r.valid, true);
  assert.deepEqual(r.sensitive, ['knowledge:obsidian:私密日记']);
});
check('范围校验：超范围/未连接整单拒绝不裁剪', () => {
  const r = validateSelectedLeaves(tree, ['knowledge:obsidian:AutoCut', 'knowledge:ima:__none__', 'nope']);
  assert.equal(r.valid, false);
  assert.deepEqual(r.disabled, ['knowledge:ima:__none__']);
  assert.deepEqual(r.unknown, ['nope']);
});

check('报价：首次免费、每月基础免费 4 次、超额积分封顶', () => {
  assert.equal(quoteAnalysis({ mode: 'basic', item_count: 100, is_member: false, is_first: true, monthly_free_used: 0 }).credits, 0);
  const free = quoteAnalysis({ mode: 'basic', item_count: 100, is_member: false, is_first: false, monthly_free_used: 3 });
  assert.equal(free.channel, 'free');
  assert.equal(free.free_remaining, 1);
  const paid = quoteAnalysis({ mode: 'basic', item_count: 10000, is_member: false, is_first: false, monthly_free_used: 4 });
  assert.equal(paid.channel, 'points');
  assert.equal(paid.credits, 20);
});
check('报价：深度/周报会员包含、非会员积分双通道标识', () => {
  const member = quoteAnalysis({ mode: 'deep', item_count: 50, is_member: true, is_first: false, monthly_free_used: 9 });
  assert.equal(member.channel, 'member');
  assert.equal(member.credits, 0);
  assert.equal(member.channel_label, '会员');
  const points = quoteAnalysis({ mode: 'weekly', item_count: 50, is_member: false, is_first: false, monthly_free_used: 0 });
  assert.equal(points.channel, 'points');
  assert.ok(points.credits >= 8 && points.credits <= 30);
});

const item = (partial: Partial<AnalysisItem>): AnalysisItem => ({
  item_key: Math.random().toString(36).slice(2), leaf_id: 'knowledge:obsidian:AutoCut',
  source_kind: 'knowledge', source_label: 'Obsidian · AutoCut', provider: 'obsidian',
  title: 'AI剪辑工作流', body: 'AI剪辑工作流自动化实操拆解。不要为特效而做特效，效果服务氛围。必须先跑通流程再谈优化。',
  updated_at: new Date().toISOString(), ...partial,
});
const items: AnalysisItem[] = [
  item({ item_key: 'k1' }),
  item({ item_key: 'k2', title: 'AI剪辑自动化进阶' }),
  item({ item_key: 'k3', title: '剪辑工作流复盘' }),
  item({ item_key: 'k4', title: '工作流自动化工具' }),
  item({
    item_key: 'l1', source_kind: 'library', leaf_id: 'library:saved:image_card',
    source_label: '素材库 · 图卡笔记', form: 'image_card', title: 'AI剪辑图卡',
    metrics: { likes: 500 },
  }),
  item({
    item_key: 't1', source_kind: 'topic', leaf_id: 'library:topic:adopted',
    source_label: '选题记录 · 采纳', title: 'AI剪辑选题', body: '', adopted: true,
  }),
  item({
    item_key: 'p1', source_kind: 'publish', leaf_id: 'publish:works:image_card',
    source_label: '发布复盘', form: 'image_card', title: '已发布剪辑图卡',
    body: '你还在手动剪辑吗？这套工作流三步跑通。短句。直接。先结论后展开，实操拆解每一步都给你看清楚，不讲套话只讲怎么做，照着做就能出片。',
    metrics: { likes: 800 },
  }),
];

check('蒸馏：六类有出处，中置信观点待确认', () => {
  const { drafts } = distillProfile(items);
  const cats = new Set(drafts.map((d) => d.category));
  assert.ok(cats.has('knowledge_structure'), '知识结构');
  assert.ok(cats.has('viewpoint'), '观点');
  assert.ok(cats.has('preferences'), '偏好');
  assert.ok(cats.has('review'), '复盘');
  for (const d of drafts) assert.ok(d.evidence.length >= 1, `${d.category} 附出处`);
  const viewpoint = drafts.find((d) => d.category === 'viewpoint');
  assert.equal(viewpoint?.status, 'pending');
});
check('蒸馏：否定清单条目绝不加回', () => {
  const first = distillProfile(items).drafts;
  const negated = new Set(first.map((d) => d.dedupe_key));
  const second = distillProfile(items, { negated_keys: negated }).drafts;
  assert.equal(second.length, 0);
});
check('蒸馏：无数据不编造画像', () => {
  assert.equal(distillProfile([]).drafts.length, 0);
});

check('交叉：机会/缺口/风险与爆款倍数', () => {
  const { themes } = distillProfile(items);
  const cross = crossAnalysis({
    themes, own_items: items,
    hotspots: [item({ item_key: 'h1', source_kind: 'hotspot', title: 'AI剪辑热点', metrics: { likes: 9999 } })],
    benchmark: [
      item({ item_key: 'b1', source_kind: 'benchmark', title: 'AI剪辑对标爆款', metrics: { likes: 1000 } }),
      item({ item_key: 'b2', source_kind: 'benchmark', title: '其他对标', metrics: { likes: 100 } }),
    ],
    negated_themes: [],
  });
  assert.ok(cross.length >= 1);
  const topics = buildTopics(cross, themes);
  assert.ok(topics.length >= 1 && topics.length <= 8);
  assert.ok(buildConclusion(topics, cross, items.length).includes('今天发这条'));
});
check('风格报告：砍分数只留偏离点，样本不足不编造', () => {
  const r = styleReport([], []);
  assert.equal('score' in r, false);
  assert.deepEqual(r.deviations, []);
});
check('计数：未连接来源不计入父级，镜像叶不双计', () => {
  // George 样本形态：对标父级含抖音已连接 131 + 小红书未连接存量 28，
  // 父级只能算 131；指标镜像叶同批不双计。
  const children: ScopeNode[] = [
    { node_id: 'benchmark:douyin', node_level: 'group', display_name: '抖音', item_count: 131,
      updated_at: null, is_sensitive: false, is_disabled: false, disabled_reason: null,
      children: [
        leaf('benchmark:douyin:works', { item_count: 131 }),
        leaf('benchmark:douyin:metrics', { item_count: 131, counts_toward_total: false }),
      ] },
    { node_id: 'benchmark:xiaohongshu', node_level: 'group', display_name: '小红书', item_count: null,
      updated_at: null, is_sensitive: false, is_disabled: true, disabled_reason: '未连接',
      children: [
        leaf('benchmark:xiaohongshu:works', { item_count: 28, is_disabled: true }),
      ] },
  ];
  assert.equal(scopeParentCount(children).item_count, 131);
  assert.equal(scopeParentCount([children[1]]).item_count, null);
});
check('决策简报：主推1+备选三分工+别发+诊断缺项+变现未接通明示', () => {
  const bench = Array.from({ length: 9 }, (_, i) => item({
    item_key: `bm${i}`, source_kind: 'benchmark', leaf_id: 'benchmark:douyin:works',
    source_label: '对标监控 · douyin', author: '对标A', form: 'short_video',
    title: i === 0 ? 'AI剪辑避坑：3个坑别踩' : `对标日常 ${i}`,
    metrics: { likes: i === 0 ? 900 : 100, collects: i === 0 ? 600 : 10 },
  }));
  const all = [...items, ...bench];
  const { themes } = distillProfile(all);
  const cross = crossAnalysis({
    themes, own_items: all,
    hotspots: [item({ item_key: 'h9', source_kind: 'hotspot', title: 'AI剪辑热点', metrics: { likes: 9999 } })],
    benchmark: bench, negated_themes: ['数字人带货'],
  });
  const topics = buildTopics(cross, themes, all);
  const d = buildDecisionBrief({
    topics, cross, items: all,
    previous_topics: [{ title: '上轮选题', status: 'joined_library', published: false,
      predicted_likes: 100, actual_likes: null }],
    inventory: { library_count: 5, ready_count: 1, published_count: 1 },
    style_deviations: ['开头钩子偏弱'],
  });
  assert.ok(d.main_topic, '主推 1 条');
  assert.equal(d.main_topic!.role, 'main');
  assert.ok(d.main_topic!.why_fire.length > 0);
  assert.ok(d.main_topic!.search_terms.length >= 1);
  assert.ok(d.main_topic!.cost_minutes > 0);
  assert.ok(d.backup_topics.length >= 1 && d.backup_topics.length <= 3);
  assert.ok(d.backup_topics.every((t) => ['steady', 'hot', 'long_tail'].includes(t.role)));
  assert.ok(d.account_diagnosis.missing.some((m) => m.includes('未接通')));
  assert.ok(d.benchmark_reuse.items[0].relative_multiple !== null);
  assert.equal(d.benchmark_reuse.items[0].replicability.checks.length, 4);
  assert.equal(d.monetization.attribution_status, 'not_connected');
  assert.equal(d.reconciliation.previous_recommended, 1);
  assert.equal(d.inventory.inventory_days, 1);
  assert.deepEqual(d.style_deviations, ['开头钩子偏弱']);
});
check('决策简报：无发布数据诊断诚实缺项不假造', () => {
  const d = buildDecisionBrief({ topics: [], cross: [], items: [] });
  assert.equal(d.main_topic, null);
  assert.ok(d.account_diagnosis.headline.includes('数据不够'));
  assert.equal(d.account_diagnosis.own_median_likes, null);
});
check('演化时间线：按月聚合', () => {
  const tl = evolutionTimeline(items);
  assert.ok(tl.length >= 1 && tl[0].item_count >= 1);
});

check('定时：周一 8 点默认、静默时段跨夜判定', () => {
  const from = new Date('2026-12-30T10:00:00'); // 周三
  const next = nextWeeklyRun(1, '08:00', from);
  assert.equal(((next.getDay() + 6) % 7) + 1, 1);
  assert.equal(next.getHours(), 8);
  assert.equal(inQuietHours(new Date('2026-12-30T23:30:00'), '22:00', '08:00'), true);
  assert.equal(inQuietHours(new Date('2026-12-30T10:00:00'), '22:00', '08:00'), false);
});
check('增量哈希：同集合不变、变更即变', () => {
  const a = itemsContentHash(items);
  assert.equal(a, itemsContentHash([...items].reverse()));
  assert.notEqual(a, itemsContentHash(items.map((i, idx) => idx === 0 ? { ...i, body: '改了' } : i)));
});
check('导出 Markdown 带出处与水印', () => {
  const { drafts } = distillProfile(items);
  const md = exportProfileMarkdown({
    profile: drafts.map((d) => ({ ...d, updated_at: null })),
    brief: null, exported_at: '2026-12-30T00:00:00Z',
  });
  assert.ok(md.includes('出处'));
  assert.ok(md.includes('来源水印'));
});

console.log(`analysis.spec: ${passed} passed`);
