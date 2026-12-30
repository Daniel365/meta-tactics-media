import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { StorageService } from '../storage/storage.service';
import { BillingService } from '../billing/billing.service';
import { JobsService } from '../tasks/jobs.service';
import { SourcesService } from '../sources/sources.service';
import { quote } from '../common/pricing';
import { transcribePython } from '../common/python-runtime';
import { platformLabel, platformsFor } from '../common/catalog/catalog';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const uid = () => randomUUID().replace(/-/g, '');
const now = () => new Date().toISOString();

/**
 * 上传上限（PRD §3.4）。
 * 160MB 是「音视频」这条通道的硬上限：再大就必须走分片，而 faster-whisper 单文件
 * 转写本来也吃不下更长的素材；「超限不会截断冒充全文」是参照站的明确承诺，
 * 所以这里超限一律 400 打回，不静默砍时长。
 */
const MEDIA_MAX_BYTES = 160 * 1024 * 1024;
const FILE_MAX_BYTES = 2 * 1024 * 1024;
const TEXT_MAX_CHARS = 20000;
/** 转写超过这个时长就判失败（PRD §3.4「30 分钟未完成」） */
const MEDIA_JOB_TIMEOUT_MS = 30 * 60_000;

const AUDIO_EXT = new Set(['mp3', 'm4a', 'wav', 'ogg', 'aac', 'flac', 'opus']);
const MEDIA_EXT = new Set(['mp4', 'mov', 'm4v', 'mkv', 'webm', 'avi', 'flv', 'mp3', 'm4a', 'wav', 'ogg', 'aac', 'flac', 'opus']);
const FILE_EXT = new Set(['txt', 'md', 'markdown', 'text']);

/**
 * 导入素材的四个入口共用一张记录表（PRD §3.6）。
 *
 * 为什么单独建表而不是复用 sources：记录要能表达「还没入库」的中间态
 * （pending / running / failed），而 sources 行一旦写入就是一条真实素材。
 * 记录是「这次导入发生了什么」的账，sources 是「现在素材库里有什么」的账，
 * 两笔账分开记，失败/重试才不会在素材库里留下垃圾行。
 */
export type IntakeKind = 'url' | 'text' | 'file' | 'media';
export type IntakeStatus = 'pending' | 'running' | 'success' | 'partial' | 'failed';

/** 前端「提取记录」行需要的形状；列表和详情用同一份，避免两处字段漂移 */
interface IntakeRow {
  id: string;
  workspace_id: string;
  kind: IntakeKind;
  source_id: string | null;
  platform: string | null;
  title: string | null;
  origin_url: string | null;
  status: IntakeStatus;
  chars: number;
  job_id: string | null;
  error: string | null;
  engine: string | null;
  partial: number;
  created_at: string;
  updated_at: string;
}

@Injectable()
export class IntakeService {
  private readonly logger = new Logger(IntakeService.name);
  private readonly transcribeScript = path.resolve(__dirname, '../../scripts/transcribe.py');
  private readonly uploadDir = path.resolve(__dirname, '../../data/intake-uploads');

  constructor(
    private readonly db: StorageService,
    private readonly billing: BillingService,
    private readonly jobs: JobsService,
    /* 链接这条路完全复用已有的采集/解析能力，这里不重写第二套 */
    private readonly sources: SourcesService,
  ) {}

  /* ------------------------------------------------------------------ 记录读写 */

  private record(workspaceId: string, rid: string): IntakeRow {
    const row = this.db.get(
      'SELECT * FROM intake_records WHERE id=? AND workspace_id=?',
      rid,
      workspaceId,
    ) as IntakeRow | undefined;
    if (!row) throw new NotFoundException('提取记录不存在');
    return row;
  }

