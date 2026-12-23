/**
 * 双鉴权密钥加载：配置中心（DB，加密落库）> env 回落，支持 kid 轮换。
 * 每次调用都现读，因此后台轮换后立即生效。
 */
import { runtimeConfigString } from '../config-center/runtime-config';

/** BACKEND_API_KEY 对应的固定 kid，与 Python 侧约定一致。 */
export const PRIMARY_BACKEND_KID = 'primary';

/**
 * 解析 "kid1:secret1,kid2:secret2" 形式的密钥列表。
 * 健壮性：跳过空项、跳过没有冒号的项、对 kid/secret trim 空白；secret 可含冒号（按首个冒号切分）。
 */
function parseKidSecrets(raw: string | undefined): Map<string, string> {
  const result = new Map<string, string>();
  if (!raw) return result;
  for (const item of raw.split(',')) {
    const trimmed = item.trim();
    if (!trimmed) continue;
    const colon = trimmed.indexOf(':');
    if (colon <= 0) continue;
    const kid = trimmed.slice(0, colon).trim();
    const secret = trimmed.slice(colon + 1).trim();
    if (!kid || !secret) continue;
    result.set(kid, secret);
  }
  return result;
}

/** 所有服务级密钥：kid -> secret。BACKEND_API_KEY 作为 primary 覆盖同名项。 */
export function loadBackendKeys(): Map<string, string> {
  const map = parseKidSecrets(runtimeConfigString('security.backend_api_keys'));
  const primary = runtimeConfigString('security.backend_api_key').trim();
  if (primary) map.set(PRIMARY_BACKEND_KID, primary);
  return map;
}

/** 所有用户票据密钥（无 kid，验票时逐个尝试）。主密钥排在最前，去重保序。 */
export function loadTicketSecrets(): string[] {
  const map = parseKidSecrets(runtimeConfigString('security.ticket_secrets'));
  const primary = runtimeConfigString('security.ticket_secret').trim();
  const out: string[] = [];
  if (primary) out.push(primary);
  for (const secret of map.values()) {
    if (secret && !out.includes(secret)) out.push(secret);
  }
  return out;
}

/** 当前签发用的服务级主密钥；未配置单独主密钥时退化为列表中第一个。 */
export function getPrimaryBackendKey(): string {
  const primary = runtimeConfigString('security.backend_api_key').trim();
  if (primary) return primary;
  const it = loadBackendKeys().values().next();
  return it.done ? '' : it.value;
}

/** 当前签发用的票据主密钥；未配置单独主密钥时退化为列表中第一个。 */
export function getPrimaryTicketSecret(): string {
  const primary = runtimeConfigString('security.ticket_secret').trim();
  if (primary) return primary;
  return loadTicketSecrets()[0] ?? '';
}

/** 显式重载钩子：本实现每次读取都重取 env，此函数只作为语义占位保留。 */
export function reloadKeys(): void {
  return;
}
