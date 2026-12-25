import { Body, Controller, Get, Post, Req } from '@nestjs/common';
import { ReferralService } from './referral.service';
import { AuthService } from '../auth/auth.service';
import { sessionCandidates } from '../common/session-cookie';

@Controller('billing/referral')
export class ReferralController {
  constructor(
    private readonly svc: ReferralService,
    private readonly auth: AuthService,
  ) {}

  @Get()
  snapshot(@Req() req: any) {
    return this.svc.snapshot(this.auth.requireUserId(sessionCandidates(req, 'user')));
  }

  @Post('bind')
  bind(@Req() req: any, @Body() body: { code: string }) {
    const userId = this.auth.requireUserId(sessionCandidates(req, 'user'));
    return this.svc.bind(userId, (body?.code ?? '').trim());
  }
}
