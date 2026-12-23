import { randomUUID } from 'node:crypto';
import { parseJsonSafe, type DbLike } from './entitlements';

/**
 * meta-tactics-gateway 目录同步 + 内部成本对照（无 Nest 依赖，可单测）。
 *
 * 真实契约（网关侧本批同步实施）：
 * - GET /v1/models?kind=、GET /v1/voices、GET /v1/digital-humans
 *   鉴权沿用现有 gateway-proxy 方式：X-API-KEY 头（同时带 Authorization: Bearer，
 *   网关任一认即可）；响应 {items:[{id,kind,name,provider,capabilities,status,
 *   multiplier,cost_hint_fen}],version,generated_at}，ETag/If-None-Match 304；
 *   音色含 gender/age/language/preview_url，数字人含 preview_url/drive_mode/ratios。
 * - GET /v1/cost/internal?from=&to= 返回
 *   {items:[{date,asset_kind,asset_id,calls,cost_fen}],total_cost_fen,generated_at}。
 * 内部调用网关免费：cost_hint / internal 成本只做运营对照，不向用户收费。
 * 金额一律整数分；密钥只进请求头，永不落库/回参/日志。
 */

const uid = () => randomUUID().replace(/-/g, '');
const now = () => new Date().toISOString();

export function gatewayHeaders(apiKey: string, etag?: string | null): Record<string, string> {
  const headers: Record<string, string> = {
    'X-API-KEY': apiKey,
    Authorization: `Bearer ${apiKey}`,
    Accept: 'application/json',
  };
  if (etag) headers['If-None-Match'] = etag;
  return headers;
}

function addColumnIfMissing(db: DbLike, table: string, column: string, def: string) {
  try {
    const cols = db.all(`PRAGMA table_info(${table})`).map((c: any) => c.name);
    if (cols.length && !cols.includes(column)) {
      db.run(`ALTER TABLE ${table} ADD COLUMN ${column} ${def}`);
    }
  } catch { /* 表不存在时由 SCHEMA 建表兜底 */ }
}

/** 网关衔接补列/补表（老库迁移与单测共用；storage SCHEMA 同步声明） */
export function ensureGatewayTables(db: DbLike) {
  db.run(
    `CREATE TABLE IF NOT EXISTS gateway_sync_state (
       endpoint TEXT PRIMARY KEY, kind TEXT, etag TEXT, version TEXT,
       generated_at TEXT, last_checked_at TEXT, last_synced_at TEXT,
       last_status TEXT, last_error TEXT, item_count INTEGER DEFAULT 0)`,
  );
  addColumnIfMissing(db, 'gateway_assets', 'multiplier', 'REAL DEFAULT 1');
  addColumnIfMissing(db, 'gateway_assets', 'cost_hint_fen', 'INTEGER');
  addColumnIfMissing(db, 'gateway_assets', 'basic', 'INTEGER DEFAULT 0');
  addColumnIfMissing(db, 'gateway_assets', 'preview_url', 'TEXT');
  addColumnIfMissing(db, 'gateway_assets', 'meta_json', "TEXT DEFAULT '{}'");
  addColumnIfMissing(db, 'gateway_assets', 'stale_since', 'TEXT');
  addColumnIfMissing(db, 'gateway_scene_mappings', 'tier_coefficient', 'REAL');
}

export interface GatewaySyncResult {
  endpoint: string;
  kind: string;
  ok: boolean;
  count: number;
  not_modified?: boolean;
  stale_count?: number;
  version?: string | null;
  generated_at?: string | null;
  error?: string;
}

const ENDPOINTS: Array<{ path: string; kind: string }> = [
  { path: '/v1/models', kind: 'model' },
  { path: '/v1/voices', kind: 'voice' },
  { path: '/v1/digital-humans', kind: 'digital_human' },
];

type FetchFn = (url: string, init?: any) => Promise<any>;

