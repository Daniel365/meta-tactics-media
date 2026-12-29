import { Injectable, NotFoundException } from '@nestjs/common';
import { aggregateAccount, medianOf, posOrNull, type WorkRow } from './benchmark-aggregate';
import { StorageService } from '../storage/storage.service';

/**
 * 赛道地图：把本工作台 video_intel 里的真实作品聚类成「主赛道 × 二级细分」，
 * 只对外给聚合数字，明细走分页接口。
 *
 * 为什么拆两个接口：参考站 gxai 的 /sector-map 一次返回 808 KB / 10 s，
 * 首屏只要饼图、折线、柱状三块聚合数字。这里 summary 只带聚合，博主明细走 creators。
 */

/**
 * AI 锚点：作品必须至少命中一个，才允许进入赛道地图。
 * 采集库里混着职场、创业、带货等泛内容，没有锚点就不是 AI 赛道样本。
 *
 * ASCII 锚点按词边界匹配：`ai` 不能命中「said」「主id」，但能命中「#ai」「AI工具」「aigc」
 * （中文没有空格分隔，所以 `ai` 的边界只约束左/右为非字母数字字符或中文）。
 */
const ASCII_ANCHORS = [
  'ai', 'aigc', 'agent', 'agents', 'codex', 'claude', 'gpt', 'gemini', 'deepseek', 'openai',
  'mcp', 'sora', 'prompt', 'midjourney', 'trae', 'cursor', 'vibe\\s*coding', 'workbuddy',
];
const CN_ANCHORS = [
  '人工智能', '大模型', '智能体', '豆包', '通义', '即梦', '可灵', '提示词', '机器学习', '算力',
  '数字人', '工作流', '自动化', '知识库', '剪映', '绘画', '口播',
];
const ANCHOR_RE = new RegExp(
  `(?:(?<![a-z0-9])(?:${ASCII_ANCHORS.join('|')})(?![a-z0-9]))|(?:${CN_ANCHORS.join('|')})`,
);

