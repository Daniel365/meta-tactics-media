import { Worker } from 'node:worker_threads';
import { lookup } from 'node:dns/promises';
import * as fs from 'node:fs';
import * as https from 'node:https';
import * as path from 'node:path';
import { isPrivateHostname } from 'meta-plugin-core';

/**
 * L2 脚本沙箱（插件中心规范 §6.2/§12.4，P2）。
 *
 * 选型：worker_threads + node:vm，零新依赖（isolated-vm 是原生模块，
 * 个人规模下安装/升级成本与收益不匹配，后续量大可换）。
 * - vm 单独不是安全边界，所以脚本跑在独立 worker 线程：env 清空、
 *   execArgv 清空、resourceLimits 限内存、超时 terminate 强杀；
 * - vm context 禁 eval/Function 构造（codeGeneration.strings=false）
 *   与 WASM，context 内只有 ctx 与基础内建，无 require/process/Buffer；
 * - 一切副作用（联网/文件/数据/积分）都经 postMessage 回宿主中介，
 *   宿主按 manifest 声明 + 用户授权逐项强制，脚本拿不到宿主凭证、
 *   其他用户数据与文件系统直达通道。
 *
 * 四维强制（§6.2）：网络域名白名单（https + DNS 解析私网拒绝 +
 * 解析 IP 钉扎连接防 rebinding TOCTOU）、文件勾选范围（realpath
 * 防穿越/符号链接）、数据 owner 隔离（宿主回调只给本人数据）、
 * 积分单次/每日上限（宿主预留、成功才结算）。
 * 越权尝试一律拒绝并经 onViolation 记违规（§12.4 声明一致性运行时拒绝）。
 */

export interface SandboxHostCall {
  method: string;
  args: any;
}

export interface SandboxOptions {
  plugin_id: string;
  owner_type: string;
  owner_user_id: string;
  /** 已解密脚本原文（只在内存与 worker 内，不落日志不回前端） */
  source: string;
  input: any;
  /** 非敏感配置（敏感字段宿主不下发进沙箱） */
  config: Record<string, any>;
  declared_permissions: string[];
  granted_permissions: Record<string, boolean>;
  network_domains: string[];
  /** 用户勾选的文件根目录（绝对路径，宿主解析） */
  file_roots: string[];
  data_categories: string[];
  credits_cap_per_run: number;
  credits_cap_per_day: number;
  /** 今日已用积分（宿主统计） */
  credits_used_today: number;
  timeout_ms: number;
  memory_mb: number;
  /** 数据读写回调（宿主实现 owner 隔离；category 已校验） */
  data_host: (method: string, args: any) => Promise<any>;
  /** 积分预留回调：返回 true 才允许（宿主查余额）；成功后宿主结算 reserved 总额 */
  credits_reserve: (points: number) => Promise<boolean>;
  on_violation: (kind: string, detail: Record<string, any>) => void;
  on_log: (message: string) => void;
}

export interface SandboxResult {
  ok: boolean;
  output?: any;
  code?: string;
  message?: string;
  /** 本次预留并待结算的积分（ok 时宿主扣费，失败不扣） */
  credits_reserved: number;
  duration_ms: number;
  logs: string[];
}

/** 并发限额：全局 + 单 owner+插件（防脚本打爆宿主） */
const MAX_GLOBAL_CONCURRENT = 8;
const MAX_PER_PLUGIN_CONCURRENT = 2;
let globalRunning = 0;
const perPluginRunning = new Map<string, number>();

const MAX_FETCH_BYTES = 256 * 1024;
const MAX_FILE_BYTES = 1024 * 1024;
const MAX_OUTPUT_BYTES = 256 * 1024;

/**
 * worker 内代码：vm context 只注入 ctx，脚本定义 run(ctx) 或给 result 赋值。
 * ctx 方法全部 postMessage 回宿主，等待宿主裁决后 resolve/reject。
 */
