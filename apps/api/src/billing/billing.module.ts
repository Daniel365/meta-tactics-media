import { Module } from '@nestjs/common';
import { BillingController } from './billing.controller';
import { CheckoutController } from './checkout.controller';
import { CheckoutService } from './checkout.service';
import { BillingService } from './billing.service';
import { AuthModule } from '../auth/auth.module';
import { ReferralModule } from '../referral/referral.module';
import { PaymentModule } from '../payment/payment.module';

@Module({
  imports: [AuthModule, ReferralModule, PaymentModule],
  controllers: [BillingController, CheckoutController],
  providers: [BillingService, CheckoutService],
  exports: [BillingService],
})
export class BillingModule {}
