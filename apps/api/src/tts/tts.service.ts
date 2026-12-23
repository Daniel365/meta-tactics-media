import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, OnModuleInit, ServiceUnavailableException } from '@nestjs/common';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { StorageService } from '../storage/storage.service';
import { ContentRepository } from '../content/content.repository';
import {
  BUILTIN_VOICES,
  DEFAULT_VOICE_KEY,
  type TtsVoiceRow,
  type VoiceDefaultSource,
  type VoiceDefaultView,
} from './tts.entity';

const now = () => new Date().toISOString();
const uid = () => `v_${randomUUID().replace(/-/g, '')}`;

/**
 * 性别归一化：库里只存 ''（未标注）| 'male'（男声）| 'female'（女声），
 * 前端筛选（全部/男声/女声）按这三个值判定，未标注只在「全部」出现。
 * 容忍 f/m/女/男 等写法；其它值直接 400，避免脏数据让筛选悄悄漏音色。
 */
export function normalizeVoiceGender(raw: unknown): '' | 'male' | 'female' {
  const g = String(raw ?? '').trim().toLowerCase();
  if (!g || g === 'unknown' || g === '未标注') return '';
  if (g === 'female' || g === 'f' || g === '女' || g === '女声') return 'female';
  if (g === 'male' || g === 'm' || g === '男' || g === '男声') return 'male';
  throw new BadRequestException(`gender 不支持：${String(raw)}。可选：male（男声）/ female（女声）/ 空（未标注）`);
}

/** 存量行可能有历史写法：读改时归一，认不出按未标注，不阻断启停等无关更新 */
function normalizeVoiceGenderSafe(raw: unknown): '' | 'male' | 'female' {
  try {
    return normalizeVoiceGender(raw);
  } catch {
    return '';
  }
}

/**
 * 音色中心。
 *
 * 三个概念别混：
 * - **key**：传给 `say -v` 的完整音色名。带语言限定的必须写全（`Eddy (中文（中国大陆）)`），
 *   裸 `Eddy` 会落到 de_DE 合成出 0.016s 空音频——这是实测踩过的坑，不是理论风险。
 * - **默认音色**：解析链 工作台私有 → 全局 → DEFAULT_VOICE_KEY，存在 workspace_settings.tts_voice。
 * - **启用状态**：被停用的音色不能新建任务，但历史任务里的 key 仍然要能显示成 label。
 */
@Injectable()
export class TtsService implements OnModuleInit {
  private readonly logger = new Logger(TtsService.name);

  constructor(
    private readonly db: StorageService,
    private readonly content: ContentRepository,
  ) {}

  onModuleInit() {
    this.seedBuiltin();
  }

  /**
   * 内置音色入库（幂等）：INSERT OR IGNORE + UNIQUE(workspace_id, key) 天然去重。
   * 用户改过行（改 label / 停用）时 source 会变成 'manual'，重启不会把改动冲掉——
   * 因为 OR IGNORE 命中的是 key 唯一约束，根本不会去覆盖已有行。
   */
  private seedBuiltin() {
    let added = 0;
    for (let i = 0; i < BUILTIN_VOICES.length; i += 1) {
      const v = BUILTIN_VOICES[i];
      const res = this.db.run(
        `INSERT OR IGNORE INTO tts_voices
         (id,key,label,engine,locale,gender,description,enabled,sort_order,workspace_id,source,created_at,updated_at)
         VALUES (?,?,?,'say','zh_CN',?,?,1,?,'','builtin-seed',?,?)`,
        uid(),
        v.key,
        v.label,
        v.gender,
        v.description,
        i * 10,
        now(),
        now(),
      );
      if (res?.changes) added += 1;
    }
    if (added) this.logger.log(`seed: 内置音色入库 ${added} 个`);
  }

  private row(id: string): TtsVoiceRow {
    const row = this.db.get<TtsVoiceRow>('SELECT * FROM tts_voices WHERE id=?', id);
    if (!row) throw new NotFoundException(`音色不存在：${id}`);
    return row;
  }

  /** 全局 + 该工作台私有的音色，按 sort_order 排 */
  list(workspaceId = ''): TtsVoiceRow[] {
    return this.db.all<TtsVoiceRow>(
      `SELECT * FROM tts_voices WHERE workspace_id='' OR workspace_id=? ORDER BY sort_order, label`,
      workspaceId || '',
    );
  }

  /** 只看启用的（给成片页下拉用） */
  listEnabled(workspaceId = ''): TtsVoiceRow[] {
    return this.db.all<TtsVoiceRow>(
      `SELECT * FROM tts_voices WHERE enabled=1 AND (workspace_id='' OR workspace_id=?) ORDER BY sort_order, label`,
      workspaceId || '',
    );
  }

  /** 后台「音色中心」用：只列全局条目（workspace_id=''），含停用项 */
  listGlobal(): TtsVoiceRow[] {
    return this.db.all<TtsVoiceRow>(
      `SELECT * FROM tts_voices WHERE workspace_id='' ORDER BY sort_order, label`,
    );
  }

