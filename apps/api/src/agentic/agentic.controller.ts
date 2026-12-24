import { Body, Controller, Headers, Param, Post, Req, UnauthorizedException } from '@nestjs/common';
import { AgenticService, AgentResultInput, AgentRunInput } from './agentic.service';
import { RealtimeService } from '../realtime/realtime.service';

/**
 * POST /api/copilot/agent/run — 开始/续接 plan，产出首轮 tool_calls 或答案
 * 身份只认 cookie sid 真实会话（请求体 userId 一律忽略，修 demo 身份）；
 * plan 推进在 service 层校验归属。
 */
@Controller('copilot/agent')
export class AgenticController {
  constructor(
    private readonly service: AgenticService,
    private readonly realtime: RealtimeService,
  ) {}

  private userId(req: any): string {
    let sid = req?.cookies?.sid;
    if (!sid) {
      for (const part of String(req?.headers?.cookie ?? '').split(';')) {
        const [name, ...rest] = part.trim().split('=');
        if (name === 'sid') { try { sid = decodeURIComponent(rest.join('=')); } catch { sid = rest.join('='); } }
      }
    }
    const principal = this.realtime.resolveUserSession(sid);
    if (!principal) throw new UnauthorizedException('请先登录');
    return principal.id;
  }

  @Post('run')
  async run(@Req() req: any, @Body() body: AgentRunInput, @Headers('traceparent') traceparent?: string) {
    return this.service.run({ ...(body ?? {}), userId: this.userId(req), traceparent });
  }

  /** POST /api/copilot/agent/:planId/result — 回填 tool_result / clarify / confirm（校验 plan 归属） */
  @Post(':planId/result')
  async result(@Req() req: any, @Param('planId') planId: string, @Body() body: Omit<AgentResultInput, 'planId'>) {
    return this.service.result({ ...(body ?? {}), planId, userId: this.userId(req) } as AgentResultInput);
  }
}