const WORKER_CODE = `
const { parentPort, workerData } = require('node:worker_threads');
const vm = require('node:vm');
let seq = 0;
const pending = new Map();
parentPort.on('message', (msg) => {
  if (msg && msg.type === 'host_result') {
    const p = pending.get(msg.id);
    if (!p) return;
    pending.delete(msg.id);
    if (msg.ok) p.resolve(msg.value);
    else p.reject(new Error(msg.message || 'host call rejected'));
  }
});
function hostCall(method, args) {
  const id = ++seq;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    parentPort.postMessage({ type: 'host_call', id, method, args });
  });
}
const ctx = Object.freeze({
  input: workerData.input,
  config: Object.freeze({ ...workerData.config }),
  log: (m) => hostCall('log', { message: String(m).slice(0, 500) }).catch(() => {}),
  fetch: (url, opts) => hostCall('fetch', { url: String(url), method: opts && opts.method, body: opts && opts.body }),
  file: Object.freeze({
    read: (p) => hostCall('file.read', { path: String(p) }),
    write: (p, content) => hostCall('file.write', { path: String(p), content: String(content) }),
    list: (p) => hostCall('file.list', { path: String(p || '') }),
  }),
  data: Object.freeze({
    get: (key, extra) => hostCall('data.get', { key: String(key), ...(extra || {}) }),
    set: (key, value, extra) => hostCall('data.set', { key: String(key), value, ...(extra || {}) }),
    delete: (key) => hostCall('data.delete', { key: String(key) }),
    list: (prefix) => hostCall('data.list', { prefix: String(prefix || '') }),
    read: (category, extra) => hostCall('data.read', { category: String(category), ...(extra || {}) }),
  }),
  credits: Object.freeze({
    spend: (points, reason) => hostCall('credits.spend', { points, reason: String(reason || '') }),
  }),
});
(async () => {
  try {
    const context = vm.createContext(Object.create(null), {
      codeGeneration: { strings: false, wasm: false },
    });
    context.ctx = ctx;
    context.console = Object.freeze({ log: (...a) => ctx.log(a.map(String).join(' ')) });
    const wrapped = '(async () => {\\n' + workerData.source + '\\n;return (typeof run === "function") ? await run(ctx) : (typeof result !== "undefined" ? result : null); })()';
    const script = new vm.Script(wrapped, { filename: 'plugin-script.js' });
    const output = await script.runInContext(context, { timeout: workerData.timeout_ms });
    let serialized = null;
    try { serialized = JSON.parse(JSON.stringify(output ?? null)); } catch { serialized = null; }
    parentPort.postMessage({ type: 'done', ok: true, output: serialized });
  } catch (e) {
    const raw = String((e && e.message) || e); parentPort.postMessage({ type: 'done', ok: false, message: (/timed out/i.test(raw) ? '脚本运行超过 ' + workerData.timeout_ms + 'ms 上限，已终止（不扣费）' : raw).slice(0, 500) });
  }
})();
`;

function isPrivateIp(ip: string): boolean {
  return isPrivateHostname(ip);
}