  /**
   * 音色试听：按条目 key 精确调用本机 say 合成固定样例，返回 wav。
   * 不做 Tingting/系统默认降级——试听听到别的音色比报错更误导；
   * key 在本机不存在或合成出空音频时明确抛错，由后台页面提示。
   */
  preview(id: string): { buffer: Buffer; key: string; label: string; text: string } {
    const row = this.row(id);
    const label = String(row.label || row.key).trim();
    const text = `你好，我是${label}。这是音色试听，欢迎使用元弈梦媒。`;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-preview-'));
    const aiff = path.join(dir, 'preview.aiff');
    const wav = path.join(dir, 'preview.wav');
    try {
      const say = spawnSync('say', ['-v', row.key, '-o', aiff, text], {
        encoding: 'utf8',
        timeout: 30_000,
        maxBuffer: 1024 * 1024,
      });
      if (say.status !== 0 || !fs.existsSync(aiff) || fs.statSync(aiff).size <= 800) {
        throw new ServiceUnavailableException(
          `音色「${label}」试听合成失败：本机 say 找不到或无法合成 key「${row.key}」，请核对音色名与 say -v 输出是否逐字符一致`,
        );
      }
      const convert = spawnSync('afconvert', ['-f', 'WAVE', '-d', 'LEI16@22050', '-c', '1', aiff, wav], {
        encoding: 'utf8',
        timeout: 30_000,
        maxBuffer: 1024 * 1024,
      });
      if (convert.status !== 0 || !fs.existsSync(wav) || fs.statSync(wav).size <= 1000) {
        throw new ServiceUnavailableException(`音色「${label}」试听音频转换失败，请稍后重试`);
      }
      return { buffer: fs.readFileSync(wav), key: row.key, label, text };
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  /** 条目归属工作台；不存在返回 null（控制器写保护判定用，全局条目返回 ''） */
  workspaceOf(id: string): string | null {
    const row = this.db.get<{ workspace_id: string }>(
      'SELECT workspace_id FROM tts_voices WHERE id=?',
      id,
    );
    return row ? String(row.workspace_id ?? '') : null;
  }

  /** 在给定作用域里按 key 找音色：先本工作台私有，再全局 */
  find(workspaceId: string, key: string): TtsVoiceRow | undefined {
    const k = String(key ?? '').trim();
    if (!k) return undefined;
    const own = workspaceId
      ? this.db.get<TtsVoiceRow>('SELECT * FROM tts_voices WHERE workspace_id=? AND key=?', workspaceId, k)
      : undefined;
    if (own) return own;
    return this.db.get<TtsVoiceRow>("SELECT * FROM tts_voices WHERE workspace_id='' AND key=?", k);
  }

  create(workspaceId: string, body: any): TtsVoiceRow {
    const key = String(body?.key ?? '').trim();
    if (!key) throw new BadRequestException('key 不能为空（填 say -v \'?\' 里的完整音色名）');
    const ws = String(body?.workspace_id ?? workspaceId ?? '').trim();
    if (this.find(ws, key)) throw new ConflictException(`音色 key 已存在：${key}`);
    const id = uid();
    this.db.run(
      `INSERT INTO tts_voices
       (id,key,label,engine,locale,gender,description,enabled,sort_order,workspace_id,source,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,'manual',?,?)`,
      id,
      key,
      String(body?.label ?? '').trim() || key,
      String(body?.engine ?? 'say').trim() || 'say',
      String(body?.locale ?? 'zh_CN').trim() || 'zh_CN',
      normalizeVoiceGender(body?.gender),
      String(body?.description ?? '').trim(),
      body?.enabled === false ? 0 : 1,
      Number(body?.sort_order ?? 100) || 100,
      ws,
      now(),
      now(),
    );
    return this.row(id);
  }

  update(id: string, body: any): TtsVoiceRow {
    const cur = this.row(id);
    const nextKey = body?.key !== undefined ? String(body.key).trim() : cur.key;
    if (!nextKey) throw new BadRequestException('key 不能为空');
    if (nextKey !== cur.key) {
      const dup = this.find(cur.workspace_id, nextKey);
      if (dup && dup.id !== id) throw new ConflictException(`音色 key 已存在：${nextKey}`);
      // 改 key 前确认没有历史任务还在用它，否则任务卡上的音色名就查不到了
      const used = this.usages(cur.key);
      if (used) {
        throw new ConflictException(`音色 ${cur.key} 已被 ${used} 个成片任务使用，不能改 key`);
      }
    }
    this.db.run(
      `UPDATE tts_voices SET key=?,label=?,engine=?,locale=?,gender=?,description=?,
       enabled=?,sort_order=?,updated_at=? WHERE id=?`,
      nextKey,
      body?.label !== undefined ? String(body.label).trim() || cur.label : cur.label,
      body?.engine !== undefined ? String(body.engine).trim() || 'say' : cur.engine,
      body?.locale !== undefined ? String(body.locale).trim() || 'zh_CN' : cur.locale,
      body?.gender !== undefined ? normalizeVoiceGender(body.gender) : normalizeVoiceGenderSafe(cur.gender),
      body?.description !== undefined ? String(body.description).trim() : cur.description,
      body?.enabled !== undefined ? (body.enabled ? 1 : 0) : cur.enabled,
      body?.sort_order !== undefined ? Number(body.sort_order) || 0 : cur.sort_order,
      now(),
      id,
    );
    return this.row(id);
  }

  remove(id: string) {
    const cur = this.row(id);
    const used = this.usages(cur.key);
    if (used) {
      throw new ConflictException(`音色 ${cur.key} 正在被 ${used} 个成片任务使用，不能删除（可改为停用）`);
    }
    this.db.run('DELETE FROM tts_voices WHERE id=?', id);
    return { deleted: cur.key };
  }

  /** 引用计数：多少历史成片任务用了这个 key（删/改 key 前要拦住） */
  usages(key: string): number {
    return this.content.countProductionBy('voice', String(key ?? ''));
  }

  /* ---------------------------- 默认音色解析 ---------------------------- */

  /** 工作台私有的默认音色（workspace_settings.tts_voice） */
  private workspaceDefault(workspaceId: string): string {
    if (!workspaceId) return '';
    try {
      const row = this.db.get<{ tts_voice?: string }>(
        'SELECT tts_voice FROM workspace_settings WHERE workspace_id=?',
        workspaceId,
      );
      return String(row?.tts_voice ?? '').trim();
    } catch {
      // 老库还没迁移出这列：当作没配，不阻断成片
      return '';
    }
  }

  /**
   * 解析链：工作台私有默认 → 全局默认 → DEFAULT_VOICE_KEY。
   *
   * 每一跳都要求音色**存在且启用**，否则跳过继续往下找。
   * 这样「配了个已删除的音色」不会把成片卡死在 say 失败上，而是静默回落到可用音色。
   */
  resolveDefault(workspaceId = ''): VoiceDefaultView {
    const wsKey = this.workspaceDefault(workspaceId);
    if (wsKey) {
      const hit = this.find(workspaceId, wsKey);
      if (hit && hit.enabled) {
        return { key: hit.key, label: hit.label, source: 'workspace' as VoiceDefaultSource };
      }
    }
    const globalRow = this.db.get<TtsVoiceRow>(
      "SELECT * FROM tts_voices WHERE workspace_id='' AND key=? AND enabled=1",
      DEFAULT_VOICE_KEY,
    );
    if (globalRow) {
      return { key: globalRow.key, label: globalRow.label, source: 'global' as VoiceDefaultSource };
    }
    // 连种子都被删光/停用了：仍然返回硬兜底 key，让 say 那边自己再降级一次
    return { key: DEFAULT_VOICE_KEY, label: DEFAULT_VOICE_KEY, source: 'builtin' as VoiceDefaultSource };
  }

  /** 只取 key，给生产链/提示词用 */
  defaultKey(workspaceId = ''): string {
    return this.resolveDefault(workspaceId).key;
  }

  /** 取默认音色的 label（拼提示词文案用，避免把 'Eddy (中文（中国大陆）)' 这种 key 塞进中文句子） */
  defaultLabel(workspaceId = ''): string {
    return this.resolveDefault(workspaceId).label;
  }

  /** 设置默认音色；key 传空 = 清除该工作台私有默认（回到全局） */
  setDefault(workspaceId: string, key: string): VoiceDefaultView {
    const k = String(key ?? '').trim();
    if (!workspaceId) throw new BadRequestException('workspace_id 不能为空');
    if (k) this.assertEnabled(workspaceId, k);
    // workspace_settings 行可能还不存在：先补一行再更新，避免 ALTER 出来的列写不进去
    const exists = this.db.get<{ workspace_id: string }>(
      'SELECT workspace_id FROM workspace_settings WHERE workspace_id=?',
      workspaceId,
    );
    if (exists) {
      this.db.run(
        'UPDATE workspace_settings SET tts_voice=?, updated_at=? WHERE workspace_id=?',
        k,
        now(),
        workspaceId,
      );
    } else {
      this.db.run(
        'INSERT INTO workspace_settings (workspace_id, tts_voice, updated_at) VALUES (?,?,?)',
        workspaceId,
        k,
        now(),
      );
    }
    return this.resolveDefault(workspaceId);
  }

  /**
   * 校验音色存在且启用，供生产链落库前调用。
   * 报错风格对齐 production.service 的 ratio/resolution 校验：`xxx 不支持：a。可选：b / c`。
   */
  assertEnabled(workspaceId: string, key: string): TtsVoiceRow {
    const k = String(key ?? '').trim();
    const hit = this.find(workspaceId, k);
    if (!hit) {
      const available = this.listEnabled(workspaceId).map((v) => v.key);
      throw new BadRequestException(
        `voice 不支持：${k}。可选：${available.join(' / ') || DEFAULT_VOICE_KEY}`,
      );
    }
    if (!hit.enabled) {
      const available = this.listEnabled(workspaceId).map((v) => v.key);
      throw new BadRequestException(
        `voice 已停用：${k}。可选：${available.join(' / ') || DEFAULT_VOICE_KEY}`,
      );
    }
    return hit;
  }
}
