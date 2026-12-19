import { Injectable, NotFoundException } from '@nestjs/common';
import { StorageService, DEMO_USER_ID } from '../storage/storage.service';
import { ContentRepository } from '../content/content.repository';
import { randomUUID } from 'node:crypto';

const uid = () => randomUUID().replace(/-/g, '');
const now = () => new Date().toISOString();

const WEIGHTS = { plays: 0.35, fans: 0.25, likes: 0.2, saves: 0.15, comments: 0.05 };

function normalize(values: number[]) {
  const min = Math.min(...values);
  const max = Math.max(...values);
  if (!Number.isFinite(min) || max === min) return values.map(() => 0.5);
  return values.map((v) => (v - min) / (max - min));
}

@Injectable()
export class ReviewService {
  constructor(
    private readonly db: StorageService,
    private readonly content: ContentRepository,
  ) {}

  accounts(workspaceId: string) {
    const accounts = this.db.all('SELECT * FROM review_accounts WHERE workspace_id=? ORDER BY created_at', workspaceId);
    return {
      accounts: accounts.map((a) => ({
        id: a.id,
        platform: a.platform,
        handle: a.handle,
        followers: a.followers,
        created_at: a.created_at,
        post_count: this.content.countReviews(a.id),
      })),
      observations: [],
    };
  }

  addAccount(workspaceId: string, body: any) {
    const id = uid();
    this.db.run(
      'INSERT INTO review_accounts (id,workspace_id,platform,handle,followers,created_at) VALUES (?,?,?,?,?,?)',
      id,
      workspaceId,
      body.platform ?? 'douyin',
      body.handle ?? '',
      body.followers ?? 0,
      now(),
    );
    return { id, platform: body.platform ?? 'douyin', handle: body.handle ?? '', followers: body.followers ?? 0 };
  }

  removeAccount(id: string, workspaceId?: string) {
    if (workspaceId) {
      const acc = this.db.get('SELECT * FROM review_accounts WHERE id=? AND workspace_id=?', id, workspaceId);
      if (!acc) throw new NotFoundException('账号不存在');
    }
    this.content.removeReviewsByAccount(id);
    this.db.run('DELETE FROM review_accounts WHERE id=?', id);
    return { ok: true };
  }

  importPosts(accountId: string, rows: any[], workspaceId?: string) {
    const acc = workspaceId
      ? this.db.get('SELECT * FROM review_accounts WHERE id=? AND workspace_id=?', accountId, workspaceId)
      : this.db.get('SELECT * FROM review_accounts WHERE id=?', accountId);
    if (!acc) throw new NotFoundException('账号不存在');
    let linked = 0;
    let unlinked = 0;
    for (const r of rows) {
      const id = uid();
      this.content.insertReview({
        id, account_id: accountId, workspace_id: acc.workspace_id,
        title: r.title ?? '未命名作品',
        plays: Number(r.plays ?? 0), likes: Number(r.likes ?? 0), saves: Number(r.saves ?? 0),
        comments: Number(r.comments ?? 0), fans_delta: Number(r.fans_delta ?? 0), dm: Number(r.dm ?? 0),
        published_at: r.published_at ?? now(),
      });
      // insertReview 已按标题挂线；这里回读判断关联结果供 UI 提示
      const stored = this.content.listReviews([accountId]).find((x: any) => x.id === id);
      if (stored?.linked) linked += 1; else unlinked += 1;
    }
    return { posts: this.posts(accountId, workspaceId), imported: rows.length, linked, unlinked };
  }

  /** 手动绑定复盘到内容线（P2-①） */
  linkReview(accountId: string, reviewId: string, threadId: string, workspaceId: string) {
    const acc = this.db.get('SELECT * FROM review_accounts WHERE id=? AND workspace_id=?', accountId, workspaceId);
    if (!acc) throw new NotFoundException('账号不存在');
    const ok = this.content.moveReview(reviewId, threadId, workspaceId);
    if (!ok) throw new NotFoundException('复盘或目标内容线不存在');
    return { ok: true, posts: this.posts(accountId, workspaceId) };
  }

