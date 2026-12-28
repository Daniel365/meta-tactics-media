import { defineStore } from 'pinia';
import { io, type Socket } from 'socket.io-client';

/**
 * 实时连接 store（Pinia 响应式状态，避开神泉非响应式快照缺陷）。
 * - cookie metadream_sid 鉴权（withCredentials），不带 token、不进 localStorage；
 * - App 层 watch 登录态启停，登出/被踢断开；
 * - 重连无限次 1s→5s 退避+抖动；鉴权失败停重试并跳登录，网络错误继续重试；
 * - 重连成功触发补拉回调（进行中任务/未读/账号），事件经 typed emitter 分发，
 *   组件订阅后在卸载时清理。
 */
export type RealtimeStatus = 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'disconnected' | 'unauthorized';

type Handler = (payload: any) => void;

let socket: Socket | null = null;
const handlers = new Map<string, Set<Handler>>();
const resyncHandlers = new Set<() => void>();

/**
 * Socket 连接地址：本机前台 3100 直连 API 3101（PORTS.md +0/+1）。
 * 此前相对地址靠 nitro devProxy 转发，生产构建（.output）无 devProxy、
 * routeRules 又没代理 /socket.io，ws://localhost:3100 握手拿到 SPA HTML 而无限重连。
 * 非本机部署走同源相对地址，由反代/routeRules 代理到 API。
 */
export function socketUrl(namespace: string): string {
  if (typeof window !== 'undefined') {
    const { hostname, port } = window.location;
    if ((hostname === 'localhost' || hostname === '127.0.0.1') && port === '3100') {
      return `http://${hostname}:3101${namespace}`;
    }
  }
  return namespace;
}

function dispatch(event: string, payload: any) {
  for (const fn of handlers.get(event) ?? []) {
    try { fn(payload); } catch { /* 单个订阅者异常不拖垮分发 */ }
  }
}

export const useRealtimeStore = defineStore('realtime', {
  state: () => ({
    status: 'idle' as RealtimeStatus,
    unread: 0,
    sessionExpiresAt: '' as string,
    runningJobs: [] as any[],
    lastEventAt: '' as string,
  }),
  getters: {
    connected: (s) => s.status === 'connected',
    statusLabel: (s) =>
      ({ idle: '未连接', connecting: '连接中', connected: '已连接', reconnecting: '重连中', disconnected: '已断开', unauthorized: '登录已失效' })[s.status],
  },
  actions: {
    /** 订阅事件，返回取消订阅函数（组件 onUnmounted 调用） */
    on(event: string, fn: Handler): () => void {
      if (!handlers.has(event)) handlers.set(event, new Set());
      handlers.get(event)!.add(fn);
      return () => handlers.get(event)?.delete(fn);
    },
    /** 重连补拉注册：断线重连成功后统一调用 */
    onResync(fn: () => void): () => void {
      resyncHandlers.add(fn);
      return () => resyncHandlers.delete(fn);
    },
    start() {
      if (import.meta.server || socket) return;
      this.status = 'connecting';
      socket = io(socketUrl('/user'), {
        path: '/socket.io',
        withCredentials: true,
        transports: ['websocket', 'polling'],
        reconnection: true,
        reconnectionAttempts: Infinity,
        reconnectionDelay: 1000,
        reconnectionDelayMax: 5000,
        randomizationFactor: 0.5,
      });
      let firstConnect = true;
      socket.on('connect', () => {
        this.status = 'connected';
        if (!firstConnect) {
          // 重连补拉：漏推的任务/未读/账号状态以 HTTP 为准重新对齐
          for (const fn of resyncHandlers) { try { fn(); } catch { /* 忽略 */ } }
          dispatch('realtime:resync', {});
        }
        firstConnect = false;
      });
      socket.on('disconnect', (reason: string) => {
        if (this.status !== 'unauthorized') {
          this.status = reason === 'io server disconnect' ? 'disconnected' : 'reconnecting';
        }
      });
      socket.on('connect_error', (err: Error) => {
        const msg = String(err?.message ?? '');
        if (msg.includes('unauthorized') || msg.includes('must_change_password')) {
          // 鉴权失败：停重试，跳登录（不无限重连刷握手）
          this.status = 'unauthorized';
          this.stop();
          if (typeof window !== 'undefined' && !window.location.pathname.startsWith('/login')) {
            window.location.href = `/login?redirect=${encodeURIComponent(window.location.pathname)}`;
          }
        } else {
          this.status = 'reconnecting';
        }
      });
      const forward = (event: string) => socket!.on(event, (payload: any) => {
        this.lastEventAt = new Date().toISOString();
        if (event === 'notification:unread') this.unread = Number(payload?.count ?? 0);
        if (event === 'auth:session:extended') this.sessionExpiresAt = String(payload?.expiresAt ?? '');
        if (event === 'job:snapshot') this.runningJobs = payload?.jobs ?? [];
        if (event === 'auth:session:revoked') {
          this.status = 'unauthorized';
          const reason = String(payload?.reason ?? '');
          const text = reason === 'banned' ? '账号已被封禁，请联系管理员'
            : reason === 'disabled' ? '账号已被禁用，请联系管理员'
            : reason === 'admin_kick' ? '已被管理员踢下线'
            : reason === 'password_reset' ? '密码已重置，请重新登录'
            : '登录已失效，请重新登录';
          try { notify(text); } catch { /* notify 未就绪时忽略 */ }
          this.stop();
          if (typeof window !== 'undefined') window.location.href = '/login';
          return;
        }
        dispatch(event, payload);
      });
      for (const event of [
        'job:updated', 'job:snapshot', 'pipeline:updated', 'order:updated', 'payment.order_updated',
        'account:updated', 'notification:new', 'notification:unread',
        'catalog:updated', 'auth:session:extended', 'auth:session:revoked', 'agent:step', 'assistant:event',
      ]) forward(event);
    },
    stop() {
      if (socket) { socket.removeAllListeners(); socket.disconnect(); socket = null; }
      if (this.status !== 'unauthorized') this.status = 'idle';
    },
    switchWorkspace(workspaceId: string) {
      socket?.emit('workspace:switch', { workspaceId });
    },
  },
});

/** 扫码票据匿名监听：只 watch 一次性票据状态，确认后回调（桌面端兑换会话） */
export function watchTicket(ticket: string, onStatus: (status: string) => void): () => void {
  const s = io(socketUrl('/ticket'), {
    path: '/socket.io', withCredentials: true,
    transports: ['websocket', 'polling'], reconnectionAttempts: 5,
  });
  s.on('connect', () => s.emit('ticket:watch', { ticket }));
  s.on('ticket:status', (p: any) => { if (p?.ticket === ticket) onStatus(String(p.status ?? '')); });
  return () => { s.removeAllListeners(); s.disconnect(); };
}