/** 白名单联网：https + 域名白名单 + DNS 私网拒绝 + IP 钉扎（防 rebinding） */
async function hostFetch(
  urlRaw: string,
  methodRaw: any,
  bodyRaw: any,
  domains: string[],
): Promise<{ status: number; text: string }> {
  const url = new URL(urlRaw);
  if (url.protocol !== 'https:') throw new Error('沙箱联网只允许 https');
  const host = url.hostname.toLowerCase();
  if (isPrivateHostname(host)) throw new Error('沙箱联网拒绝内网/本机地址');
  if (!domains.map((d) => d.toLowerCase()).includes(host)) {
    throw new Error(`域名 ${host} 不在插件声明的白名单内，已拒绝`);
  }
  const records = await lookup(host, { all: true }).catch(() => []);
  if (!records.length) throw new Error('域名无法解析，已拒绝');
  if (records.some((r) => isPrivateIp(r.address))) {
    throw new Error('域名解析指向内网（疑似 DNS rebinding），已拒绝');
  }
  const ip = records[0].address;
  const method = ['GET', 'POST', 'PUT', 'DELETE'].includes(String(methodRaw ?? 'GET').toUpperCase())
    ? String(methodRaw ?? 'GET').toUpperCase()
    : 'GET';
  const body = bodyRaw == null ? undefined : String(bodyRaw).slice(0, 64 * 1024);
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        host: ip,
        servername: host,
        port: url.port ? Number(url.port) : 443,
        path: `${url.pathname}${url.search}`,
        method,
        headers: {
          host: url.host,
          accept: 'application/json,text/plain',
          ...(body ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } : {}),
        },
        timeout: 8000,
        rejectUnauthorized: true,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (c: Buffer) => {
          size += c.length;
          if (size <= MAX_FETCH_BYTES) chunks.push(c);
        });
        res.on('end', () => {
          if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400) {
            reject(new Error('沙箱联网不跟随重定向（防跳白名单外）'));
            return;
          }
          resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8') });
        });
      },
    );
    req.on('timeout', () => req.destroy(new Error('沙箱联网超时')));
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

/** 文件范围强制：目标 realpath 必须落在用户勾选根目录内（防穿越/符号链接） */
function resolveScopedPath(roots: string[], target: string, forWrite: boolean): string {
  if (!roots.length) throw new Error('未勾选文件范围，脚本不能访问文件');
  const candidates = path.isAbsolute(target)
    ? [path.resolve(target)]
    : roots.map((r) => path.resolve(r, target));
  for (const candidate of candidates) {
    for (const root of roots) {
      const rootReal = (() => {
        try { return fs.realpathSync(root); } catch { return path.resolve(root); }
      })();
      // 写新文件时文件可能不存在：校验父目录 realpath
      let probe = candidate;
      if (forWrite && !fs.existsSync(candidate)) probe = path.dirname(candidate);
      let probeReal: string;
      try {
        probeReal = fs.realpathSync(probe);
      } catch {
        continue;
      }
      const rel = path.relative(rootReal, probeReal);
      if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) {
        return candidate;
      }
    }
  }
  throw new Error('文件路径不在用户勾选范围内，已拒绝');
}

