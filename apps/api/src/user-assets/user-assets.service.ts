import {
  BadRequestException, ForbiddenException, Injectable, NotFoundException, OnModuleInit,
} from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { StorageService } from '../storage/storage.service';

const now = () => new Date().toISOString();
const uid = (p: string) => `${p}_${randomUUID().replace(/-/g, '')}`;

/** 授权文案版本：文案变更必须升版本，留痕记录当时版本以便投诉溯源 */
export const CONSENT_TEXT_VERSION = 'v1-20261223';
export const CONSENT_TEXT =
  '我确认该形象/声音为本人，或已取得权利人书面授权；禁止冒充他人、仿冒公众人物及用于诈骗等违法用途。';
/** AI 标识（深度合成标识）：用户资产生成内容默认强制携带，前端/成片据此渲染角标与片尾说明 */
export const AI_LABEL = { required: true, text: 'AI生成', position: 'corner+endcard' } as const;

export type UserAssetKind = 'digital_human' | 'voice';
export type UserAssetStatus =
  | 'pending_review' | 'approved' | 'rejected' | 'disabled' | 'deleted';

/**
 * 用户自加资产合规（数字人/音色）：
 * 上传授权留痕 → pending_review 审核队列 → 管理员通过后仅本人可用；
 * 投诉先行下架（disabled）再核实；全部动作写 asset_reviews/asset_complaints 留痕。
 * 文件本体不在此存：file_refs 只记引用（对象存储 key/本地路径），访问控制在文件层。
 * 活体校验/公众人物比对/机审为二期，未接通前人工审核是唯一放行通道，不自动通过。
 */
@Injectable()
export class UserAssetsService implements OnModuleInit {
  constructor(private readonly db: StorageService) {}

  onModuleInit() {
    this.db.run(`CREATE TABLE IF NOT EXISTS user_assets (
      id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, kind TEXT NOT NULL, name TEXT NOT NULL,
      file_refs_json TEXT NOT NULL DEFAULT '[]', status TEXT NOT NULL DEFAULT 'pending_review',
      ai_label_json TEXT NOT NULL DEFAULT '{}', review_reason TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`);
    this.db.run(`CREATE TABLE IF NOT EXISTS asset_consents (
      id TEXT PRIMARY KEY, asset_id TEXT NOT NULL, owner_id TEXT NOT NULL,
      consent_type TEXT NOT NULL, text_version TEXT NOT NULL, text_hash TEXT NOT NULL,
      proof_ref TEXT NOT NULL DEFAULT '', ip TEXT NOT NULL DEFAULT '',
      user_agent TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL)`);
    this.db.run(`CREATE TABLE IF NOT EXISTS asset_reviews (
      id TEXT PRIMARY KEY, asset_id TEXT NOT NULL, actor TEXT NOT NULL,
      action TEXT NOT NULL, reason TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL)`);
    this.db.run(`CREATE TABLE IF NOT EXISTS asset_complaints (
      id TEXT PRIMARY KEY, asset_id TEXT NOT NULL, contact TEXT NOT NULL,
      reason TEXT NOT NULL, proof_ref TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'open', resolution TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`);
  }

  private view(row: any) {
    if (!row) return row;
    return {
      ...row,
      file_refs: safeJson(row.file_refs_json, []),
      ai_label: safeJson(row.ai_label_json, AI_LABEL),
      file_refs_json: undefined,
      ai_label_json: undefined,
    };
  }