  private createRecord(patch: Partial<IntakeRow> & { workspace_id: string; kind: IntakeKind }) {
    const id = uid();
    const ts = now();
    this.db.run(
      `INSERT INTO intake_records
        (id,workspace_id,kind,source_id,platform,title,origin_url,status,chars,job_id,error,engine,partial,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      id,
      patch.workspace_id,
      patch.kind,
      patch.source_id ?? null,
      patch.platform ?? null,
      patch.title ?? null,
      patch.origin_url ?? null,
      patch.status ?? 'pending',
      0,
      patch.job_id ?? null,
      null,
      patch.engine ?? null,
      patch.partial ?? 0,
      ts,
      ts,
    );
    return id;
  }

  private updateRecord(rid: string, patch: Partial<IntakeRow>) {
    const cols: string[] = [];
    const vals: any[] = [];
    for (const [k, v] of Object.entries(patch)) {
      if (k === 'id' || k === 'created_at') continue;
      cols.push(`${k}=?`);
      vals.push(v ?? null);
    }
    cols.push('updated_at=?');
    vals.push(now());
    vals.push(rid);
    this.db.run(`UPDATE intake_records SET ${cols.join(',')} WHERE id=?`, ...vals);
  }

  /* ------------------------------------------------------------------ 列表 / 详情 */

  /**
   * 提取记录列表。
   * cursor 分页而不是 offset：记录是按 created_at 倒序的流水，翻页期间还会不断新增，
   * offset 会让「第 2 页」和第 1 页之间漏行/重行。cursor 就是上一页最后一条的 created_at。
   */
  list(
    workspaceId: string,
    q: { kind?: string; status?: string; q?: string; limit?: string | number; cursor?: string } = {},
  ) {
    const limit = Math.min(Math.max(Number(q.limit) || 20, 1), 100);
    const where: string[] = ['workspace_id=?'];
    const params: any[] = [workspaceId];

    if (q.kind && q.kind !== 'all') {
      where.push('kind=?');
      params.push(q.kind);
    }
    if (q.status && q.status !== 'all') {
      where.push('status=?');
      params.push(q.status);
    }
    if (q.q && String(q.q).trim()) {
      const k = `%${String(q.q).trim()}%`;
      where.push('(title LIKE ? OR origin_url LIKE ?)');
      params.push(k, k);
    }
    if (q.cursor) {
      // created_at 是 ISO 字符串，字典序即时间序，可以直接比较
      where.push('created_at < ?');
      params.push(String(q.cursor));
    }

    // 多取一条用来判断「还有没有下一页」，不额外发一次 count 查询
    const rows = this.db.all(
      `SELECT * FROM intake_records WHERE ${where.join(' AND ')} ORDER BY created_at DESC LIMIT ?`,
      ...params,
      limit + 1,
    ) as IntakeRow[];
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    return {
      items: page.map((r) => this.decorate(r)),
      next_cursor: hasMore ? page[page.length - 1]?.created_at ?? null : null,
      has_more: hasMore,
    };
  }

  /**
   * 详情 = 记录行 + 素材库里的全文。
   * 全文不存进 intake_records：一份正文可能几万字，而记录要按工作台分页读；
   * 正文的唯一归属是 sources.fulltext，这里只是按 source_id 取过来拼给前端。
   */
  detail(workspaceId: string, rid: string) {
    const row = this.record(workspaceId, rid);
    const src = row.source_id
      ? (this.db.get('SELECT * FROM sources WHERE id=?', row.source_id) as any)
      : null;
    return {
      ...this.decorate(row),
      fulltext: String(src?.fulltext ?? ''),
      source: src
        ? {
            id: src.id,
            platform: src.platform,
            title: src.title,
            author: src.author,
            url: src.url,
            fulltext: String(src.fulltext ?? ''),
            cover_url: String(src.cover_url ?? ''),
            published_at: src.published_at,
          }
        : null,
    };
  }

  /**
   * manual 不在平台目录里（它是「用户自己给的内容」，不是某个平台的作品），
   * platformLabel 会原样返回 key，这里补一个中文名，避免记录行出现英文「manual」。
   */
  private static readonly PLATFORM_LABEL_OVERRIDE: Record<string, string> = {
    manual: '本地导入',
    other: '其他来源',
  };

  /** 给前端算徽标用的派生字段；状态本身不改写，避免「已入库」把失败洗白 */
  private decorate(r: IntakeRow) {
    const key = r.platform ?? '';
    // ?? 与 || 不能混写，这里按「目录里有就用目录，没有就看覆盖表，最后回落 key」拆开
    const label = key ? IntakeService.PLATFORM_LABEL_OVERRIDE[key] ?? (platformLabel(key) || key) : '';
    const ageSec = Math.max(0, Math.round((Date.now() - new Date(r.created_at).getTime()) / 1000));
    return {
      id: r.id,
      kind: r.kind,
      kind_label: { url: '公开链接', text: '粘贴文稿', file: '本地文稿', media: '上传音视频' }[r.kind] ?? r.kind,
      source_id: r.source_id,
      platform: r.platform ?? '',
      platform_label: label,
      title: r.title ?? '',
      origin_url: r.origin_url ?? '',
      status: r.status,
      chars: Number(r.chars ?? 0),
      job_id: r.job_id,
      error: r.error ?? '',
      engine: r.engine ?? '',
      partial: !!r.partial,
      /** 转写中的行前端要显示「已用 Ns」，由后端算好省得两边时钟不一致 */
      elapsed_sec: r.status === 'running' || r.status === 'pending' ? ageSec : 0,
      created_at: r.created_at,
      updated_at: r.updated_at,
    };
  }

  /* ------------------------------------------------------------------ ① 公开链接 */

  /**
   * 链接导入：先建记录（pending），再把解析+转写塞进 job。
   *
   * 为什么不等解析完再返回：抖音/B站的解析要几秒，转写要几分钟。
   * 同步等待会让前端请求超时，用户也看不到中间态。所以这里立刻返回 job_id + record_id，
   * 前端轮询 GET records/:rid 直到终态。
   */
  async importUrl(workspaceId: string, body: { url?: string }, opts: { reuseRecordId?: string } = {}) {
    const urls = String(body?.url ?? '')
      .split(/[\s,，、;；]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    if (!urls.length) throw new BadRequestException('请填写作品链接');
    if (urls.length > 20) throw new BadRequestException('一次最多提交 20 条链接，请分批导入');

    // 平台白名单在入库前先判：不支持的平台直接 400，不建记录（PRD §3.4「不提交，行内红字」）
    const supported = new Set<string>(platformsFor('sources').map((p) => p.key));
    const rejected: string[] = [];
    const accepted: Array<{ url: string; platform: string }> = [];
    for (const url of urls) {
      if (!/^https?:\/\/\S+$/i.test(url)) {
        rejected.push(url);
        continue;
      }
      const platform = this.detectPlatform(url);
      if (platform !== 'other' && !supported.has(platform)) {
        let host = '';
        try {
          host = new URL(url).hostname.replace(/^www\./, '');
        } catch {
          host = url;
        }
        rejected.push(`暂不支持该平台直接提取：${host}`);
        continue;
      }
      accepted.push({ url, platform });
    }
    if (!accepted.length) {
      throw new BadRequestException(rejected[0] || '没有可导入的链接');
    }

    // 转写按 5 分钟一档计价，和 sources 的「提取全文」同一套口径
    const q = quote('transcription', { seconds: 1800 });
    this.billing.charge(
      'transcription',
      `导入素材 · 链接 ${accepted.length} 条`,
      q.credits * accepted.length,
      '',
      workspaceId,
    );

    /**
     * 记录必须在 enqueue 之前就建好。
     * enqueue 内部用 setImmediate 立刻开跑，反过来「先 enqueue 再建记录」会拿到空的 record_ids，
     * 前端就没法按 id 轮询了。这里先落 pending 行，job 跑起来后只改状态。
     */
    const records = accepted.map((item, i) => {
      const reuse = i === 0 ? opts.reuseRecordId : undefined;
      if (reuse) {
        // 重试同一条：复用原 id，记录里不多出一行
        this.updateRecord(reuse, {
          status: 'pending',
          error: null,
          platform: item.platform,
          origin_url: item.url,
        });
        return reuse;
      }
      return this.createRecord({
        workspace_id: workspaceId,
        kind: 'url',
        platform: item.platform,
        title: `导入作品 ${item.url.slice(-8)}`,
        origin_url: item.url,
        status: 'pending',
        engine: 'direct',
      });
    });

    const job = this.jobs.enqueue({
      workspaceId,
      type: 'transcription',
      label: `导入素材 · 链接 ${accepted.length} 条`,
      credits: q.credits * accepted.length,
      payload: { intake: true, urls: accepted.map((a) => a.url) },
      run: async () => {
        const results: any[] = [];
        for (let i = 0; i < accepted.length; i++) {
          const item = accepted[i];
          const rid = records[i];
          // 每条链接一条记录：一条失败不能把整批标失败，用户在记录里逐条重试
          this.updateRecord(rid, { status: 'running', job_id: job.id });
          try {
            // 解析真实元数据（标题/封面/作者/aweme_id），失败会自动降级为纯链接
            const row = await this.sources.importFromUrl(workspaceId, item.url, 'intake');
            this.updateRecord(rid, {
              source_id: row.id,
              platform: row.platform ?? item.platform,
              title: row.title ?? '',
              status: 'success',
              engine: 'direct',
            });
            // 解析成功但还没正文：再排一次已有的「提取全文」，正文由它回填 sources.fulltext。
            // 这里不重复实现转写——sources 那条路已经处理好直链探测与文案降级。
            if (!String(row.fulltext ?? '').trim()) {
              try {
                this.sources.extract(workspaceId, row.id, 1800);
              } catch (e: any) {
                this.logger.warn(`记录 ${rid} 排转写失败: ${e?.message ?? e}`);
              }
            }
            results.push({ record_id: rid, source_id: row.id, ok: true });
          } catch (e: any) {
            this.updateRecord(rid, {
              status: 'failed',
              error: String(e?.message ?? e).slice(0, 500),
            });
            results.push({ record_id: rid, ok: false, error: String(e?.message ?? e) });
          }
        }
        return { records: results };
      },
    });
    // 补上 job_id：记录先建、job 后建，两边要串起来
    for (const rid of records) this.updateRecord(rid, { job_id: job.id });

    return { job_id: job.id, record_ids: records, record_id: records[0] ?? null, credits: q.credits * accepted.length, rejected };
  }

  /** 平台判定：和 SourcesService 里那张表保持同一套 host 规则 */
  private detectPlatform(url: string): string {
    if (/douyin\.com|tiktok\.com/i.test(url)) return 'douyin';
    if (/bilibili\.com|b23\.tv/i.test(url)) return 'bilibili';
    if (/xiaohongshu\.com|xhslink\.com/i.test(url)) return 'xiaohongshu';
    if (/youtube\.com|youtu\.be/i.test(url)) return 'youtube';
    if (/x\.com|twitter\.com/i.test(url)) return 'x';
    if (/mp\.weixin\.qq\.com/i.test(url)) return 'wechat';
    return 'other';
  }

  /* ------------------------------------------------------------------ ② 粘贴文稿 */

  /**
   * 粘贴文稿：直接建 sources 行（platform=manual），再记一条 kind=text 的记录。
   * 这条路不需要转写，同步返回即可——用户点「保存到素材库」后要立刻在素材库里看到它。
   */
  saveText(workspaceId: string, body: { title?: string; body?: string; note?: string }) {
    const title = String(body?.title ?? '').trim() || '未命名文稿';
    const text = String(body?.body ?? '').trim();
    if (!text) throw new BadRequestException('正文不能为空');
    if (text.length > TEXT_MAX_CHARS) {
      throw new BadRequestException(`正文超过 ${TEXT_MAX_CHARS} 字，请拆分后再导入`);
    }

    const note = String(body?.note ?? '').trim();
    // note 是「这条素材怎么来的」的说明，写进 author 而不是丢弃：
    // 素材卡片和选题拆解都读 author，用户能看见自己当初填的用途
    const author = note ? `本人导入 · ${note}` : '本人导入';

    const src = this.sources.create(workspaceId, {
      platform: 'manual',
      title,
      author,
      url: '',
      kind: 'work',
      published_at: now(),
      fulltext: text,
      saved: 1,
      saved_from: 'intake',
    });

    const rid = this.createRecord({
      workspace_id: workspaceId,
      kind: 'text',
      source_id: src.id,
      platform: 'manual',
      title,
      origin_url: '',
      status: 'success',
      engine: 'manual',
    });
    this.db.run('UPDATE intake_records SET chars=? WHERE id=?', text.length, rid);
    return { record_id: rid, source_id: src.id };
  }

  /* ------------------------------------------------------------------ ③ 本地文稿 */

  /**
   * 本地文稿：浏览器已经把 .txt/.md 读成文本，这里只做校验与入库。
   * 为什么不在后端读文件：2MB 的文稿走 multipart 反而更慢，且前端本来就要展示字数统计。
   * 上限仍然在后端再判一次——前端校验只是体验，后端才是防线。
   */
  importFile(
    workspaceId: string,
    file: { originalname?: string; size?: number; buffer?: Buffer } | undefined,
    body: { title?: string; body?: string } = {},
  ) {
    // 两条入口共用：multipart 带文件，JSON 带文本。文件优先（它是 PRD 的形态）。
    const fromFile = file?.buffer?.length ? file.buffer.toString('utf8') : '';
    const text = fromFile || String(body?.body ?? '');
    const bytes = Buffer.byteLength(text, 'utf8');
    if (!text.trim()) throw new BadRequestException('文件内容为空');
    if (bytes > FILE_MAX_BYTES) {
      throw new BadRequestException('文件超过 2 MB，请拆分后再导入');
    }
    // 标题优先级：显式传的 > 文件名（去掉扩展名）> 兜底
    const fromName = String(file?.originalname ?? '').replace(/\.[^.]+$/, '').trim();
    const title = String(body?.title ?? '').trim() || fromName || '未命名文稿';
    const result = this.saveText(workspaceId, { title, body: text, note: '本地文稿' });
    this.db.run('UPDATE intake_records SET kind=? WHERE id=?', 'file', result.record_id);
    return result;
  }

  /* ------------------------------------------------------------------ ④ 上传音视频 */

  /**
   * 上传音视频 → 临时文件 → job 转写 → 回填 sources.fulltext。
   *
   * 整条路的设计要点：
   *   - 文件先落盘再进 job：160MB 的 buffer 不能挂在内存里等转写跑完；
   *   - 记录 status=running 由前端轮询，job 结束时写终态（含失败原因）；
   *   - 临时文件在 job 的 finally 里删掉，失败也不留垃圾。
   */
  async importMedia(
    workspaceId: string,
    file: { originalname?: string; size?: number; buffer?: Buffer } | undefined,
    body: { url?: string; title?: string } = {},
  ) {
    if (!file?.buffer?.length) throw new BadRequestException('请选择要上传的音视频文件');

    const name = String(file.originalname ?? 'upload');
    const ext = path.extname(name).replace('.', '').toLowerCase();
    if (ext && !MEDIA_EXT.has(ext)) {
      throw new BadRequestException(`不支持的文件类型 .${ext}，请上传 mp4 / mov / mp3 / m4a / wav`);
    }
    const size = file.size ?? file.buffer.length;
    if (size > MEDIA_MAX_BYTES) {
      throw new BadRequestException('视频上限 60 分钟 / 160 MB，超限不会截断冒充全文');
    }

    const title = String(body?.title ?? '').trim() || name.replace(/\.[^.]+$/, '') || '上传音视频';
    const originUrl = String(body?.url ?? '').trim();

    // 落临时文件：目录按工作台分，排查时能看出是谁传的；文件名随机避免覆盖
    fs.mkdirSync(this.uploadDir, { recursive: true });
    const tmpFile = path.join(this.uploadDir, `${uid()}${ext ? `.${ext}` : ''}`);
    fs.writeFileSync(tmpFile, file.buffer);

    const q = quote('transcription', { seconds: 3600 });
    this.billing.charge('transcription', `导入素材 · 上传 ${title.slice(0, 12)}`, q.credits, '', workspaceId);

    const rid = this.createRecord({
      workspace_id: workspaceId,
      kind: 'media',
      platform: originUrl ? this.detectPlatform(originUrl) : 'manual',
      title,
      origin_url: originUrl,
      status: 'running',
      // 音频/视频都走同一个转写器（ffmpeg 抽音轨后喂 whisper），engine 只记实际用的引擎
      engine: 'faster-whisper',
    });

    const job = this.jobs.enqueue({
      workspaceId,
      type: 'transcription',
      label: `导入素材 · 转写 ${title.slice(0, 12)}`,
      credits: q.credits,
      payload: { intake: true, record_id: rid, file: path.basename(tmpFile) },
      run: async () => {
        try {
          // 占位素材行先建出来：转写期间用户就能在素材库看到这条，
          // 转写完成只是把 fulltext 补上，不需要再插一行
          const src = this.sources.create(workspaceId, {
            platform: originUrl ? this.detectPlatform(originUrl) : 'manual',
            title,
            author: '本人上传',
            url: originUrl,
            kind: 'work',
            published_at: now(),
            fulltext: '',
            saved: 1,
            saved_from: 'intake',
          });
          this.updateRecord(rid, { source_id: src.id });

          const text = await this.transcribeLocalFile(tmpFile);
          if (!text) {
            throw new Error('转写超时，已停止；可稍后重试');
          }
          this.db.run('UPDATE sources SET fulltext=? WHERE id=?', text, src.id);
          this.updateRecord(rid, {
            status: 'success',
            engine: 'faster-whisper',
            chars: text.length,
          });
          return { record_id: rid, source_id: src.id, chars: text.length };
        } catch (e: any) {
          const msg = String(e?.message ?? e).slice(0, 500);
          this.updateRecord(rid, { status: 'failed', error: msg });
          // 失败原因要留在记录上给用户看，但 job 本身也要失败——否则任务列表里显示成功
          throw e;
        } finally {
          try {
            fs.unlinkSync(tmpFile);
          } catch {
            /* 临时文件已删或删不掉：不影响结果 */
          }
        }
      },
    });

    this.updateRecord(rid, { job_id: job.id });
    return { job_id: job.id, record_id: rid, credits: q.credits };
  }

  /**
   * 本地文件转写。
   *
   * 复用 scripts/transcribe.py 的 --file 模式而不是 TranscribeService.transcribe()：
   * 后者收 base64 且硬上限 12MB（约 10 分钟录音），上传素材动辄几百 MB、60 分钟，
   * 塞进去会直接返回「音频过长」。这里 spawn 同一个脚本的本地文件入口，上限和超时都按素材来。
   */
  private transcribeLocalFile(file: string): Promise<string> {
    return new Promise((resolvePromise, rejectPromise) => {
      const outFile = path.join(os.tmpdir(), `md-intake-${uid()}.txt`);
      const python = transcribePython();
      const child = spawn(python, [this.transcribeScript, '--file', file, '--out', outFile, '--max-seconds', '3600'], {
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      // 30 分钟硬超时（PRD §3.4）：跑不完就杀掉并如实报「转写超时」，
      // 不能让前端永远转圈，也不能悄悄返回半截文本冒充全文
      const timer = setTimeout(() => child.kill('SIGKILL'), MEDIA_JOB_TIMEOUT_MS);

      child.stdout?.on('data', (d) => {
        stdout += d.toString();
      });
      child.stderr?.on('data', (d) => {
        stderr += d.toString();
      });
      child.on('error', (e) => {
        clearTimeout(timer);
        rejectPromise(new Error(`转写进程启动失败：${e.message}`));
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        let meta: any = {};
        try {
          meta = JSON.parse(stdout.trim().split('\n').pop() || '{}');
        } catch {
          meta = {};
        }
        let text = '';
        try {
          text = fs.readFileSync(outFile, 'utf8').trim();
        } catch {
          text = '';
        }
        try {
          fs.unlinkSync(outFile);
        } catch {
          /* noop */
        }
        if (code === 0 && meta.ok && text) return resolvePromise(text);
        this.logger.warn(`上传转写失败 code=${code} meta=${stdout.slice(0, 300)} stderr=${stderr.slice(-200)}`);
        // 脚本回的是 Python 异常原文（`RuntimeError: ffmpeg 抽取音频失败: ...`）。
        // 异常类名对用户没有意义，剥掉后再上抛；日志里保留原文方便排查。
        const reason = String(meta.error ?? '').replace(/^[\w.]*(?:Error|Exception):\s*/i, '').trim();
        rejectPromise(new Error(reason ? `转写失败：${reason.slice(0, 300)}` : '本地语音转写失败，请检查 python / faster-whisper 环境'));
      });
    });
  }

  /* ------------------------------------------------------------------ 重试 / 删除 */

  /**
   * 重试：按记录原来的 kind 重跑一遍对应入口。
   * 不新建记录而是复用同一条 id——用户点的是「这条再来一次」，记录里不该多出一行；
   * 失败原因会在重试开始时清空，让徽标从「失败」回到「转写中」。
   */
  async retry(workspaceId: string, rid: string) {
    const row = this.record(workspaceId, rid);
    if (row.status === 'running' || row.status === 'pending') {
      throw new BadRequestException('这条记录还在进行中，请等它结束');
    }

    if (row.kind === 'url') {
      if (!row.origin_url) throw new BadRequestException('这条记录没有原始链接，无法重试');
      // 已有 source_id 说明元数据解析过了，直接重排已有素材的「提取全文」，
      // 不再解析一遍——重复解析会改写素材的标题/封面，等于把用户的素材重置了
      if (row.source_id) {
        const r = this.sources.extract(workspaceId, row.source_id, 1800);
        this.updateRecord(rid, { status: 'running', job_id: r.job_id, error: null });
        return { record_id: rid, job_id: r.job_id };
      }
      return this.importUrl(workspaceId, { url: row.origin_url }, { reuseRecordId: rid });
    }

    // text / file：正文本身已经入库成功才会走到这里，重试没有可重放的输入
    if (row.kind === 'text' || row.kind === 'file') {
      throw new BadRequestException('这条记录没有需要重试的转写，请直接查看文稿');
    }

    // media：上传的临时文件在 job 结束时就删了，只能重排已有素材的转写
    if (row.source_id) {
      const r = this.sources.extract(workspaceId, row.source_id, 1800);
      this.updateRecord(rid, { status: 'running', job_id: r.job_id, error: null });
      return { record_id: rid, job_id: r.job_id };
    }
    throw new BadRequestException('这条记录没有可重试的来源，请重新导入');
  }

  /** 删除记录。素材行不跟着删——记录是导入流水，素材是用户的资产，两笔账不互相牵连 */
  remove(workspaceId: string, rid: string) {
    this.record(workspaceId, rid);
    this.db.run('DELETE FROM intake_records WHERE id=? AND workspace_id=?', rid, workspaceId);
    return { ok: true };
  }
}
