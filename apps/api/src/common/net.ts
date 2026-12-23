import * as http from 'node:http';
import * as https from 'node:https';

/**
 * 本机出站 HTTPS 统一入口。
 *
 * 为什么不用全局 fetch：
 * 本机跑着 Clash Verge / 公司代理的 TUN + TLS 中间层时，Node 自带 CA 链校验会直接失败
 * （UNABLE_TO_GET_ISSUER_CERT_LOCALLY / SELF_SIGNED_CERT_IN_CHAIN），表现为
 * 封面 404、「视频暂时无法播放」、上游采集 500——但 curl / 浏览器都正常。
 * 这里用 node:https 直连并默认不校验证书（仅本机开发工具），媒体与采集才不会被代理拦死。
 *
 * 需要严格校验时在后台配置中心开启 system.tls_verify（或 env MD_TLS_VERIFY=1 回落）。
 */
import { runtimeConfigBool } from '../config-center/runtime-config';

const verifyTls = () => runtimeConfigBool('system.tls_verify');

export interface NetResponse {
  status: number;
  ok: boolean;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: NodeJS.ReadableStream;
  buffer: () => Promise<Buffer>;
  text: () => Promise<string>;
  json: () => Promise<any>;
}

export interface NetInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string | Buffer;
  timeoutMs?: number;
  /** 内部用：剩余可跟随的重定向次数 */
  redirects?: number;
}

const readAll = (stream: NodeJS.ReadableStream): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    stream.on('data', (c: Buffer) => chunks.push(Buffer.from(c)));
    stream.on('end', () => resolve(Buffer.concat(chunks)));
    stream.on('error', reject);
  });

export function request(url: string, init: NetInit = {}): Promise<NetResponse> {
  const target = new URL(url);
  const isHttps = target.protocol === 'https:';
  const mod = isHttps ? https : http;
  const redirects = init.redirects ?? 5;
  const timeoutMs = init.timeoutMs ?? 20_000;

  return new Promise((resolve, reject) => {
    const req = mod.request(
      target,
      {
        method: init.method ?? 'GET',
        headers: init.headers ?? {},
        ...(isHttps ? { rejectUnauthorized: verifyTls() } : {}),
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const location = res.headers.location;
        if (status >= 300 && status < 400 && location && redirects > 0) {
          res.resume();
          const next = new URL(location, target).toString();
          request(next, { ...init, redirects: redirects - 1, method: 'GET', body: undefined })
            .then(resolve)
            .catch(reject);
          return;
        }
        const body = res;
        const buffer = () => readAll(body);
        resolve({
          status,
          ok: status >= 200 && status < 300,
          url: target.toString(),
          headers: res.headers,
          body,
          buffer,
          text: async () => (await buffer()).toString('utf8'),
          json: async () => JSON.parse((await buffer()).toString('utf8')),
        });
      },
    );

    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`请求超时 ${timeoutMs}ms: ${target.host}${target.pathname}`));
    });
    req.on('error', reject);
    if (init.body != null) req.write(init.body);
    req.end();
  });
}

/** 向上游发 JSON 并解析 JSON；非 2xx 直接抛错，带响应片段方便定位。 */
export async function requestJson(
  url: string,
  init: NetInit = {},
): Promise<{ status: number; data: any }> {
  const res = await request(url, init);
  const text = await res.text();
  let data: any;
  try {
    data = JSON.parse(text || '{}');
  } catch {
    data = { raw: text.slice(0, 400) };
  }
  if (!res.ok) {
    throw new Error(`上游 ${new URL(url).pathname} 返回 ${res.status}: ${String(text).slice(0, 160)}`);
  }
  return { status: res.status, data };
}
