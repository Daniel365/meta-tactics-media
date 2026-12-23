import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { StorageService, DEMO_USER_ID } from '../storage/storage.service';
import { ContentRepository } from '../content/content.repository';
import { AiService } from '../common/ai.service';
import { BillingService } from '../billing/billing.service';
import { JobsService } from '../tasks/jobs.service';
import { isMember } from '../common/pricing';
import { assertPriceUnchanged, quoteForUser } from '../common/entitlements';
import { randomUUID } from 'node:crypto';
import { HabitResolver, type HabitProfile } from './habit.resolver';
import { ModelRegistry } from '../models/registry.service';

const uid = () => randomUUID().replace(/-/g, '');
const now = () => new Date().toISOString();

export interface WritingDto {
  mode: 'rewrite' | 'original' | 'continuation';
  /** 从「新建流水线」入口进来时带上：复用空线，避免成稿再建一条重复线 */
  content_id?: string;
  source_id?: string;
  text?: string;
  topic?: string;
  goals?: string[];
  length?: 'keep' | 'shorter' | 'longer';
  requirements?: string;
  avoid?: string[];
  skills?: string[];
  /** 成稿页显式选的文本模型 key；空/不传 = 跟随 writing 路由 */
  model?: string;
  use_ip?: boolean;
  variants?: boolean;
  /** 兼容前端历史参数：P0 不建独立 StyleProfile 表，习惯从 workspace_settings/ip_materials 解析。 */
  styleProfileId?: string;
}

@Injectable()
export class WritingService {
  constructor(
    private readonly db: StorageService,
    private readonly content: ContentRepository,
    private readonly ai: AiService,
    private readonly billing: BillingService,
    private readonly jobs: JobsService,
    private readonly habits: HabitResolver,
    private readonly registry: ModelRegistry,
  ) {}

  /** 把习惯摘要并入调用方显式 goals/requirements/avoid，显式参数优先排在前面。 */
  private withHabit(workspaceId: string, dto: WritingDto): {
    goals?: string[];
    requirements?: string;
    avoid?: string[];
    habit: HabitProfile;
  } {
    const habit = this.habits.resolve(workspaceId);
    if (!habit.configured) {
      return {
        goals: dto.goals,
        requirements: dto.requirements,
        avoid: dto.avoid,
        habit,
      };
    }
    return {
      goals: [...(dto.goals ?? []), ...habit.goals.filter((g) => !(dto.goals ?? []).includes(g))],
      requirements: [
        dto.requirements ?? '',
        '按我的写作习惯：',
        ...habit.requirements.map((r) => `- ${r}`),
      ].filter(Boolean).join('\n'),
      avoid: [...(dto.avoid ?? []), ...habit.avoid.filter((a) => !(dto.avoid ?? []).includes(a))],
      habit,
    };
  }

  /**
   * 解析「原稿」：先按稿件表（contents）找，再按选题表（sources）找。
   * 从选题页点进来带的是 sources.id，之前只查 contents 会直接 404「原稿不存在」，
   * 这就是「从选题那边点击过来，不会把原文带进来」的服务端一半原因。
   * sources.fulltext 可能为空（还没转写），此时退回 title，前端会提示先转写。
   */
  private resolveSource(
    workspaceId: string,
    sourceId: string,
  ): { text: string; title: string; kind: 'content' | 'source'; hasFulltext: boolean } | null {
    const c = this.content.getContent(workspaceId, sourceId);
    if (c) return { text: String(c.body ?? ''), title: String(c.title ?? ''), kind: 'content', hasFulltext: !!c.body };

    const s = this.db.get<any>('SELECT * FROM sources WHERE id = ? AND workspace_id = ?', sourceId, workspaceId);
    if (s) {
      const full = String(s.fulltext ?? '').trim();
      return {
        text: full || String(s.title ?? ''),
        title: String(s.title ?? ''),
        kind: 'source',
        hasFulltext: !!full,
      };
    }
    return null;
  }

  /** 给前端「带入原文」用：选题/稿件的原文与来源类型一次取回 */
  sourcePreview(workspaceId: string, sourceId: string) {
    const r = this.resolveSource(workspaceId, sourceId);
    if (!r) throw new NotFoundException('原稿或选题不存在');
    return {
      source_id: sourceId,
      kind: r.kind,
      title: r.title,
      text: r.text,
      has_fulltext: r.hasFulltext,
    };
  }

  private member(workspaceId = '') {
    const bal = this.billing.balanceForWorkspace(workspaceId);
    return isMember({ sku: bal.member_sku, expires_at: bal.member_expires_at });
  }

  quoteFor(dto: WritingDto, workspaceId = '') {
    const kind = dto.variants ? 'rewrite_variants' : 'writing';
    // 扣分表 + 权益求值（会员价/每日免费额度）+ 旗舰档位系数；
    // 注册表倍率跟着 writing 环节实际生效模型走：byok/bridge 为 0（用户自己付过钱），
    // 与档位系数取较大者避免双重翻倍。报价与 start 扣分同源。
    const picked = String(dto.model ?? '').trim();
    const m = picked
      ? this.registry.multiplierForModel(picked, workspaceId)
      : this.registry.multiplierFor('writing', workspaceId, 'text');
    if (picked && !(m as any).valid) throw new BadRequestException((m as any).reason ?? '所选模型不可用');
    const owner = this.billing.ownerOfWorkspace(workspaceId);
    return quoteForUser(this.db, owner, kind, { skills: dto.skills ?? [] }, {
      scene: 'writing',
      modelExternalId: m.modelKey || null,
      registryMultiplier: m.multiplier,
    });
  }

