/**
 * 内核与宿主项目的配置/日志注入点（框架无关）。
 *
 * 内核不依赖 Nest、不读 env、不认识任何项目的配置中心实现：
 * 宿主把自己的动态配置服务适配成 PaymentConfigGetter 注入即可，
 * 商户参数的存储/加密/脱敏/热生效仍归宿主后台配置页（密钥不进聊天/env）。
 * 配置键沿用梦媒母本的 payment.wechat.* / payment.alipay.* 命名，
 * 三项目同构，抽独立支付服务时原样搬走。
 */

export interface PaymentConfigGetter {
  /** 读字符串配置；未配置返回空串/null/undefined 均可，适配器统一 trim 后判空 */
  getString(key: string): string | null | undefined;
  /** 读布尔配置；未配置返回 false */
  getBool(key: string): boolean;
}

export interface PaymentLogger {
  warn(message: string): void;
  log?(message: string): void;
  error?(message: string): void;
}

/** 默认日志：直出 console，宿主可注入自己的 Logger 适配 */
export const consolePaymentLogger: PaymentLogger = {
  warn: (message) => console.warn(message),
  log: (message) => console.log(message),
  error: (message) => console.error(message),
};

/** 内存配置 getter：单测/沙箱注入用，生产配置一律走宿主配置中心 */
export function staticConfigGetter(
  values: Record<string, string | boolean>,
): PaymentConfigGetter {
  return {
    getString: (key) => {
      const v = values[key];
      return typeof v === 'string' ? v : '';
    },
    getBool: (key) => values[key] === true || values[key] === 'true',
  };
}
