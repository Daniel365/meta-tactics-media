import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Response } from 'express';
import { StorageService } from '../storage/storage.service';
import { ContentRepository } from '../content/content.repository';
import { TtsService } from '../tts/tts.service';
import { DriverRegistry } from './drivers/registry.service';
import {
  AVATAR_DRIVERS,
  AVATAR_IMAGE_MAX_BYTES,
  AVATAR_IMAGE_MIMES,
  type AvatarDefaultView,
  type DigitalHumanRow,
} from './digital-human.entity';

const uid = () => `dh_${randomUUID().replace(/-/g, '')}`;
const now = () => new Date().toISOString();

/**
 * 数字人档案。
 *
 * 与音色中心同构的四条规则，别破例：
 * 1. 全局（workspace_id=''）+ 工作台私有，列表 = 全局 ∪ 当前台；
 * 2. 默认形象解析链：工作台默认 → 全局默认 → 无；
 * 3. 被成片任务引用时不能删（只允许停用）；
 * 4. 出片前校验 enabled + consent + driver 可用，三关全过才允许落库。
 *
 * 授权（consent）是硬门槛而不是提示：research 文档 §7 明确「形象授权必须在产品层
 * 就做成显式授权确认，别等出事再补」，所以这里在接口层就 400，不靠前端自觉。
 */
@Injectable()
export class DigitalHumanService {
  private readonly logger = new Logger(DigitalHumanService.name);
  private readonly dir: string;

  constructor(
    private readonly db: StorageService,
    private readonly content: ContentRepository,
    private readonly tts: TtsService,
    private readonly drivers: DriverRegistry,
  ) {
    // 与 resources / production 同一套 data 根目录约定
    const base = process.env.DATABASE_PATH
      ? path.dirname(path.resolve(process.env.DATABASE_PATH))
      : path.resolve(__dirname, '../../data');
    this.dir = path.join(base, 'digital-human');
    fs.mkdirSync(this.dir, { recursive: true });
  }

  /* ------------------------------ 磁盘 ------------------------------ */

  /** 某工作台的形象图目录；全局形象（workspace_id=''）落 _global */
  private imageDir(workspaceId: string) {
    const sub = String(workspaceId ?? '').trim() || '_global';
    const d = path.join(this.dir, sub.replace(/[^A-Za-z0-9_-]/g, ''));
    fs.mkdirSync(d, { recursive: true });
    return d;
  }

  /** 形象图绝对路径；image_name 为空（还没传图）返回 ''。平台行带 image_path 时优先用它。 */
  imagePath(row: Pick<DigitalHumanRow, 'workspace_id' | 'image_name'> & { image_path?: string }): string {
    if (row.image_path) return row.image_path;
    const name = String(row.image_name ?? '').trim();
    if (!name) return '';
    return path.join(this.imageDir(row.workspace_id), path.basename(name));
  }

  /**
   * 平台数字人形象图：运营维护图（data/digital-human/_platform/<external_id>.*）优先，
   * 其次随包内置图（apps/api/assets/digital-human/<external_id>.png）。
   * 有图 + 本地驱动可用 = 真能出片（形象合成），这是 status=available 的依据，
   * 不是把维护中的条目改个名字假装可用。
   */
  platformImagePath(externalId: string): string {
    const safe = String(externalId ?? '').trim().replace(/[^A-Za-z0-9_-]/g, '');
    if (!safe) return '';
    const dirs = [
      path.join(this.dir, '_platform'),
      path.resolve(__dirname, '../../assets/digital-human'),
    ];
    for (const dir of dirs) {
      for (const ext of ['.jpg', '.jpeg', '.png', '.webp']) {
        const p = path.join(dir, safe + ext);
        if (fs.existsSync(p)) return p;
      }
    }
    return '';
  }

  /** 平台行（gateway_assets 同步缓存）按 external_id 查；id 可带 gateway: 前缀 */
  private platformRow(idOrExternal: string): any | null {
    const ext = String(idOrExternal ?? '').trim().replace(/^gateway:/, '');
    if (!ext) return null;
    try {
      return this.db.get<any>(
        "SELECT * FROM gateway_assets WHERE kind='digital_human' AND external_id=?", ext,
      ) ?? null;
    } catch {
      return null;
    }
  }