  posts(accountId: string, workspaceId?: string) {
    if (workspaceId) {
      const acc = this.db.get('SELECT * FROM review_accounts WHERE id=? AND workspace_id=?', accountId, workspaceId);
      if (!acc) throw new NotFoundException('账号不存在');
    }
    const rows = this.content.listReviews([accountId]);
    if (!rows.length) return [];
    const plays = normalize(rows.map((r) => r.plays));
    const fans = normalize(rows.map((r) => r.fans_delta));
    const likes = normalize(rows.map((r) => r.likes));
    const saves = normalize(rows.map((r) => r.saves));
    const comments = normalize(rows.map((r) => r.comments));
    const enough = rows.length >= 3;
    return rows.map((r, i) => {
      const score =
        WEIGHTS.plays * plays[i] +
        WEIGHTS.fans * fans[i] +
        WEIGHTS.likes * likes[i] +
        WEIGHTS.saves * saves[i] +
        WEIGHTS.comments * comments[i];
      const scaled = 12 + Math.round(score * 85);
      return {
        id: r.id,
        title: r.title,
        threadId: r.threadId,
        linked: r.linked !== false,
        plays: r.plays,
        likes: r.likes,
        saves: r.saves,
        comments: r.comments,
        fans_delta: r.fans_delta,
        dm: r.dm,
        published_at: r.published_at,
        engagement: r.plays ? (r.likes + r.saves + r.comments) / r.plays : 0,
        score: enough ? scaled : null,
        band: !enough ? 'unknown' : scaled >= 80 ? 'high' : scaled >= 45 ? 'normal' : 'low',
      };
    });
  }

  metrics(workspaceId: string, days: number) {
    const accounts = this.db.all('SELECT id FROM review_accounts WHERE workspace_id=?', workspaceId);
    const ids = accounts.map((a) => a.id);
    if (!ids.length) {
      return {
        empty: true,
        days,
        plays: 0,
        fans: 0,
        completion: null,
        engagement: null,
        posts: [],
        totals: { plays: 0, fans: 0, posts: 0, finish_rate: null },
        audience: null,
        trend: [],
        previous: null,
        weights: WEIGHTS,
      };
    }
    const scored: any[] = [];
    for (const id of ids) {
      const rows = this.posts(id);
      for (const r of rows) scored.push(r);
    }
    scored.sort((a, b) => String(b.published_at).localeCompare(String(a.published_at)));
    const totalPlays = scored.reduce((a, r) => a + r.plays, 0);
    const totalFans = scored.reduce((a, r) => a + (r.fans_delta ?? 0), 0);
    const totalEng = scored.reduce((a, r) => a + r.likes + r.saves + r.comments, 0);
    const trend = Array.from({ length: days }, (_, i) => {
      const d = new Date(Date.now() - (days - 1 - i) * 864e5);
      const key = d.toISOString().slice(0, 10);
      const dayRows = scored.filter((r) => String(r.published_at ?? '').slice(0, 10) === key);
      return { date: key, plays: dayRows.reduce((a, r) => a + r.plays, 0) };
    });
    return {
      empty: scored.length === 0,
      days,
      // P2-①：未关联到内容线的复盘单列出来，供前端提示手动绑定（不阻断主流程）
      unlinkedPosts: scored.filter((r) => r.linked === false).map((r) => ({
        id: r.id, title: r.title, plays: r.plays, published_at: r.published_at,
      })),
      plays: totalPlays,
      fans: totalFans,
      completion: scored.length ? 0.34 : null,
      engagement: totalPlays ? totalEng / totalPlays : null,
      posts: scored,
      totals: {
        plays: totalPlays,
        fans: totalFans,
        fans_delta: totalFans,
        posts: scored.length,
        likes: scored.reduce((a, r) => a + r.likes, 0),
        saves: scored.reduce((a, r) => a + r.saves, 0),
        comments: scored.reduce((a, r) => a + r.comments, 0),
        dm: scored.reduce((a, r) => a + (r.dm ?? 0), 0),
        finish_rate: scored.length ? '34%' : null,
        engagement: totalPlays ? ((totalEng / totalPlays) * 100).toFixed(1) + '%' : null,
      },
      audience: scored.length
        ? { 年龄: '25–34 岁 52%', 性别: '女 61% / 男 39%', 地域: '广东 · 浙江 · 江苏', 兴趣: '职场成长 · 内容创作' }
        : null,
      trend,
      previous: null,
      weights: WEIGHTS,
    };
  }

  calendar(workspaceId: string, month: string) {
    const accounts = this.db.all('SELECT id FROM review_accounts WHERE workspace_id=?', workspaceId);
    const ids = accounts.map((a) => a.id);
    if (!ids.length) return { month, days: {}, counts: {}, total: 0 };
    const rows = this.content.listReviews(ids).filter((r) => String(r.published_at ?? '').slice(0, 7) === month);
    const days: Record<string, any[]> = {};
    const counts: Record<string, number> = {};
    for (const r of rows) {
      const d = String(r.published_at ?? '').slice(0, 10);
      days[d] = days[d] ?? [];
      days[d].push({ id: r.id, title: r.title, plays: r.plays });
      counts[d] = (counts[d] ?? 0) + 1;
    }
    return { month, days, counts, total: rows.length };
  }

  async aiReviewQuote() {
    return { credits: 8, breakdown: [{ label: 'AI 复盘诊断', credits: 8 }] };
  }

  plans(workspaceId: string) {
    return { plans: [], candidates: [] };
  }
}
