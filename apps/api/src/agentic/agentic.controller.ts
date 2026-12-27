import { Body, Controller, Headers, Header, Param, Post, Req, UnauthorizedException } from '@nestjs/common';
import { AgenticService, AgentResultInput, AgentRunInput } from './agentic.service';
import { RealtimeService } from '../realtime/realtime.service';
import { sessionCandidates } from '../common/session-cookie';

/**
 * @deprecated 旧 Copilot 入口：保留兼容一版，前端切 /api/agent/messages 后下线。
 * 新委托走个人 Agent（assistant 状态机为唯一真相源），本入口不再新增能力。
 * POST /api/copilot/agent/run — 开始/续接 plan，产出首轮 tool_calls 或答案
 * 身份只认 cookie metadream_sid 真实会话（旧名 sid 仅 DB 有效才认；请求体 userId 一律忽略，修 demo 身份）；
 * plan 推进在 service 层校验归属。
 */
@Controller('copilot/agent')
export class AgenticController {
  constructor(
    private readonly service: AgenticService,
    private readonly realtime: RealtimeService,
  ) {}

  private userId(req: any): string {
    const principal = this.realtime.resolveUserSession(sessionCandidates(req, 'user'));
    if (!principal) throw new UnauthorizedException('请先登录');
    return principal.id;
  }

  @Header('Deprecation', 'true')
  @Header('Sunset', 'frontend-migrates-to-/api/agent/messages')
  @Post('run')
  async run(@Req() req: any, @Body() body: AgentRunInput, @Headers('traceparent') traceparent?: string) {
    const out: any = await this.service.run({ ...(body ?? {}), userId: this.userId(req), traceparent });
    return { ...out, deprecated: true, migrate_to: '/api/agent/messages' };
  }

  /** POST /api/copilot/agent/:planId/result — 回填 tool_result / clarify / confirm（校验 plan 归属） */
  @Header('Deprecation', 'true')
  @Post(':planId/result')
  async result(@Req() req: any, @Param('planId') planId: string, @Body() body: Omit<AgentResultInput, 'planId'>) {
    const out: any = await this.service.result({ ...(body ?? {}), planId, userId: this.userId(req) } as AgentResultInput);
    return { ...out, deprecated: true, migrate_to: '/api/agent/messages' };
  }
}