  /**
   * 平台数字人出片解析：本地形象合成链路（形象图 + TTS + 字幕 + 呼吸缩放/近似张嘴）。
   * 网关缓存 status 可能是旧种子的 maintenance（同步默认手动、未必已刷新），
   * 只要形象图在、本地驱动可用就真能出片，按可用处理；offline/stale 是运营下架，硬拦。
   * 返回 row 形状与我的数字人一致，成片侧不用分支。
   */
  resolvePlatform(idOrExternal: string) {
    const row = this.platformRow(idOrExternal);
    if (!row) return null;
    const status = String(row.status || 'maintenance');
    const image = this.platformImagePath(row.external_id);
    const driver = this.drivers.available('local');
    const renderable = !!image && driver.ok && status !== 'offline' && status !== 'stale';
    return { row, status, image, driver, renderable };
  }

  /* ------------------------------ 读 ------------------------------ */

  private row(id: string): DigitalHumanRow {
    const row = this.db.get<DigitalHumanRow>('SELECT * FROM digital_humans WHERE id=?', id);
    if (!row) throw new NotFoundException(`数字人不存在：${id}`);
    return row;
  }

  /** 全局 + 该工作台私有，按 sort_order、创建时间排 */
  list(workspaceId = ''): DigitalHumanRow[] {
    return this.db.all<DigitalHumanRow>(
      `SELECT * FROM digital_humans WHERE workspace_id='' OR workspace_id=? ORDER BY sort_order, created_at`,
      workspaceId || '',
    );
  }

  /** 只看启用的（给成片页下拉用） */
  listEnabled(workspaceId = ''): DigitalHumanRow[] {
    return this.db.all<DigitalHumanRow>(
      `SELECT * FROM digital_humans WHERE enabled=1 AND (workspace_id='' OR workspace_id=?) ORDER BY sort_order, created_at`,
      workspaceId || '',
    );
  }

  /**
   * 平台数字人：网关供给，读 gateway_assets 同步缓存（kind=digital_human）。
   * maintenance 也要列出并明示状态，不能过滤掉——否则用户以为没对接。
   * 只排除 stale（网关目录已消失）。
   */
  platformList() {
    const rows = this.db.all<any>(
      `SELECT external_id, name, provider, capabilities_json, status, basic, preview_url, meta_json, synced_at
       FROM gateway_assets
       WHERE kind='digital_human' AND status<>'stale'
       ORDER BY basic DESC, name`,
    );
    const parse = (s: any) => { try { return JSON.parse(s || '{}'); } catch { return {}; } };
    const localDriver = this.drivers.available('local');
    return rows.map((r) => {
      const caps = parse(r.capabilities_json);
      const meta = parse(r.meta_json);
      const rawStatus = String(r.status || 'maintenance');
      // 可用性以真实可出片为准：有形象图 + 本地形象合成驱动可用即可选（见 resolvePlatform）。
      // 网关缓存的 maintenance 多是旧种子/未同步，不再据此把能出片的条目锁死；
      // offline/stale（运营下架）仍然不可用并明示。
      const image = this.platformImagePath(r.external_id);
      const renderable = !!image && localDriver.ok && rawStatus !== 'offline' && rawStatus !== 'stale';
      const available = renderable || rawStatus === 'available' || rawStatus === 'active';
      return {
        id: `gateway:${r.external_id}`,
        external_id: r.external_id,
        name: r.name,
        provider: r.provider || '',
        source: 'gateway',
        status: available ? 'available' : rawStatus,
        available,
        basic: r.basic === 1 || r.basic === true,
        preview_url: r.preview_url || caps.preview_url || meta.preview_url || '',
        image_url: image ? `/digital-humans/platform/${r.external_id}/image` : '',
        driver: 'local',
        driver_available: localDriver.ok,
        driver_reason: localDriver.ok ? '' : (localDriver.reason ?? ''),
        gender: caps.gender || meta.gender || '',
        description: caps.style || caps.description || meta.style || meta.description || '',
        ratios: caps.ratios || meta.ratios || [],
        drive_mode: renderable ? 'local_composite' : (caps.drive_mode || meta.drive_mode || ''),
        note: renderable
          ? '本地形象合成出片（形象图 + 配音 + 字幕 + 轻动效），非真口型驱动'
          : !image
            ? '平台形象图尚未配置，维护中，暂不可出片'
            : !localDriver.ok
              ? `本地驱动不可用：${localDriver.reason ?? '未知原因'}`
              : (caps.note || meta.note || '维护中，暂不可出片'),
        synced_at: r.synced_at || '',
      };
    });
  }