/** 主赛道规则表：本机口径，命中 title + hashtags 即归类 */
const MACRO_RULES: Array<{
  key: string;
  label: string;
  audience: string;
  monetization: string;
  content_form: string;
  words: string[];
  sub_tracks: Array<{ name: string; words: string[] }>;
}> = [
  {
    key: '工具实操',
    label: 'AI 工具实操与 Agent 编程',
    audience: '用 AI 工具、Agent 自动化工作流、AI 编程（Vibe Coding）与个人知识库解决具体任务、提升生产力的人',
    monetization: '工具商单 / 工作流模板交付 / 实战训练营 / 知识付费',
    content_form: '痛点开屏 + 桌面录屏实操 + 提示词/工作流前后对比',
    words: ['工具', 'agent', '工作流', 'skill', '技能', '插件', 'codex', 'claude', 'cursor', '编程', 'vibe', 'coding', 'mcp', '教程', '实操', '自动化', '知识库', '提示词', 'prompt', '效率'],
    sub_tracks: [
      { name: 'Agent 与自动化工作流', words: ['agent', '工作流', '自动化', '智能体'] },
      { name: 'AI 编程与 Vibe Coding', words: ['编程', 'vibe', 'coding', 'codex', 'cursor', 'claude', '代码'] },
      { name: '开源 Skills 与 MCP', words: ['skill', '技能', 'mcp', '插件', '开源', 'github'] },
      { name: 'AI 工具测评与提示词入门', words: ['测评', '提示词', 'prompt', '入门', '对比'] },
      { name: 'AI 办公提效与知识库', words: ['办公', '知识库', '文档', '表格', 'ppt', '会议'] },
    ],
  },
  {
    key: 'AIGC创作',
    label: 'AIGC 视觉与内容创作',
    audience: '把 AI 用进视频剪辑、口播数字人、AI 绘画视觉、AI 短剧漫剧分镜与音乐声音创作的内容创作者',
    monetization: '品牌视觉商单 / 即梦·剪映模板分成 / 漫剧小程序挂载 / 商拍代制作',
    content_form: '成片前后对比 + 提示词/参数复盘 + 分镜与音色拆解',
    words: ['剪辑', '口播', '数字人', '绘画', '视觉', '短剧', '漫剧', '分镜', '音乐', '音色', '配音', '即梦', '可灵', 'sora', 'mj', 'midjourney', '生成视频', '出图', '封面', '运镜', 'aigc'],
    sub_tracks: [
      { name: 'AI 剪辑、口播与数字人', words: ['剪辑', '口播', '数字人', '配音'] },
      { name: 'AI 绘画、视觉与电商设计', words: ['绘画', '视觉', '出图', '电商', '设计', 'mj', 'midjourney'] },
      { name: 'AI 音乐、配音与声音克隆', words: ['音乐', '音色', '克隆', '声音', '歌曲'] },
      { name: 'AI 短剧、漫剧与动态分镜', words: ['短剧', '漫剧', '分镜', '动态'] },
    ],
  },
  {
    key: '搞钱变现',
    label: 'AI 商业搞钱与副业变现',
    audience: '想用 AI 做副业、接单、做 IP 变现或开一人公司，关心真实收入路径的人',
    monetization: '接单交付 / 陪跑训练营 / 社群与私域 / 一人公司咨询',
    content_form: '收入截图 + 真实交付过程 + 客户案例拆解',
    // 注意：这里不放「团队」「运营」「创业」这类泛词——它们会命中职场与新媒体运营内容。
    words: ['变现', '搞钱', '副业', '接单', '月入', '赚钱', '收入', '私域', '陪跑', '一人公司', '超级个体', '商单', '报价', '客户', '商业化'],
    sub_tracks: [
      { name: '副业接单与真实收入', words: ['副业', '接单', '月入', '收入', '赚钱', '报价', '商单'] },
      { name: '一人公司与小团队运营', words: ['一人公司', '超级个体', '一人团队', '个人ip'] },
      { name: '私域、社群与课程交付', words: ['私域', '社群', '课程', '训练营', '陪跑'] },
    ],
  },
  {
    key: '资讯解读',
    label: 'AI 热点资讯与行业解读',
    audience: '需要快速跟上大模型发布、行业变化与政策动向的从业者与爱好者',
    monetization: '资讯号流量分成 / 媒体与厂商合作 / 深度付费专栏',
    content_form: '快讯口播 + 大模型发布深度解读 + 趋势盘点',
    // 「财报/融资/收入」这类商业事实也属于行业解读口径；这里只收资讯向的词，不收「工具」「教程」
    words: ['发布', '更新', '新闻', '资讯', '解读', '盘点', '趋势', '发布会', 'openai', 'gpt', 'gemini', 'deepseek', '豆包', '通义', '大模型', '行业', '财报', '融资', '营收', '市值', '调研'],
    sub_tracks: [
      { name: '大模型发布与深度测评解读', words: ['发布', '测评', 'openai', 'gpt', 'gemini', 'deepseek', '豆包', '大模型'] },
      { name: '行业趋势与政策动向', words: ['趋势', '行业', '政策', '盘点', '解读'] },
    ],
  },
];

interface Row {
  id: string;
  aweme_id: string;
  title: string;
  hashtags: string;
  author_nickname: string;
  author_sec_uid: string;
  author_unique_id: string;
  author_avatar_url: string;
  author_followers: number;
  likes: number;
  comments: number;
  url: string;
  cover_url: string;
  fetched_at: string;
}

interface Creator {
  name: string;
  sec_uid: string;
  unique_id: string;
  avatar_url: string;
  followers: number | null;
  follower_count: number | null;
  metric_name: 'likes';
  metric_label: string;
  median_performance: number | null;
  best_performance: number | null;
  recent_30d_count: number;
  outlier_count: number;
  max_multiplier: number | null;
  baseline_sample: number;
  baseline_ready: boolean;
  last_effective_at: string | null;
  macro: string;
  sub_track: string;
  tier_label: string;
  low_fan_hit: boolean;
  work_count: number;
  recent_7d: number;
  median_likes: number | null;
  high_likes: number;
  best_likes: number | null;
  like_fan_ratio: number | null;
  best_title: string;
  best_url: string;
  best_aweme_id: string;
  identity_verified: boolean;
}

@Injectable()
export class SectorMapService {
  /** summary 缓存：聚合很贵，60 s 内复用；任何采集/增删都会 invalidate */
  private cache = new Map<string, { at: number; data: any }>();
  private readonly TTL = 60_000;
  /** 窗口：近 45 天；样本不足时退化成全部 */
  private readonly WINDOW_DAYS = 45;