  create(ownerId: string, body: any, meta: { ip?: string; userAgent?: string }) {
    const kind = String(body?.kind ?? '').trim();
    if (kind !== 'digital_human' && kind !== 'voice') {
      throw new BadRequestException('kind 必须是 digital_human 或 voice');
    }
    const name = String(body?.name ?? '').trim();
    if (!name) throw new BadRequestException('name 必填');
    const fileRefs = Array.isArray(body?.file_refs)
      ? body.file_refs.map((x: unknown) => String(x).trim()).filter(Boolean).slice(0, 20)
      : [];
    if (!fileRefs.length) throw new BadRequestException('file_refs 必填（上传文件引用）');
    const consent = body?.consent ?? {};
    if (consent.agreed !== true) {
      throw new BadRequestException(`必须勾选授权确认：${CONSENT_TEXT}`);
    }
    const consentType = String(consent.type ?? '').trim();
    if (consentType !== 'self' && consentType !== 'authorized') {
      throw new BadRequestException('consent.type 必须是 self（本人）或 authorized（已授权他人）');
    }
    const proofRef = String(consent.proof_ref ?? '').trim();
    if (consentType === 'authorized' && !proofRef) {
      throw new BadRequestException('他人授权必须提供授权证明文件引用 consent.proof_ref');
    }
    const id = uid('ua');
    const ts = now();
    this.db.tx(() => {
      this.db.run(
        `INSERT INTO user_assets (id,owner_id,kind,name,file_refs_json,status,ai_label_json,created_at,updated_at)
         VALUES (?,?,?,?,?,'pending_review',?,?,?)`,
        id, ownerId, kind, name, JSON.stringify(fileRefs), JSON.stringify(AI_LABEL), ts, ts,
      );
      this.db.run(
        `INSERT INTO asset_consents (id,asset_id,owner_id,consent_type,text_version,text_hash,proof_ref,ip,user_agent,created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?)`,
        uid('ac'), id, ownerId, consentType, CONSENT_TEXT_VERSION,
        createHash('sha256').update(CONSENT_TEXT).digest('hex'),
        proofRef, String(meta.ip ?? ''), String(meta.userAgent ?? '').slice(0, 300), ts,
      );
      this.db.run(
        'INSERT INTO asset_reviews (id,asset_id,actor,action,reason,created_at) VALUES (?,?,?,?,?,?)',
        uid('ar'), id, ownerId, 'submit', '上传提交，待人工审核', ts,
      );
    });
    return this.view(this.db.get('SELECT * FROM user_assets WHERE id=?', id));
  }

  listMine(ownerId: string) {
    return this.db.all(
      "SELECT * FROM user_assets WHERE owner_id=? AND status!='deleted' ORDER BY created_at DESC",
      ownerId,
    ).map((r: any) => this.view(r));
  }

  /** 生成前校验：仅本人 + 已通过审核可用；其余明确报错（防未审资产被成片链路引用） */
  assertUsable(ownerId: string, assetId: string) {
    const row: any = this.db.get('SELECT * FROM user_assets WHERE id=?', assetId);
    if (!row || row.status === 'deleted') throw new NotFoundException('用户资产不存在');
    if (row.owner_id !== ownerId) throw new ForbiddenException('用户资产仅本人可用');
    if (row.status !== 'approved') {
      throw new ForbiddenException(`用户资产未通过审核（status=${row.status}），不可用于生成`);
    }
    return this.view(row);
  }

  removeMine(ownerId: string, assetId: string) {
    const row: any = this.db.get('SELECT * FROM user_assets WHERE id=?', assetId);
    if (!row || row.status === 'deleted') throw new NotFoundException('用户资产不存在');
    if (row.owner_id !== ownerId) throw new ForbiddenException('只能删除自己的资产');
    const ts = now();
    this.db.tx(() => {
      this.db.run("UPDATE user_assets SET status='deleted', updated_at=? WHERE id=?", ts, assetId);
      this.db.run(
        'INSERT INTO asset_reviews (id,asset_id,actor,action,reason,created_at) VALUES (?,?,?,?,?,?)',
        uid('ar'), assetId, ownerId, 'delete', '用户主动删除，立即不可用', ts,
      );
    });
    return { ok: true, id: assetId, status: 'deleted' };
  }

