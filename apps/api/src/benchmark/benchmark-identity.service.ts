import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { StorageService } from '../storage/storage.service';

const now = () => new Date().toISOString();
export const normNameKey = (s: string) => String(s ?? '').trim().toLowerCase().replace(/\s+/g, '');

export interface IdentityMember {
  kind: 'monitor' | 'candidate';
  platform: string;
  account_id: string | null;
  candidate_id: string | null;
  author_id: string;
  name: string;
  follower_count: number | null;
}

export interface IdentityGroup {
  id: string | null;
  name_key: string;
  display_name: string;
  status: 'suspected' | 'confirmed' | 'rejected' | 'split';
  platforms: string[];
  members: IdentityMember[];
  note: string;
}

/**
 * P2 跨平台同人（纯分组）：同昵称出现在 ≥2 平台只作疑似，
 * 绝不自动合并——同名不同人太常见，必须人工确认。
 */
export function groupSuspected(members: IdentityMember[]): IdentityGroup[] {
  const byName = new Map<string, IdentityMember[]>();
  for (const m of members) {
    const key = normNameKey(m.name);
    if (!key) continue;
    (byName.get(key) ?? byName.set(key, []).get(key)!).push(m);
  }
  const out: IdentityGroup[] = [];
  for (const [name_key, list] of byName) {
    const platforms = [...new Set(list.map((m) => m.platform))];
    if (platforms.length < 2) continue;
    out.push({
      id: null,
      name_key,
      display_name: list[0].name,
      status: 'suspected',
      platforms,
      members: list,
      note: '跨平台同名，疑似同人待确认；确认前各平台账号仍分开监控，不自动合并。',
    });
  }
  return out.sort((a, b) => b.platforms.length - a.platforms.length);
}

const memberKey = (m: IdentityMember) => `${m.kind}:${m.account_id ?? m.candidate_id ?? `${m.platform}|${m.author_id}|${normNameKey(m.name)}`}`;

/**
 * 同人合并落库：确认/拒绝/拆分都留痕。
 * - confirmed：成员快照落库，后续同名新账号自动挂到该组（只挂标记，不改各平台监控本身）
 * - rejected/split：不再反复提示，可用 reset 恢复提示
 * - 拆出单个成员：记入 excluded，该成员不再被提示合并，其余成员保持合并
 */
@Injectable()
export class BenchmarkIdentityService {
  constructor(private readonly db: StorageService) {}

  private currentMembers(ws: string): IdentityMember[] {
    const accounts = this.db.all(
      'SELECT id, platform, external_uid, name, followers FROM video_intel_accounts WHERE workspace_id=?', ws,
    ) as any[];
    const candidates = this.db.all(
      "SELECT id, platform, author_id, name, follower_count FROM benchmark_candidates WHERE workspace_id=? AND status='pending'", ws,
    ) as any[];
    return [
      ...accounts.map((a) => ({
        kind: 'monitor' as const,
        platform: String(a.platform || 'douyin'),
        account_id: String(a.id),
        candidate_id: null,
        author_id: String(a.external_uid ?? ''),
        name: String(a.name ?? ''),
        follower_count: a.followers > 0 ? Number(a.followers) : null,
      })),
      ...candidates.map((c) => ({
        kind: 'candidate' as const,
        platform: String(c.platform),
        account_id: null,
        candidate_id: String(c.id),
        author_id: String(c.author_id ?? ''),
        name: String(c.name ?? ''),
        follower_count: c.follower_count ?? null,
      })),
    ];
  }

  private links(ws: string) {
    return this.db.all('SELECT * FROM benchmark_identity_links WHERE workspace_id=?', ws) as any[];
  }

  list(ws: string) {
    const members = this.currentMembers(ws);
    const suspectedAll = groupSuspected(members);
    const links = this.links(ws);
    const byKey = new Map(links.map((l) => [l.name_key, l]));
    const suspected: IdentityGroup[] = [];
    const confirmed: IdentityGroup[] = [];
    const dismissed: IdentityGroup[] = [];

    for (const g of suspectedAll) {
      const link = byKey.get(g.name_key);
      if (!link) { suspected.push(g); continue; }
      const excluded: string[] = JSON.parse(link.excluded_json || '[]');
      const visible = g.members.filter((m) => !excluded.includes(memberKey(m)));
      const platforms = [...new Set(visible.map((m) => m.platform))];
      const group: IdentityGroup = {
        id: link.id, name_key: g.name_key, display_name: link.display_name,
        status: link.status, platforms, members: visible,
        note: link.status === 'confirmed'
          ? '已人工确认同人：各平台账号合并展示标记，同步与作品仍按平台分开，不混算粉丝。'
          : '已标记不是同人/已拆分，不再提示；需要时可恢复提示。',
      };
      if (link.status === 'confirmed') {
        if (platforms.length >= 2) confirmed.push(group);
        else suspected.push({ ...g, note: '已确认的同人组只剩一个平台成员在监控中，另一平台加入后自动挂回。' });
      } else dismissed.push(group);
    }
    // 已确认但当前成员已不在监控/候选里（如账号被移除）：仍报出来，可解散，不假装还在
    for (const link of links) {
      if (suspectedAll.some((g) => g.name_key === link.name_key)) continue;
      const saved: IdentityMember[] = JSON.parse(link.members_json || '[]');
      const group: IdentityGroup = {
        id: link.id, name_key: link.name_key, display_name: link.display_name,
        status: link.status, platforms: [...new Set(saved.map((m) => m.platform))], members: saved,
        note: '当前监控与候选里已找不到这组同名成员（账号可能已移除），记录保留，可解散清理。',
      };
      if (link.status === 'confirmed') confirmed.push(group); else dismissed.push(group);
    }
    return {
      suspected, confirmed, dismissed,
      note: '同名只作疑似提示，人工确认才合并；合并只做身份标记，各平台同步、作品与粉丝仍分开看，不自动合并、不混算。',
    };
  }