  constructor(private readonly db: StorageService) {}

  invalidate(ws?: string) {
    if (ws) this.cache.delete(ws);
    else this.cache.clear();
  }

  /**
   * 分类一条作品：返回命中的主赛道与二级细分。
   *
   * 关键约束：必须是 **AI 相关**的作品才进赛道。
   * 库里混着大量「职场干货 / 创业搞钱 / 新媒体运营」的泛内容（采集口径宽），
   * 如果只按赛道词命中，「团队」「运营」这种词会把职场类作品算进「一人公司与小团队运营」。
   * 所以先要求 AI 锚点，再在锚点成立的前提下算赛道词与细分词。
   */
  private classify(row: Row): { macro: string; sub: string; sub_key: string } {
    const hay = `${row.title ?? ''} ${row.hashtags ?? ''}`.toLowerCase();
    if (!ANCHOR_RE.test(hay)) return { macro: '', sub: '', sub_key: '' };

    let best: { macro: string; sub: string; sub_key: string; score: number } | null = null;
    for (const m of MACRO_RULES) {
      const score = m.words.reduce((n, w) => (hay.includes(w.toLowerCase()) ? n + 1 : n), 0);
      if (!score) continue;
      let sub = '';
      let subScore = 0;
      for (const s of m.sub_tracks) {
        const sc = s.words.reduce((n, w) => (hay.includes(w.toLowerCase()) ? n + 1 : n), 0);
        if (sc > subScore) { subScore = sc; sub = s.name; }
      }
      // 二级词一个都没命中：落到该主赛道的兜底细分，避免出现「有赛道没细分」的空格
      if (!sub) sub = m.sub_tracks[0].name;
      if (!best || score > best.score) best = { macro: m.key, sub, sub_key: sub, score };
    }
    return best ? { macro: best.macro, sub: best.sub, sub_key: best.sub_key } : { macro: '', sub: '', sub_key: '' };
  }

  /** 拉取本工作台窗口内的作品（已按 aweme_id 去重） */
  private rows(ws: string): Row[] {
    const since = new Date(Date.now() - this.WINDOW_DAYS * 864e5).toISOString();
    const all = this.db.all(
      `SELECT id, aweme_id, title, hashtags, author_nickname, author_sec_uid, author_unique_id,
              author_avatar_url, author_followers, likes, comments, url, cover_url, fetched_at
         FROM video_intel WHERE workspace_id=? AND likes>0 ORDER BY likes DESC`,
      ws,
    ) as Row[];
    const inWindow = all.filter((r) => String(r.fetched_at ?? '') >= since);
    // 窗口内样本太少时退化成全部，宁可口径宽也不要空图
    return inWindow.length >= 20 ? inWindow : all;
  }

  /** 低粉阈值与热点分析同源：读工作台采集规则，不再写死 1 万 / 1000（§5 黑马阈值统一） */
  private lowFansRules(ws: string) {
    const row = this.db.get('SELECT collect_rules FROM workspace_settings WHERE workspace_id=?', ws) as any;
    let parsed: any = {};
    try { parsed = JSON.parse(row?.collect_rules || '{}'); } catch { parsed = {}; }
    const int = (v: any, d: number) => { const n = Number(v); return Number.isFinite(n) ? Math.round(n) : d; };
    return {
      low_fans_max: int(parsed.low_fans_max, 10000),
      low_fans_min_likes: int(parsed.low_fans_min_likes, 1000),
      like_fan_ratio_min: 1,
    };
  }

  private isLowFans(r: { author_followers: number; likes: number }, rules: ReturnType<SectorMapService['lowFansRules']>) {
    return r.author_followers > 0 && r.author_followers <= rules.low_fans_max
      && r.likes >= rules.low_fans_min_likes && r.likes / r.author_followers >= rules.like_fan_ratio_min;
  }

  private keyOf(r: Row) {
    return String(r.author_sec_uid || r.author_unique_id || r.author_nickname || '').trim();
  }

  private median(nums: number[]): number {
    return medianOf(nums) ?? 0;
  }

