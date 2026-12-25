/**
 * meta-payment-core：元弈共享支付内核（方案 C，PAY0 契约 + PAY1 抽核）。
 *
 * 框架无关：不依赖 Nest，配置经 PaymentConfigGetter 注入，日志可注入。
 * 宿主项目保留业务订单/定价/履约，内核管渠道适配、验签、查单、关单、退款、事件契约。
 * 三项目独立商户号，渠道实例按 app_code 隔离。未配置渠道不展示、不假下单。
 */

export * from './config';
export * from './contract';
export * from './channel-adapter';
export * from './event-signature';
export * from './schema';
export * from './sanitize';
export * from './payment-core';
export * from './wechat.adapter';
export * from './alipay.adapter';