  list(workspaceId: string) {
    return this.content
      .listContents(workspaceId, 100)
      .map((c) => ({
        id: c.id,
        title: c.title,
        mode: c.mode,
        status: c.status,
        revision: c.revision,
        created_at: c.created_at,
        updated_at: c.updated_at,
        excerpt: (c.body ?? '').slice(0, 60),
      }));
  }

  detail(id: string, workspaceId?: string) {
    const c = workspaceId ? this.content.getContent(workspaceId, id) : this.content.findContent(id);
    if (!c) throw new NotFoundException('稿件不存在');
    return {
      id: c.id,
      title: c.title,
      body: c.body,
      mode: c.mode,
      status: c.status,
      revision: c.revision,
      source_id: c.source_id,
      created_at: c.created_at,
      updated_at: c.updated_at,
    };
  }

  saveRevision(id: string, body: { title?: string; body?: string; status?: string }, workspaceId?: string) {
    const c = workspaceId ? this.content.getContent(workspaceId, id) : this.content.findContent(id);
    if (!c) throw new NotFoundException('稿件不存在');
    this.content.updateContent(id, {
      title: body.title ?? c.title,
      body: body.body ?? c.body,
      status: body.status ?? 'final',
      revision: String(Date.now()),
    });
    return this.detail(id, workspaceId);
  }

  async start(workspaceId: string, dto: WritingDto) {
    if (dto.mode === 'rewrite' && !dto.source_id && !dto.text) {
      throw new BadRequestException('请选择已有原稿或输入文案');
    }
    if (dto.mode === 'original' && !dto.topic) {
      throw new BadRequestException('请填写主题');
    }
    let sourceText = dto.text ?? '';
    let sourceTitle = '';
    if (dto.source_id) {
      const r = this.resolveSource(workspaceId, dto.source_id);
      if (!r) throw new NotFoundException('原稿或选题不存在');
      sourceText = sourceText || r.text;
      sourceTitle = r.title;
    }
    const q = this.quoteFor(dto, workspaceId);
    // 不信任前端：预估价只核对，扣费按后端重算；幂等键防重复提交
    assertPriceUnchanged((dto as any).expected_credits, q.credits);
    const idem = String((dto as any).idempotency_key ?? '').trim().slice(0, 80);
    if (idem && this.billing.alreadyCharged(idem, workspaceId)) {
      throw new BadRequestException('该请求已提交，请勿重复点击');
    }
    this.billing.charge(
      dto.variants ? 'writing_variants' : 'writing',
      this.member(workspaceId) ? '会员写稿' : '单篇改写',
      q.credits,
      idem,
      workspaceId,
      undefined,
      q.snapshot,
    );

    const label = dto.variants ? '三版口播' : dto.mode === 'original' ? '按主题原创' : dto.mode === 'continuation' ? '按原稿续写' : '单篇改写';
    const habitInput = this.withHabit(workspaceId, dto);
    // 从「新建流水线」空线进来时复用该线，成稿产物写回同一条线，不另建重复线
    const existing = dto.content_id ? this.content.getContent(workspaceId, dto.content_id) : undefined;
    const contentId = existing ? dto.content_id! : uid();
    const job = this.jobs.enqueue({
      workspaceId,
      type: dto.variants ? 'writing_variants' : 'writing',
      label,
      credits: q.credits,
      payload: { mode: dto.mode, title: sourceTitle, contentId, sourceId: dto.source_id, model: dto.model || undefined },
      run: async () => {
        if (dto.variants) {
          const out = await this.ai.variants({
            mode: dto.mode,
            text: sourceText,
            topic: dto.topic,
            goals: habitInput.goals,
            length: dto.length,
            requirements: habitInput.requirements,
            avoid: habitInput.avoid,
            skills: dto.skills,
            model: dto.model,
          }, workspaceId);
          return { variants: out };
        }
        const out = await this.ai.write({
          mode: dto.mode,
          text: sourceText,
          topic: dto.topic,
          goals: habitInput.goals,
          length: dto.length,
          requirements: habitInput.requirements,
          avoid: habitInput.avoid,
          skills: dto.skills,
          model: dto.model,
        }, 'writing', workspaceId);
        // 复用空线时不能再次 INSERT（主键冲突），改为 UPDATE 同一条线，进度随 patchThread 自动重算
        if (existing) {
          this.content.updateContent(contentId, {
            title: out.title, body: out.body, status: 'draft', revision: '1',
          });
        } else {
          this.content.insertContent({
            id: contentId, workspace_id: workspaceId,
            title: out.title, body: out.body, mode: dto.mode,
            status: 'draft', revision: '1', source_id: dto.source_id ?? '',
            created_at: now(), updated_at: now(),
          });
        }
        return { content_id: contentId, title: out.title, body: out.body, changelog: out.changelog, source_text: sourceText };
      },
    });
    return { job_id: job.id, credits: q.credits, breakdown: q.breakdown, content_id: contentId };
  }
}