  /** 账号列表挂身份标记：只认已确认组 */
  identityOf(ws: string, accountId: string, name: string) {
    const link = this.db.get(
      "SELECT * FROM benchmark_identity_links WHERE workspace_id=? AND name_key=? AND status='confirmed'",
      ws, normNameKey(name),
    ) as any;
    if (!link) return null;
    const excluded: string[] = JSON.parse(link.excluded_json || '[]');
    if (excluded.some((k) => k === `monitor:${accountId}`)) return null;
    const saved: IdentityMember[] = JSON.parse(link.members_json || '[]');
    return {
      identity_id: link.id as string,
      identity_name: link.display_name as string,
      identity_platforms: [...new Set(saved.map((m) => m.platform))],
    };
  }

  private upsert(ws: string, nameKey: string, status: string, members: IdentityMember[], excluded: string[] = []) {
    const ts = now();
    const id = createHash('sha256').update(`${ws}|${nameKey}`).digest('hex').slice(0, 32);
    const display = members[0]?.name ?? nameKey;
    this.db.run(
      `INSERT INTO benchmark_identity_links
         (id,workspace_id,name_key,display_name,status,members_json,excluded_json,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?)
       ON CONFLICT(workspace_id, name_key) DO UPDATE SET
         display_name=excluded.display_name, status=excluded.status,
         members_json=excluded.members_json, excluded_json=excluded.excluded_json,
         updated_at=excluded.updated_at`,
      id, ws, nameKey, display, status, JSON.stringify(members), JSON.stringify(excluded), ts, ts,
    );
    return id;
  }

  private groupOr400(ws: string, nameKeyRaw: string) {
    const nameKey = normNameKey(nameKeyRaw);
    if (!nameKey) throw new BadRequestException('缺少同人组标识');
    const group = groupSuspected(this.currentMembers(ws)).find((g) => g.name_key === nameKey);
    if (!group) throw new NotFoundException('这组跨平台同名已不存在（成员可能已移除），请刷新');
    return group;
  }

  confirm(ws: string, nameKeyRaw: string) {
    const group = this.groupOr400(ws, nameKeyRaw);
    const id = this.upsert(ws, group.name_key, 'confirmed', group.members);
    return { ok: true, id, name_key: group.name_key, status: 'confirmed', platforms: group.platforms, member_count: group.members.length };
  }

  reject(ws: string, nameKeyRaw: string) {
    const group = this.groupOr400(ws, nameKeyRaw);
    const id = this.upsert(ws, group.name_key, 'rejected', group.members);
    return { ok: true, id, name_key: group.name_key, status: 'rejected' };
  }

  /**
   * 拆分：带 member_key 拆出单个成员（其余保持合并，拆出者不再提示）；
   * 不带则整组解散（记 split，不再反复提示，可恢复）。
   */
  split(ws: string, id: string, memberKeyRaw?: string) {
    const link = this.db.get('SELECT * FROM benchmark_identity_links WHERE id=? AND workspace_id=?', id, ws) as any;
    if (!link) throw new NotFoundException('同人组不存在，请刷新');
    const saved: IdentityMember[] = JSON.parse(link.members_json || '[]');
    const excluded: string[] = JSON.parse(link.excluded_json || '[]');
    const mk = String(memberKeyRaw ?? '').trim();
    if (mk) {
      if (!saved.some((m) => memberKey(m) === mk)) throw new BadRequestException('该成员不在这组里，请刷新');
      const nextExcluded = [...new Set([...excluded, mk])];
      const remaining = saved.filter((m) => !nextExcluded.includes(memberKey(m)));
      const platforms = [...new Set(remaining.map((m) => m.platform))];
      const status = platforms.length >= 2 ? 'confirmed' : 'split';
      this.upsert(ws, link.name_key, status, saved, nextExcluded);
      return { ok: true, id, status, remaining_platforms: platforms };
    }
    this.upsert(ws, link.name_key, 'split', saved, excluded);
    return { ok: true, id, status: 'split' };
  }

  /** 恢复提示：清掉拒绝/拆分记录，疑似组重新出现 */
  reset(ws: string, nameKeyRaw: string) {
    const nameKey = normNameKey(nameKeyRaw);
    this.db.run('DELETE FROM benchmark_identity_links WHERE workspace_id=? AND name_key=?', ws, nameKey);
    return { ok: true, name_key: nameKey };
  }
}
