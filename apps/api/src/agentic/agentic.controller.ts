import { Body, Controller, Headers, Param, Post } from '@nestjs/common';
import { AgenticService, AgentResultInput, AgentRunInput } from './agentic.service';

/**
 * POST /api/copilot/agent/run — 开始/续接 plan，产出首轮 tool_calls 或答案
 *
 * 请求体可选 `modelKey`：用户在副驾输入区下拉里显式选的模型（llm_models.key）。
 * 传了就用它规划这一整轮（含后续 /result 续跑）；不传走「智能体规划」路由继承链。
 */
@Controller('copilot/agent')
export class AgenticController {
  constructor(private readonly service: AgenticService) {}

  @Post('run')
  async run(@Body() body: AgentRunInput, @Headers('traceparent') traceparent?: string) {
    return this.service.run({ ...(body ?? {}), traceparent });
  }

  /** POST /api/copilot/agent/:planId/result — 回填 tool_result / clarify / confirm */
  @Post(':planId/result')
  async result(@Param('planId') planId: string, @Body() body: Omit<AgentResultInput, 'planId'>) {
    return this.service.result({ ...(body ?? {}), planId });
  }
}