  private build(ws: string) {
    const lowFans = this.lowFansRules(ws);
    const rows = this.rows(ws);
    const nowMs = Date.now();
    const W = 7 * 864e5;

    // 作品分类
    const tagged = rows.map((r) => ({ r, tag: this.classify(r) }));
    const matched = tagged.filter((t) => t.tag.macro);
    const unclassified = tagged.length - matched.length;

    // 博主总数：去重后的创作者 key（赛道卡里的 creator_count 另有口径，按赛道内去重）
    const totalCreators = new Set(matched.map(({ r }) => this.keyOf(r)).filter(Boolean)).size;

    const groups = MACRO_RULES.map((m) => {
      const groupRows = matched.filter((t) => t.tag.macro === m.key).map((t) => t.r);
      const creatorKeys = new Set(groupRows.map((r) => this.keyOf(r)).filter(Boolean));
      const likes = groupRows.map((r) => r.likes ?? 0);
      const highThreshold = Math.max(500, Math.round(this.median(likes) * 2));

      // 二级细分
      const sub_tracks = m.sub_tracks.map((s) => {
        const subRows = matched.filter((t) => t.tag.macro === m.key && t.tag.sub === s.name).map((t) => t.r);
        const subCreators = [...new Set(subRows.map((r) => this.keyOf(r)).filter(Boolean))];
        const top = subRows[0];
        return {
          name: s.name,
          work_count: subRows.length,
          share_pct: groupRows.length ? Math.round((subRows.length / groupRows.length) * 1000) / 10 : 0,
          creator_count: subCreators.length,
          sample_creators: subCreators
            .map((k) => groupRows.find((r) => this.keyOf(r) === k)?.author_nickname ?? k)
            .filter(Boolean)
            .slice(0, 4),
          median_likes: this.median(subRows.map((r) => r.likes ?? 0)),
          top_work_title: top?.title ?? '',
          top_work_url: top?.url ?? '',
        };
      }).sort((a, b) => b.work_count - a.work_count);

      // 双周期：近 7 天 vs 前 7 天。video_intel 无发布时间字段，分窗用采集观测时间 fetched_at 并明示，不冒充发布时间
      const recent = groupRows.filter((r) => new Date(r.fetched_at).getTime() >= nowMs - W);
      const previous = groupRows.filter((r) => {
        const t = new Date(r.fetched_at).getTime();
        return t >= nowMs - 2 * W && t < nowMs - W;
      });
      const recentMedian = this.median(recent.map((r) => r.likes ?? 0));
      const previousMedian = this.median(previous.map((r) => r.likes ?? 0));
      const change = previous.length && recent.length && previousMedian > 0
        ? Math.round(((recentMedian - previousMedian) / previousMedian) * 1000) / 10 : 0;
      const series = [{
        platform: 'douyin',
        windows: {
          previous: [new Date(nowMs - 2 * W).toISOString(), new Date(nowMs - W).toISOString()],
          recent: [new Date(nowMs - W).toISOString(), new Date(nowMs).toISOString()],
        },
        observed: { previous: previous.length, recent: recent.length },
        accounts: creatorKeys.size,
        median: { previous: previousMedian, recent: recentMedian },
        change,
        time_basis: 'fetched_at',
        trend: previous.length && recent.length
          ? `${change >= 0 ? '稳中有升' : '热度回落'} ${change >= 0 ? '+' : ''}${change}%`
          : '前窗样本不足，基线待建（不构造基线点）',
        // 只画真实窗口点：前窗无样本就不出前窗点，绝不用 median*0.8 之类构造点补曲线（§5）
        points: [
          ...(previous.length ? [{ label: '前7天', median_likes: previousMedian }] : []),
          ...(recent.length ? [{ label: '近7天', median_likes: recentMedian }] : []),
        ],
      }];

      return {
        key: m.key,
        label: m.label,
        audience: m.audience,
        monetization: m.monetization,
        content_form: m.content_form,
        share_pct: matched.length ? Math.round((groupRows.length / matched.length) * 1000) / 10 : 0,
        creator_share_pct: totalCreators ? Math.round((creatorKeys.size / totalCreators) * 1000) / 10 : 0,
        creator_count: creatorKeys.size,
        work_count: groupRows.length,
        high_likes_threshold: highThreshold,
        likes_samples: likes.length,
        sub_tracks,
        series,
      };
    }).sort((a, b) => b.work_count - a.work_count);

    // 黑马：与热点分析同一低粉判定（工作台规则 low_fans_max / low_fans_min_likes + 赞粉比 ≥1）
    const darkHorses = matched
      .filter(({ r }) => this.isLowFans(r, lowFans))
      .map(({ r, tag }) => ({
        name: r.author_nickname,
        followers: r.author_followers,
        best_likes: r.likes,
        like_fan_ratio: Math.round((r.likes / r.author_followers) * 10) / 10,
        sub_track: tag.sub,
        macro: tag.macro,
        best_title: String(r.title ?? '').slice(0, 80),
        best_url: r.url,
        best_aweme_id: r.aweme_id,
      }))
      .sort((a, b) => b.like_fan_ratio - a.like_fan_ratio);

    // 只有双窗都有样本的赛道才有资格报「升温最佳」，否则 best_group 为空、前端显基线待建
    const best = groups
      .filter((g) => g.series[0]?.observed.previous > 0 && g.series[0]?.observed.recent > 0)
      .sort((a, b) => (b.series[0]?.change ?? 0) - (a.series[0]?.change ?? 0))[0];
    const tracked = this.db.get('SELECT COUNT(*) n FROM video_intel_accounts WHERE workspace_id=?', ws)?.n ?? 0;

    return {
      track: 'AI自媒体',
      as_of: new Date().toISOString(),
      method: '当前仅抖音样本 · 双周期按采集观测时间（非发布时间）分窗',
      platform: 'douyin',
      low_fans_rules: lowFans,
      window_days: this.WINDOW_DAYS,
      groups,
      scanned_works: rows.length,
      matched_works: matched.length,
      unclassified_works: unclassified,
      total_verified_creators: totalCreators,
      tracked_accounts: tracked,
      dark_horse_radar: {
        threshold: lowFans,
        dark_horse_count: darkHorses.length,
        recent_dark_horses: darkHorses.slice(0, 8),
        rising_keywords: [...new Set(darkHorses.slice(0, 12).map((d) => d.sub_track).filter(Boolean))],
      },
      best_group: best ? { key: best.key, label: best.label, change: best.series[0]?.change ?? 0 } : null,
      source_counts: this.sourceCounts(ws),
    };
  }