  /** 在给定作用域里按 id 找：先本工作台私有，再全局 */
  find(workspaceId: string, id: string): DigitalHumanRow | undefined {
    const k = String(id ?? '').trim();
    if (!k) return undefined;
    const own = workspaceId
      ? this.db.get<DigitalHumanRow>('SELECT * FROM digital_humans WHERE workspace_id=? AND id=?', workspaceId, k)
      : undefined;
    if (own) return own;
    return this.db.get<DigitalHumanRow>("SELECT * FROM digital_humans WHERE workspace_id='' AND id=?", k);
  }

  /** 序列化：把 0/1 转成 boolean，补上 image_url 和驱动可用性，前端不用再拼 */
  serialize(r: DigitalHumanRow) {
    const avail = this.drivers.available(r.driver);
    return {
      id: r.id,
      workspace_id: r.workspace_id,
      name: r.name,
      gender: r.gender,
      description: r.description,
      image_name: r.image_name || undefined,
      image_url: r.image_name ? `/digital-humans/${r.id}/image` : undefined,
      image_w: Number(r.image_w || 0),
      image_h: Number(r.image_h || 0),
      voice_key: r.voice_key || '',
      driver: r.driver,
      driver_available: avail.ok,
      driver_reason: avail.ok ? '' : (avail.reason ?? ''),
      consent: r.consent ? true : false,
      consent_note: r.consent_note || '',
      consent_at: r.consent_at || '',
      enabled: r.enabled ? true : false,
      is_default: r.is_default ? true : false,
      sort_order: Number(r.sort_order || 0),
      source: r.source,
      created_at: r.created_at,
      updated_at: r.updated_at,
    };
  }

  /* ------------------------------ 写 ------------------------------ */

  /**
   * 图片落盘：base64 data URL 或裸 base64 都接受。
   * 宽高由前端量好带上来（浏览器侧 Image 解码最便宜），后端只校验字节数与 mime。
   */
  private saveImage(workspaceId: string, id: string, imageBase64: string, w: number, h: number): string {
    const raw = String(imageBase64 ?? '').trim();
    if (!raw) throw new BadRequestException('形象图不能为空');
    const m = /^data:([^;]+);base64,(.*)$/s.exec(raw);
    const mime = m ? m[1].toLowerCase() : 'image/png';
    const b64 = m ? m[2] : raw;
    if (!AVATAR_IMAGE_MIMES.includes(mime)) {
      throw new BadRequestException(`形象图格式不支持：${mime}。可选：${AVATAR_IMAGE_MIMES.join(' / ')}`);
    }
    let buf: Buffer;
    try {
      buf = Buffer.from(b64, 'base64');
    } catch {
      throw new BadRequestException('形象图 base64 解码失败');
    }
    if (!buf.length) throw new BadRequestException('形象图解出来是空文件');
    if (buf.length > AVATAR_IMAGE_MAX_BYTES) {
      throw new BadRequestException(
        `形象图超过 ${(AVATAR_IMAGE_MAX_BYTES / 1024 / 1024).toFixed(0)}MB 上限（当前 ${(buf.length / 1024 / 1024).toFixed(1)}MB）`,
      );
    }
    const ext = mime === 'image/jpeg' ? '.jpg' : mime === 'image/webp' ? '.webp' : '.png';
    const name = `${id}${ext}`;
    fs.writeFileSync(path.join(this.imageDir(workspaceId), name), buf);
    return name;
  }

  private removeImage(workspaceId: string, imageName: string) {
    const name = String(imageName ?? '').trim();
    if (!name) return;
    try {
      const p = path.join(this.imageDir(workspaceId), path.basename(name));
      if (fs.existsSync(p)) fs.unlinkSync(p);
    } catch (e) {
      this.logger.warn(`删除形象图失败: ${(e as Error).message}`);
    }
  }

  /** 条目归属：'' = 全局（平台）条目，null = 不存在。供控制器做全局写保护。 */
  workspaceOf(id: string): string | null {
    const row = this.db.get<{ workspace_id: string }>(
      'SELECT workspace_id FROM digital_humans WHERE id=?', id,
    );
    return row ? String(row.workspace_id ?? '') : null;
  }

