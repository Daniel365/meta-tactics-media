/**
 * 创作前台（3100）地址：与后台同主机、端口按 PORTS.md 号段固定 3100。
 * 鉴权页底部「返回创作前台」用它，避免把 localhost 写死进生产域名场景。
 */
export function frontUrl(): string {
  if (import.meta.client) {
    return `${window.location.protocol}//${window.location.hostname}:3100`
  }
  return 'http://127.0.0.1:3100'
}