export async function runPluginSandbox(opts: SandboxOptions): Promise<SandboxResult> {
  const started = Date.now();
  const logs: string[] = [];
  const concurrencyKey = `${opts.owner_type}:${opts.owner_user_id}:${opts.plugin_id}`;
  if (globalRunning >= MAX_GLOBAL_CONCURRENT || (perPluginRunning.get(concurrencyKey) ?? 0) >= MAX_PER_PLUGIN_CONCURRENT) {
    return {
      ok: false, code: 'sandbox_busy', message: '脚本并发已达上限，请稍后再试',
      credits_reserved: 0, duration_ms: 0, logs,
    };
  }
  globalRunning++;
  perPluginRunning.set(concurrencyKey, (perPluginRunning.get(concurrencyKey) ?? 0) + 1);

  let creditsReserved = 0;
  const declared = new Set(opts.declared_permissions);
  const requirePermission = (key: string, what: string) => {
    if (!declared.has(key)) {
      opts.on_violation('permission_not_declared', { permission: key, what });
      throw new Error(`插件未声明权限 ${key}，${what}已被拒绝（声明一致性）`);
    }
    if (opts.granted_permissions[key] !== true) {
      opts.on_violation('permission_not_granted', { permission: key, what });
      throw new Error(`权限 ${key} 未授权，${what}已被拒绝，请先在插件详情逐项开启`);
    }
  };

  const handleHostCall = async (call: SandboxHostCall): Promise<any> => {
    const { method, args } = call;
    switch (method) {
      case 'log': {
        const msg = String(args?.message ?? '').slice(0, 500);
        if (logs.length < 50) logs.push(msg);
        opts.on_log(msg);
        return null;
      }
      case 'fetch': {
        requirePermission('network.fetch', '联网');
        const res = await hostFetch(String(args?.url ?? ''), args?.method, args?.body, opts.network_domains);
        let data: any = res.text;
        try { data = JSON.parse(res.text); } catch { /* 文本原样 */ }
        return { status: res.status, data };
      }
      case 'file.read': {
        requirePermission('file.read_scoped', '读文件');
        const file = resolveScopedPath(opts.file_roots, String(args?.path ?? ''), false);
        const stat = fs.statSync(file);
        if (!stat.isFile() || stat.size > MAX_FILE_BYTES) throw new Error('文件不存在或超过 1MB 上限');
        return fs.readFileSync(file, 'utf8');
      }
      case 'file.write': {
        requirePermission('file.write_scoped', '写文件');
        const content = String(args?.content ?? '');
        if (Buffer.byteLength(content) > MAX_FILE_BYTES) throw new Error('写入内容超过 1MB 上限');
        const file = resolveScopedPath(opts.file_roots, String(args?.path ?? ''), true);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, content, 'utf8');
        return { written: Buffer.byteLength(content) };
      }
      case 'file.list': {
        requirePermission('file.read_scoped', '列文件');
        const dir = resolveScopedPath(opts.file_roots, String(args?.path ?? '.'), false);
        return fs.readdirSync(dir, { withFileTypes: true })
          .slice(0, 200)
          .map((e) => ({ name: e.name, is_directory: e.isDirectory() }));
      }
      case 'data.get':
      case 'data.set':
      case 'data.delete':
      case 'data.list': {
        requirePermission(method === 'data.get' || method === 'data.list' ? 'data.read' : 'data.write', '数据访问');
        if (!opts.data_categories.includes('plugin_data')) {
          opts.on_violation('data_category_not_declared', { category: 'plugin_data', method });
          throw new Error('插件未声明 plugin_data 数据类别，已拒绝');
        }
        // 跨 owner 尝试：脚本传 owner 覆盖一律拒绝记违规
        if (args && (args.owner_id != null || args.owner_user_id != null || args.owner_type != null)) {
          const claimed = String(args.owner_id ?? args.owner_user_id ?? '');
          if (claimed && claimed !== opts.owner_user_id) {
            opts.on_violation('cross_owner_data', { method });
            throw new Error('脚本只能访问本人数据，跨账号访问已拒绝');
          }
        }
        return opts.data_host(method, args);
      }
      case 'data.read': {
        requirePermission('data.read', '读系统数据');
        const category = String(args?.category ?? '');
        if (!opts.data_categories.includes(category)) {
          opts.on_violation('data_category_not_declared', { category });
          throw new Error(`插件未声明数据类别 ${category}，已拒绝`);
        }
        if (args && (args.owner_id != null || args.owner_user_id != null)) {
          const claimed = String(args.owner_id ?? args.owner_user_id ?? '');
          if (claimed && claimed !== opts.owner_user_id) {
            opts.on_violation('cross_owner_data', { method, category });
            throw new Error('脚本只能访问本人数据，跨账号访问已拒绝');
          }
        }
        return opts.data_host(method, args);
      }
      case 'credits.spend': {
        requirePermission('credits.spend', '消耗积分');
        const points = Math.floor(Number(args?.points));
        if (!Number.isFinite(points) || points <= 0) throw new Error('积分消耗必须为正整数');
        if (creditsReserved + points > opts.credits_cap_per_run) {
          opts.on_violation('credits_cap_per_run', { points, reserved: creditsReserved, cap: opts.credits_cap_per_run });
          throw new Error(`超过单次积分上限 ${opts.credits_cap_per_run}，已拒绝`);
        }
        if (opts.credits_used_today + creditsReserved + points > opts.credits_cap_per_day) {
          opts.on_violation('credits_cap_per_day', { points, cap: opts.credits_cap_per_day });
          throw new Error(`超过每日积分上限 ${opts.credits_cap_per_day}，已拒绝`);
        }
        const okReserve = await opts.credits_reserve(creditsReserved + points);
        if (!okReserve) throw new Error('积分余额不足，已拒绝（不调用不扣费）');
        creditsReserved += points;
        return { reserved: creditsReserved, cap_per_run: opts.credits_cap_per_run };
      }
      default:
        opts.on_violation('unknown_host_call', { method });
        throw new Error(`沙箱不支持的调用 ${method}`);
    }
  };

  try {
    const result = await new Promise<SandboxResult>((resolve) => {
      const worker = new Worker(WORKER_CODE, {
        eval: true,
        env: {},
        execArgv: [],
        resourceLimits: {
          maxOldGenerationSizeMb: Math.max(16, opts.memory_mb),
          maxYoungGenerationSizeMb: 16,
          stackSizeMb: 4,
        },
        workerData: {
          source: opts.source,
          input: opts.input ?? null,
          config: opts.config ?? {},
          timeout_ms: opts.timeout_ms,
        },
      });
      let settled = false;
      const finish = (r: SandboxResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        void worker.terminate().catch(() => {});
        resolve(r);
      };
      const timer = setTimeout(() => {
        opts.on_violation('sandbox_timeout', { timeout_ms: opts.timeout_ms });
        finish({
          ok: false, code: 'sandbox_timeout',
          message: `脚本运行超过 ${opts.timeout_ms}ms 上限，已终止（不扣费）`,
          credits_reserved: 0, duration_ms: Date.now() - started, logs,
        });
      }, opts.timeout_ms + 500);
      worker.on('message', (msg: any) => {
        if (msg?.type === 'host_call') {
          handleHostCall({ method: msg.method, args: msg.args })
            .then((value) => worker.postMessage({ type: 'host_result', id: msg.id, ok: true, value }))
            .catch((e: Error) => {
              try {
                worker.postMessage({ type: 'host_result', id: msg.id, ok: false, message: e.message });
              } catch { /* worker 已终止 */ }
            });
        } else if (msg?.type === 'done') {
          if (msg.ok) {
            const size = Buffer.byteLength(JSON.stringify(msg.output ?? null));
            if (size > MAX_OUTPUT_BYTES) {
              finish({
                ok: false, code: 'output_too_large', message: '脚本输出超过 256KB 上限',
                credits_reserved: 0, duration_ms: Date.now() - started, logs,
              });
              return;
            }
            finish({
              ok: true, output: msg.output, credits_reserved: creditsReserved,
              duration_ms: Date.now() - started, logs,
            });
          } else {
            finish({
              ok: false, code: 'script_error', message: String(msg.message ?? '脚本执行失败'),
              credits_reserved: 0, duration_ms: Date.now() - started, logs,
            });
          }
        }
      });
      worker.on('error', (e) => {
        finish({
          ok: false, code: 'sandbox_error',
          message: `沙箱异常终止：${String(e.message).slice(0, 200)}（不扣费）`,
          credits_reserved: 0, duration_ms: Date.now() - started, logs,
        });
      });
      worker.on('exit', (code) => {
        if (!settled && code !== 0) {
          finish({
            ok: false, code: 'sandbox_exit',
            message: `沙箱进程异常退出（code ${code}，可能超内存上限，不扣费）`,
            credits_reserved: 0, duration_ms: Date.now() - started, logs,
          });
        }
      });
    });
    return result;
  } finally {
    globalRunning--;
    const left = (perPluginRunning.get(concurrencyKey) ?? 1) - 1;
    if (left <= 0) perPluginRunning.delete(concurrencyKey);
    else perPluginRunning.set(concurrencyKey, left);
  }
}