  private sourceCounts(ws: string) {
    const rows = this.db.all(
      'SELECT source, COUNT(*) n FROM video_intel WHERE workspace_id=? GROUP BY source',
      ws,
    ) as Array<{ source: string; n: number }>;
    const label: Record<string, string> = {
      hot_board: '今日热榜', keyword: '关键词跟踪', account: '监控账号作品', url: '链接解析', seed: '种子快照',
    };
    const out: Record<string, number> = {};
    for (const r of rows) out[label[r.source] ?? r.source ?? '其他'] = r.n;
    return out;
  }

  summary(ws: string) {
    const hit = this.cache.get(ws);
    if (hit && Date.now() - hit.at < this.TTL) return { ...hit.data, cached: true };
    const data = this.build(ws);
    this.cache.set(ws, { at: Date.now(), data });
    return { ...data, cached: false };
  }

  /** 单个主赛道（可下钻到二级细分）的博主分页 */
  creators(ws: string, groupKey: string, q: { sub?: string; sort?: string; offset?: number; limit?: number }) {
    const lowFans = this.lowFansRules(ws);
    const rows = this.rows(ws);
    const offset = Math.max(0, Number(q.offset ?? 0));
    const limit = Math.min(24, Math.max(1, Number(q.limit ?? 12)));
    const sub = String(q.sub ?? '').trim();
    const sort = String(q.sort ?? 'followers');

    const tagged = rows
      .map((r) => ({ r, tag: this.classify(r) }))
      .filter((t) => t.tag.macro === groupKey && (!sub || t.tag.sub === sub));
    if (!tagged.length) {
      // 主赛道名可能在规则表里存在但本工作台没有样本：返回空而不是 404
      const known = MACRO_RULES.find((m) => m.key === groupKey);
      if (!known) throw new NotFoundException('主赛道不存在');
      return { group: groupKey, sub, total: 0, offset, limit, creators: [] };
    }

    const map = new Map<string, Row[]>();
    for (const { r } of tagged) {
      const k = this.keyOf(r);
      if (!k) continue;
      (map.get(k) ?? map.set(k, []).get(k)!).push(r);
    }
    const nowMs = Date.now();
    const creators: Creator[] = [...map.entries()].map(([k, list]) => {
      const sorted = [...list].sort((a, b) => (b.likes ?? 0) - (a.likes ?? 0));
      const best = sorted[0];
      const tag = this.classify(best);
      const likes = list.map((r) => r.likes).filter((n): n is number => n !== null && n !== undefined);
      const recent7d = list.filter((r) => nowMs - new Date(r.fetched_at).getTime() <= 7 * 864e5).length;
      const followers = posOrNull(best.author_followers);
      const workRows: WorkRow[] = list.map((r) => ({
        work_key: `video_intel:${r.aweme_id || r.id}`, source_kind: 'video_intel', row_id: r.id,
        platform: 'douyin', form: 'short_video', title: String(r.title ?? ''), url: r.url ?? '',
        cover_url: r.cover_url || null, likes: r.likes ?? null, reads: null,
        comments: r.comments ?? null, collects: null, shares: null, plays: null,
        follower_count: posOrNull(r.author_followers),
        topics: (() => { try { const v = JSON.parse(r.hashtags || '[]'); return Array.isArray(v) ? v.map(String) : []; } catch { return []; } })(),
        published_at: null, fetched_at: r.fetched_at || null,
        duration_s: null, video_url: null, body_excerpt: null,
      }));
      const { aggregate } = aggregateAccount(workRows, {
        platform: 'douyin', follower_count: followers,
        low_fans_max: lowFans.low_fans_max, low_fans_min_metric: lowFans.low_fans_min_likes,
      });
      const medianLikes = aggregate.median_performance;
      const tier = followers !== null && followers >= 500000 ? '头部大V' : followers !== null && followers >= 50000 ? '垂直中腰部' : followers !== null ? '起号阶段' : '未标注';
      return {
        name: best.author_nickname || k,
        sec_uid: best.author_sec_uid ?? '',
        unique_id: best.author_unique_id ?? '',
        avatar_url: best.author_avatar_url ?? '',
        followers,
        follower_count: followers,
        metric_name: 'likes' as const,
        metric_label: '点赞',
        median_performance: aggregate.median_performance,
        best_performance: aggregate.best_performance,
        recent_30d_count: aggregate.recent_30d_count,
        outlier_count: aggregate.outlier_count,
        max_multiplier: aggregate.max_multiplier,
        baseline_sample: aggregate.baseline_sample,
        baseline_ready: aggregate.baseline_ready,
        last_effective_at: aggregate.last_effective_at,
        macro: tag.macro,
        sub_track: tag.sub || sub,
        tier_label: tier,
        low_fan_hit: aggregate.low_fans_hits > 0,
        work_count: list.length,
        recent_7d: recent7d,
        median_likes: medianLikes,
        high_likes: likes.filter((n) => n >= Math.max(500, (medianLikes ?? 0) * 2)).length,
        best_likes: aggregate.best_likes,
        like_fan_ratio: followers !== null && best.likes !== null && best.likes !== undefined ? Math.round((best.likes / followers) * 10) / 10 : null,
        best_title: String(best.title ?? ''),
        best_url: best.url ?? '',
        best_aweme_id: best.aweme_id ?? '',
        identity_verified: !!best.author_sec_uid,
      };
    });

    const keyOfSort = {
      followers: (c: Creator) => c.follower_count,
      likes: (c: Creator) => c.best_likes,
      median: (c: Creator) => c.median_likes,
      recent: (c: Creator) => c.recent_7d,
      works: (c: Creator) => c.work_count,
      ratio: (c: Creator) => c.like_fan_ratio,
    }[sort] ?? ((c: Creator) => c.follower_count);
    creators.sort((a, b) => {
      const x = keyOfSort(a); const y = keyOfSort(b);
      if (x === null && y === null) return 0;
      if (x === null) return 1;
      if (y === null) return -1;
      return y - x;
    });

    return { group: groupKey, sub, total: creators.length, offset, limit, creators: creators.slice(offset, offset + limit) };
  }
}
