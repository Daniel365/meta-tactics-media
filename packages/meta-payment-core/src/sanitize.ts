/**
 * 支付事件落日志前的脱敏序列化（自梦媒 PaymentService 母本原样抽出）。
 * 签名、密钥、密文一律打码不落库；循环引用/不可序列化时退回 String()。
 */

const SENSITIVE_KEY = /sign|key|secret|token|password|authorization|ciphertext/i;

export function sanitizePayload(payload: any): string {
  const seen = new WeakSet<object>();
  const walk = (value: any): any => {
    if (value === null || typeof value !== 'object') return value;
    if (Buffer.isBuffer(value)) return `<buffer ${value.length} bytes>`;
    if (seen.has(value)) return '<circular>';
    seen.add(value);
    if (Array.isArray(value)) return value.map(walk);
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = SENSITIVE_KEY.test(k) ? '***' : walk(v);
    }
    return out;
  };
  try {
    return JSON.stringify(walk(payload)) ?? '';
  } catch {
    return String(payload ?? '');
  }
}