async function fetchWithTimeout(fetchFn: FetchFn, url: string, init: any, timeoutMs: number) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchFn(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function isBasicItem(item: any): boolean {
  const caps = item?.capabilities ?? {};
  return (
    item?.basic === true || item?.basic === 1 ||
    item?.tier === 'basic' || caps?.tier === 'basic' || caps?.basic === true
  );
}

/**
 * 同步网关目录：ETag 增量（存 etag，304 不更新、不标 stale）、
 * 目录消失资产标 stale 不删（场景映射可能还引用）、
 * multiplier/cost_hint_fen/basic/preview/meta 落 gateway_assets。
 * 单端点失败只记在 results，不拖垮其余端点。
 */
export async function syncGatewayCatalog(
  db: DbLike,
  input: { baseUrl: string; apiKey: string; fetchFn?: FetchFn; timeoutMs?: number },
): Promise<{ ok: boolean; synced: number; results: GatewaySyncResult[] }> {
  ensureGatewayTables(db);
  const baseUrl = String(input.baseUrl ?? '').trim().replace(/\/+$/, '');
  const fetchFn: FetchFn = input.fetchFn ?? ((url, init) => fetch(url, init));
  const timeoutMs = input.timeoutMs ?? 8000;
  const results: GatewaySyncResult[] = [];
  let synced = 0;

  for (const ep of ENDPOINTS) {
    const state = db.get('SELECT * FROM gateway_sync_state WHERE endpoint=?', ep.path);
    try {
      const resp = await fetchWithTimeout(
        fetchFn,
        `${baseUrl}${ep.path}`,
        { headers: gatewayHeaders(input.apiKey, state?.etag) },
        timeoutMs,
      );
      if (resp.status === 304) {
        db.run(
          `INSERT INTO gateway_sync_state (endpoint,kind,etag,version,generated_at,last_checked_at,last_synced_at,last_status,last_error,item_count)
           VALUES (?,?,?,?,?,?,?,'not_modified',NULL,?)
           ON CONFLICT(endpoint) DO UPDATE SET last_checked_at=excluded.last_checked_at,
             last_status='not_modified', last_error=NULL`,
          ep.path, ep.kind, state?.etag ?? null, state?.version ?? null,
          state?.generated_at ?? null, now(), state?.last_synced_at ?? null,
          state?.item_count ?? 0,
        );
        results.push({
          endpoint: ep.path, kind: ep.kind, ok: true,
          count: state?.item_count ?? 0, not_modified: true,
          version: state?.version ?? null, generated_at: state?.generated_at ?? null,
        });
        continue;
      }
      if (!resp.ok) {
        const text = typeof resp.text === 'function' ? await resp.text().catch(() => '') : '';
        throw new Error(`HTTP ${resp.status} ${String(text).slice(0, 200)}`);
      }
      const payload: any = await resp.json();
      const list: any[] = Array.isArray(payload)
        ? payload
        : Array.isArray(payload?.items)
          ? payload.items
          : (['data', 'models', 'voices', 'digital_humans', 'digitalHumans']
              .map((k) => payload?.[k])
              .find((v) => Array.isArray(v)) ?? []);
      const etag =
        typeof resp.headers?.get === 'function' ? resp.headers.get('etag') : resp.headers?.etag ?? null;
      const ts = now();
      const seen: string[] = [];
      let staleCount = 0;
      const runTx = () => {
        for (const item of list) {
          const externalId = String(item?.id ?? item?.external_id ?? item?.key ?? '').trim();
          if (!externalId) continue;
          seen.push(externalId);
          const caps = { ...(item?.capabilities ?? {}) };
          if (item?.tier && !caps.tier) caps.tier = item.tier;
          const basic = isBasicItem(item);
          if (basic && !caps.tier) caps.tier = 'basic';
          const meta: Record<string, any> = {};
          for (const k of ['gender', 'age', 'language', 'preview_url', 'drive_mode', 'ratios',
            'provider_slug', 'provider_name', 'origin', 'capability', 'model_ref']) {
            if (item?.[k] !== undefined) meta[k] = item[k];
          }
          // 老网关只在 capabilities 里带 gender（顶层缺失）：兜底进 meta，男/女筛选不依赖网关版本
          if (!meta.gender && caps.gender) meta.gender = caps.gender;
          // 结构化供应商字段：顶层优先，老网关在 capabilities 里带也兜底进 meta
          for (const k of ['provider_slug', 'provider_name', 'origin', 'capability', 'model_ref']) {
            if (meta[k] === undefined && caps[k] !== undefined) meta[k] = caps[k];
          }
          const multiplier = Number(item?.multiplier);
          const costHint = Number(item?.cost_hint_fen);
          const status = String(item?.status ?? 'active').trim() || 'active';
          db.run(
            `INSERT INTO gateway_assets
               (id,kind,external_id,name,provider,capabilities_json,status,synced_at,
                multiplier,cost_hint_fen,basic,preview_url,meta_json,stale_since)
             VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,NULL)
             ON CONFLICT(kind,external_id) DO UPDATE SET
               name=excluded.name, provider=excluded.provider,
               capabilities_json=excluded.capabilities_json,
               status=excluded.status, synced_at=excluded.synced_at,
               multiplier=excluded.multiplier, cost_hint_fen=excluded.cost_hint_fen,
               basic=excluded.basic, preview_url=excluded.preview_url,
               meta_json=excluded.meta_json, stale_since=NULL`,
            uid(), ep.kind, externalId,
            String(item?.name ?? item?.label ?? item?.title ?? externalId),
            item?.provider ?? item?.owner ?? item?.owned_by ?? null,
            JSON.stringify(caps), status, ts,
            Number.isFinite(multiplier) && multiplier > 0 ? multiplier : 1,
            Number.isFinite(costHint) ? Math.round(costHint) : null,
            basic ? 1 : 0,
            // preview_url 顶层优先，capabilities 里有也认——网关两种放法都落列，
            // platformList 读列即可，不用每次再解析 caps 兜底
            item?.preview_url ?? caps.preview_url ?? null,
            JSON.stringify(meta),
          );
        }
        // 目录消失的同类资产标 stale（不删）；空目录同样生效（304/失败不走到这里）
        const staleSql = seen.length
          ? `UPDATE gateway_assets SET status='stale', stale_since=?
             WHERE kind=? AND status<>'stale' AND external_id NOT IN (${seen.map(() => '?').join(',')})`
          : `UPDATE gateway_assets SET status='stale', stale_since=?
             WHERE kind=? AND status<>'stale'`;
        const r = db.run(staleSql, ts, ep.kind, ...seen);
        staleCount = Number(r?.changes ?? 0);
      };
      if (db.tx) db.tx(runTx);
      else runTx();
      db.run(
        `INSERT INTO gateway_sync_state (endpoint,kind,etag,version,generated_at,last_checked_at,last_synced_at,last_status,last_error,item_count)
         VALUES (?,?,?,?,?,?,?,'synced',NULL,?)
         ON CONFLICT(endpoint) DO UPDATE SET etag=excluded.etag, version=excluded.version,
           generated_at=excluded.generated_at, last_checked_at=excluded.last_checked_at,
           last_synced_at=excluded.last_synced_at, last_status='synced',
           last_error=NULL, item_count=excluded.item_count`,
        ep.path, ep.kind, etag ?? state?.etag ?? null,
        payload?.version !== undefined ? String(payload.version) : state?.version ?? null,
        payload?.generated_at ?? null, ts, ts, seen.length,
      );
      synced += seen.length;
      results.push({
        endpoint: ep.path, kind: ep.kind, ok: true, count: seen.length,
        stale_count: staleCount,
        version: payload?.version !== undefined ? String(payload.version) : null,
        generated_at: payload?.generated_at ?? null,
      });
    } catch (e: any) {
      const message = e?.name === 'AbortError' ? `请求超时（${Math.round(timeoutMs / 1000)}s）` : String(e?.message ?? e);
      try {
        db.run(
          `INSERT INTO gateway_sync_state (endpoint,kind,etag,last_checked_at,last_status,last_error,item_count)
           VALUES (?,?,?,?,'error',?,?)
           ON CONFLICT(endpoint) DO UPDATE SET last_checked_at=excluded.last_checked_at,
             last_status='error', last_error=excluded.last_error`,
          ep.path, ep.kind, state?.etag ?? null, now(), message.slice(0, 300), state?.item_count ?? 0,
        );
      } catch { /* 状态落库失败不掩盖原始错误 */ }
      results.push({ endpoint: ep.path, kind: ep.kind, ok: false, count: 0, error: message });
    }
  }
  return { ok: results.some((r) => r.ok), synced, results };
}

/* ------------------------------ 内部成本对照 ------------------------------ */

export interface InternalCostItem {
  date: string;
  asset_kind: string;
  asset_id: string;
  calls: number;
  cost_fen: number;
}

export async function fetchInternalCost(
  input: { baseUrl: string; apiKey: string; from: string; to: string; fetchFn?: FetchFn; timeoutMs?: number },
): Promise<{ items: InternalCostItem[]; total_cost_fen: number; generated_at: string | null }> {
  const baseUrl = String(input.baseUrl ?? '').trim().replace(/\/+$/, '');
  const fetchFn: FetchFn = input.fetchFn ?? ((url, init) => fetch(url, init));
  const qs = new URLSearchParams({ from: input.from, to: input.to });
  const resp = await fetchWithTimeout(
    fetchFn,
    `${baseUrl}/v1/cost/internal?${qs.toString()}`,
    { headers: gatewayHeaders(input.apiKey) },
    input.timeoutMs ?? 8000,
  );
  if (!resp.ok) {
    const text = typeof resp.text === 'function' ? await resp.text().catch(() => '') : '';
    throw new Error(`HTTP ${resp.status} ${String(text).slice(0, 200)}`);
  }
  const payload: any = await resp.json();
  const items: InternalCostItem[] = (Array.isArray(payload?.items) ? payload.items : []).map((i: any) => ({
    date: String(i?.date ?? '').slice(0, 10),
    asset_kind: String(i?.asset_kind ?? i?.kind ?? 'unknown'),
    asset_id: String(i?.asset_id ?? i?.id ?? ''),
    calls: Math.max(0, Math.floor(Number(i?.calls ?? 0)) || 0),
    cost_fen: Math.round(Number(i?.cost_fen ?? 0)) || 0,
  })).filter((i: InternalCostItem) => i.date);
  const total = Number(payload?.total_cost_fen);
  return {
    items,
    total_cost_fen: Number.isFinite(total) ? Math.round(total) : items.reduce((s, i) => s + i.cost_fen, 0),
    generated_at: payload?.generated_at ?? null,
  };
}

function eachDate(from: string, to: string): string[] {
  const out: string[] = [];
  const start = new Date(`${from}T00:00:00Z`);
  const end = new Date(`${to}T00:00:00Z`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start > end) return out;
  for (let d = new Date(start); d <= end && out.length < 366; d.setUTCDate(d.getUTCDate() + 1)) {
    out.push(d.toISOString().slice(0, 10));
  }
  return out;
}

/**
 * 收入（本项目订单 paid 净额，整数分）vs 网关 internal 成本按日对照。
 * costItems 为 null 表示网关未配置/拉取失败：成本列回 null 而非 0，不误导毛利。
 */
export function mergeCostRevenue(
  revenueRows: Array<{ date: string; revenue_fen: number; orders?: number }>,
  costItems: InternalCostItem[] | null,
  from: string,
  to: string,
) {
  const revenueByDate = new Map(revenueRows.map((r) => [String(r.date).slice(0, 10), r]));
  const costByDate = new Map<string, { cost_fen: number; calls: number }>();
  const byKind = new Map<string, { asset_kind: string; calls: number; cost_fen: number }>();
  if (costItems) {
    for (const i of costItems) {
      const d = costByDate.get(i.date) ?? { cost_fen: 0, calls: 0 };
      d.cost_fen += i.cost_fen;
      d.calls += i.calls;
      costByDate.set(i.date, d);
      const k = byKind.get(i.asset_kind) ?? { asset_kind: i.asset_kind, calls: 0, cost_fen: 0 };
      k.calls += i.calls;
      k.cost_fen += i.cost_fen;
      byKind.set(i.asset_kind, k);
    }
  }
  const days = eachDate(from, to).map((date) => {
    const revenueFen = Math.round(Number(revenueByDate.get(date)?.revenue_fen ?? 0));
    const costFen = costItems ? (costByDate.get(date)?.cost_fen ?? 0) : null;
    return {
      date,
      revenue_fen: revenueFen,
      orders: Number(revenueByDate.get(date)?.orders ?? 0),
      cost_fen: costFen,
      calls: costItems ? (costByDate.get(date)?.calls ?? 0) : null,
      gross_profit_fen: costFen === null ? null : revenueFen - costFen,
      cost_ratio: costFen === null || revenueFen <= 0 ? null : Number((costFen / revenueFen).toFixed(4)),
    };
  });
  const totalRevenue = days.reduce((s, d) => s + d.revenue_fen, 0);
  const totalCost = costItems ? days.reduce((s, d) => s + (d.cost_fen ?? 0), 0) : null;
  return {
    from,
    to,
    days,
    totals: {
      revenue_fen: totalRevenue,
      orders: days.reduce((s, d) => s + d.orders, 0),
      cost_fen: totalCost,
      calls: costItems ? days.reduce((s, d) => s + (d.calls ?? 0), 0) : null,
      gross_profit_fen: totalCost === null ? null : totalRevenue - totalCost,
      cost_ratio:
        totalCost === null || totalRevenue <= 0 ? null : Number((totalCost / totalRevenue).toFixed(4)),
    },
    by_asset_kind: [...byKind.values()].sort((a, b) => b.cost_fen - a.cost_fen),
  };
}

export { parseJsonSafe };