  /** 权利人投诉：先行下架争议资产（disabled），再由管理员核实恢复或删除 */
  complain(assetId: string, body: any) {
    const contact = String(body?.contact ?? '').trim();
    const reason = String(body?.reason ?? '').trim();
    if (!contact || !reason) throw new BadRequestException('contact 与 reason 必填');
    const row: any = this.db.get('SELECT * FROM user_assets WHERE id=?', assetId);
    if (!row || row.status === 'deleted') throw new NotFoundException('用户资产不存在');
    const id = uid('cmp');
    const ts = now();
    this.db.tx(() => {
      this.db.run(
        `INSERT INTO asset_complaints (id,asset_id,contact,reason,proof_ref,status,created_at,updated_at)
         VALUES (?,?,?,?,?,'open',?,?)`,
        id, assetId, contact, reason, String(body?.proof_ref ?? '').trim(), ts, ts,
      );
      if (row.status === 'approved' || row.status === 'pending_review') {
        this.db.run(
          "UPDATE user_assets SET status='disabled', review_reason='投诉先行下架，待核实', updated_at=? WHERE id=?",
          ts, assetId,
        );
      }
      this.db.run(
        'INSERT INTO asset_reviews (id,asset_id,actor,action,reason,created_at) VALUES (?,?,?,?,?,?)',
        uid('ar'), assetId, 'complaint', 'takedown', `投诉 ${id} 先行下架`, ts,
      );
    });
    return { ok: true, complaint_id: id, asset_status: 'disabled', note: '已先行下架，核实后恢复或删除' };
  }

  /* ---------------- 后台审核队列 ---------------- */

  adminQueue(status = 'pending_review') {
    const rows = status
      ? this.db.all('SELECT * FROM user_assets WHERE status=? ORDER BY created_at ASC', status)
      : this.db.all("SELECT * FROM user_assets WHERE status!='deleted' ORDER BY created_at DESC");
    return rows.map((r: any) => ({
      ...this.view(r),
      consent: this.db.get(
        'SELECT consent_type,text_version,proof_ref,ip,created_at FROM asset_consents WHERE asset_id=? ORDER BY created_at DESC LIMIT 1',
        r.id,
      ) ?? null,
      open_complaints: Number(this.db.get(
        "SELECT COUNT(*) AS n FROM asset_complaints WHERE asset_id=? AND status='open'", r.id,
      )?.n ?? 0),
    }));
  }

  adminReview(adminId: string, assetId: string, body: any) {
    const decision = String(body?.decision ?? '').trim();
    if (!['approved', 'rejected', 'disabled'].includes(decision)) {
      throw new BadRequestException('decision 必须是 approved/rejected/disabled');
    }
    const reason = String(body?.reason ?? '').trim();
    if (decision !== 'approved' && !reason) {
      throw new BadRequestException('驳回/下架必须填写 reason');
    }
    const row: any = this.db.get('SELECT * FROM user_assets WHERE id=?', assetId);
    if (!row || row.status === 'deleted') throw new NotFoundException('用户资产不存在');
    const ts = now();
    this.db.tx(() => {
      this.db.run(
        'UPDATE user_assets SET status=?, review_reason=?, updated_at=? WHERE id=?',
        decision, reason, ts, assetId,
      );
      this.db.run(
        'INSERT INTO asset_reviews (id,asset_id,actor,action,reason,created_at) VALUES (?,?,?,?,?,?)',
        uid('ar'), assetId, `admin:${adminId}`, decision, reason, ts,
      );
      if (decision === 'approved') {
        this.db.run(
          "UPDATE asset_complaints SET status='resolved', resolution='核实后恢复', updated_at=? WHERE asset_id=? AND status='open'",
          ts, assetId,
        );
      }
    });
    return this.view(this.db.get('SELECT * FROM user_assets WHERE id=?', assetId));
  }

  adminComplaints(status = 'open') {
    return status
      ? this.db.all('SELECT * FROM asset_complaints WHERE status=? ORDER BY created_at ASC', status)
      : this.db.all('SELECT * FROM asset_complaints ORDER BY created_at DESC');
  }
}

function safeJson(raw: unknown, fallback: unknown) {
  try {
    const v = JSON.parse(String(raw ?? ''));
    return v ?? fallback;
  } catch {
    return fallback;
  }
}