  create(workspaceId: string, body: any) {
    const name = String(body?.name ?? '').trim();
    if (!name) throw new BadRequestException('名字不能为空');
    const ws = String(body?.workspace_id ?? workspaceId ?? '').trim();
    const dup = this.db.get<DigitalHumanRow>(
      'SELECT * FROM digital_humans WHERE workspace_id=? AND name=?', ws, name,
    );
    if (dup) throw new ConflictException(`数字人名字已存在：${name}`);

    const driver = String(body?.driver ?? 'local').trim() || 'local';
    if (!(AVATAR_DRIVERS as readonly string[]).includes(driver)) {
      throw new BadRequestException(`driver 不支持：${driver}。可选：${AVATAR_DRIVERS.join(' / ')}`);
    }
    // 绑定音色（可空）：传了就必须存在且启用，否则等到出片才发现，用户白等一轮
    const voiceKey = String(body?.voice_key ?? '').trim();
    if (voiceKey) this.tts.assertEnabled(ws, voiceKey);

    const id = uid();
    const imageName = this.saveImage(ws, id, body?.image_base64, Number(body?.image_w), Number(body?.image_h));
    const consent = body?.consent === true || body?.consent === 1 ? 1 : 0;
    this.db.run(
      `INSERT INTO digital_humans
       (id,workspace_id,name,gender,description,image_name,image_w,image_h,voice_key,driver,
        consent,consent_note,consent_at,enabled,is_default,sort_order,source,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      id, ws, name,
      String(body?.gender ?? '').trim(),
      String(body?.description ?? '').trim(),
      imageName,
      Number(body?.image_w) || 0,
      Number(body?.image_h) || 0,
      voiceKey, driver,
      consent,
      String(body?.consent_note ?? '').trim(),
      consent ? now() : '',
      body?.enabled === false ? 0 : 1,
      0,
      Number(body?.sort_order ?? 100) || 100,
      'manual',
      now(), now(),
    );
    return this.serialize(this.row(id));
  }

  update(id: string, body: any) {
    const cur = this.row(id);
    const nextName = body?.name !== undefined ? String(body.name).trim() : cur.name;
    if (!nextName) throw new BadRequestException('名字不能为空');
    if (nextName !== cur.name) {
      const dup = this.db.get<DigitalHumanRow>(
        'SELECT * FROM digital_humans WHERE workspace_id=? AND name=? AND id<>?',
        cur.workspace_id, nextName, id,
      );
      if (dup) throw new ConflictException(`数字人名字已存在：${nextName}`);
    }
    const nextDriver = body?.driver !== undefined ? String(body.driver).trim() || 'local' : cur.driver;
    if (!(AVATAR_DRIVERS as readonly string[]).includes(nextDriver)) {
      throw new BadRequestException(`driver 不支持：${nextDriver}。可选：${AVATAR_DRIVERS.join(' / ')}`);
    }
    const nextVoice = body?.voice_key !== undefined ? String(body.voice_key).trim() : cur.voice_key;
    if (nextVoice) this.tts.assertEnabled(cur.workspace_id, nextVoice);

    // 换图：先落新图再删旧图，避免中途失败留下「记录指向不存在的文件」
    let imageName = cur.image_name;
    const incoming = String(body?.image_base64 ?? '').trim();
    if (incoming) {
      const old = cur.image_name;
      imageName = this.saveImage(cur.workspace_id, id, incoming, Number(body?.image_w), Number(body?.image_h));
      if (old && old !== imageName) this.removeImage(cur.workspace_id, old);
    }

    // 授权时间：从 0 → 1 才记录（重复保存不刷新时间，保留第一次确认的那一刻）
    const nextConsent = body?.consent !== undefined ? (body.consent ? 1 : 0) : cur.consent;
    const consentAt = nextConsent && !cur.consent ? now() : (nextConsent ? cur.consent_at : '');

    this.db.run(
      `UPDATE digital_humans SET name=?,gender=?,description=?,image_name=?,image_w=?,image_h=?,
       voice_key=?,driver=?,consent=?,consent_note=?,consent_at=?,enabled=?,sort_order=?,updated_at=?
       WHERE id=?`,
      nextName,
      body?.gender !== undefined ? String(body.gender).trim() : cur.gender,
      body?.description !== undefined ? String(body.description).trim() : cur.description,
      imageName,
      body?.image_w !== undefined ? Number(body.image_w) || 0 : cur.image_w,
      body?.image_h !== undefined ? Number(body.image_h) || 0 : cur.image_h,
      nextVoice, nextDriver,
      nextConsent,
      body?.consent_note !== undefined ? String(body.consent_note).trim() : cur.consent_note,
      consentAt,
      body?.enabled !== undefined ? (body.enabled ? 1 : 0) : cur.enabled,
      body?.sort_order !== undefined ? Number(body.sort_order) || 0 : cur.sort_order,
      now(), id,
    );
    return this.serialize(this.row(id));
  }

  remove(id: string) {
    const cur = this.row(id);
    const used = this.usages(cur.id);
    if (used) {
      throw new ConflictException(`数字人 ${cur.name} 正在被 ${used} 个成片任务使用，不能删除（可改为停用）`);
    }
    this.db.run('DELETE FROM digital_humans WHERE id=?', id);
    // 清默认标记，避免工作台默认指向一条已经不存在的记录
    try {
      this.db.run('UPDATE workspace_settings SET digital_human=? WHERE digital_human=?', '', id);
    } catch { /* 老库还没这列 */ }
    this.removeImage(cur.workspace_id, cur.image_name);
    return { deleted: cur.name };
  }

  /** 引用计数：多少成片任务用了这个形象（删前要拦） */
  usages(id: string): number {
    return this.content.countProductionBy('avatar_id', String(id ?? ''));
  }

  /* ---------------------------- 默认形象 ---------------------------- */

  /** 工作台私有的默认形象（workspace_settings.digital_human） */
  private workspaceDefault(workspaceId: string): string {
    if (!workspaceId) return '';
    try {
      const row = this.db.get<{ digital_human?: string }>(
        'SELECT digital_human FROM workspace_settings WHERE workspace_id=?',
        workspaceId,
      );
      return String(row?.digital_human ?? '').trim();
    } catch {
      return '';
    }
  }

  /**
   * 解析链：工作台默认 → 全局默认（is_default=1 的全局行）→ 无。
   * 每一跳都要求形象**存在且启用**，否则继续往下找——和音色同一条理由：
   * 配了个已删除的形象不应该把成片卡死，而是静默回落。
   */
  resolveDefault(workspaceId = ''): AvatarDefaultView {
    const wsId = this.workspaceDefault(workspaceId);
    if (wsId) {
      const hit = this.find(workspaceId, wsId);
      if (hit && hit.enabled) {
        return { id: hit.id, name: hit.name, source: 'workspace' };
      }
    }
    const globalRow = this.db.get<DigitalHumanRow>(
      "SELECT * FROM digital_humans WHERE workspace_id='' AND is_default=1 AND enabled=1 ORDER BY sort_order LIMIT 1",
    );
    if (globalRow) {
      return { id: globalRow.id, name: globalRow.name, source: 'global' };
    }
    return { id: '', name: '', source: 'none' };
  }

  /** 设工作台默认形象；id 传空 = 清除（回到全局默认 / 无） */
  setDefault(workspaceId: string, id: string) {
    if (!workspaceId) throw new BadRequestException('workspace_id 不能为空');
    const k = String(id ?? '').trim();
    if (k) {
      const hit = this.find(workspaceId, k);
      if (!hit) {
        const available = this.listEnabled(workspaceId).map((v) => v.id);
        throw new BadRequestException(`数字人不存在：${k}。可选：${available.join(' / ') || '（暂无）'}`);
      }
      if (!hit.enabled) throw new BadRequestException(`数字人已停用：${hit.name}`);
    }
    const exists = this.db.get<{ workspace_id: string }>(
      'SELECT workspace_id FROM workspace_settings WHERE workspace_id=?', workspaceId,
    );
    if (exists) {
      this.db.run('UPDATE workspace_settings SET digital_human=?, updated_at=? WHERE workspace_id=?', k, now(), workspaceId);
    } else {
      this.db.run('INSERT INTO workspace_settings (workspace_id, digital_human, updated_at) VALUES (?,?,?)', workspaceId, k, now());
    }
    return this.resolveDefault(workspaceId);
  }

  /* ---------------------------- 出片前校验 ---------------------------- */

  /**
   * 成片落库前调用。三关：存在 / 启用 / 已授权，外加驱动可用性。
   * 报错风格对齐 tts.assertEnabled：`xxx 不支持：a。可选：b / c`。
   */
  assertUsable(
    workspaceId: string,
    id: string,
  ): DigitalHumanRow & { external_id?: string; image_path?: string } {
    const k = String(id ?? '').trim();
    // 平台数字人（gateway:<external_id>，或裸 external_id）：走本地形象合成链路。
    // 维护中拦截文案必须准确：下架/无图/驱动不可用分别说明，不笼统报「维护中」。
    const platform = k.startsWith('gateway:') || !this.find(workspaceId, k)
      ? this.resolvePlatform(k)
      : null;
    if (platform) {
      const { row, status, image, driver, renderable } = platform;
      if (status === 'stale' || status === 'offline') {
        throw new BadRequestException(`平台数字人「${row.name}」已下架/维护中，请换一个数字人。`);
      }
      if (!image) {
        throw new BadRequestException(`平台数字人「${row.name}」的形象图尚未配置，维护中，暂不可出片，请换一个数字人。`);
      }
      if (!driver.ok) {
        throw new BadRequestException(`平台数字人「${row.name}」的本地驱动不可用：${driver.reason ?? '未知原因'}`);
      }
      if (!renderable) {
        throw new BadRequestException(`平台数字人「${row.name}」维护中，暂不可出片，请换一个数字人。`);
      }
      const ts = now();
      return {
        id: `gateway:${row.external_id}`,
        external_id: row.external_id,
        workspace_id: '',
        name: row.name,
        gender: '', description: '',
        image_name: path.basename(image), image_path: image,
        image_w: 0, image_h: 0,
        voice_key: '', driver: 'local',
        consent: 1, consent_note: '平台内置形象', consent_at: ts,
        enabled: 1, is_default: 0, sort_order: 0,
        source: 'gateway', created_at: ts, updated_at: ts,
      };
    }
    const hit = this.find(workspaceId, k);
    if (!hit) {
      const available = this.listEnabled(workspaceId).map((v) => v.id);
      throw new BadRequestException(
        `avatar_id 不支持：${k}。可选：${available.join(' / ') || '（暂无，请先在资源 › 数字人 新建）'}`,
      );
    }
    if (!hit.enabled) {
      throw new BadRequestException(`数字人已停用：${hit.name}（在资源 › 数字人 里启用后再用）`);
    }
    if (!hit.consent) {
      throw new BadRequestException(
        `数字人 ${hit.name} 未完成形象授权确认，不能出片。请在资源 › 数字人 里勾选授权并保存。`,
      );
    }
    const avail = this.drivers.available(hit.driver);
    if (!avail.ok) {
      throw new BadRequestException(
        `数字人 ${hit.name} 的驱动不可用（${hit.driver}）：${avail.reason ?? '未知原因'}`,
      );
    }
    if (!this.imagePath(hit) || !fs.existsSync(this.imagePath(hit))) {
      throw new BadRequestException(`数字人 ${hit.name} 的形象图丢失，请重新上传后再出片`);
    }
    return hit;
  }

  /** 平台数字人形象图（运营维护图优先，其次随包内置图） */
  servePlatformImage(externalId: string, res: Response) {
    const file = this.platformImagePath(externalId);
    if (!file || !fs.existsSync(file)) throw new NotFoundException('平台数字人形象图不存在');
    const ext = path.extname(file).toLowerCase();
    res.setHeader('content-type', ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : ext === '.webp' ? 'image/webp' : 'image/png');
    res.setHeader('cache-control', 'private, max-age=300');
    res.setHeader('content-length', String(fs.statSync(file).size));
    fs.createReadStream(file).pipe(res);
  }

  /** 流式返回形象图（前端列表缩略图 + 驱动读取都用它） */
  serveImage(id: string, res: Response) {
    const row = this.row(id);
    const file = this.imagePath(row);
    if (!file || !fs.existsSync(file)) throw new NotFoundException('形象图不存在');
    const ext = path.extname(file).toLowerCase();
    res.setHeader('content-type', ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : ext === '.webp' ? 'image/webp' : 'image/png');
    res.setHeader('cache-control', 'private, max-age=60');
    res.setHeader('content-length', String(fs.statSync(file).size));
    fs.createReadStream(file).pipe(res);
  }

  /** 驱动清单（含实时可用性），给前端下拉置灰用 */
  driverList() {
    return this.drivers.describe();
  }
}
