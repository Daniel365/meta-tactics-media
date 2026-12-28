import { defineStore } from 'pinia'
import { io, type Socket } from 'socket.io-client'

/**
 * 管理端实时连接 store（Pinia）：cookie metadream_admin_sid 鉴权连 /admin namespace。
 * App 层 watch 登录态启停；被踢/改密撤销即跳登录；重连成功触发补拉。
 */
export type RealtimeStatus = 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'disconnected' | 'unauthorized'

type Handler = (payload: any) => void
let socket: Socket | null = null
const handlers = new Map<string, Set<Handler>>()
const resyncHandlers = new Set<() => void>()

/** 本机后台 3102 直连 API 3101：生产构建无 devProxy，相对地址握手会拿到 SPA HTML 无限重连（与前台同口径） */
function socketUrl(namespace: string): string {
  if (typeof window !== 'undefined') {
    const { hostname, port } = window.location
    if ((hostname === 'localhost' || hostname === '127.0.0.1') && port === '3102') {
      return `http://${hostname}:3101${namespace}`
    }
  }
  return namespace
}

function dispatch(event: string, payload: any) {
  for (const fn of handlers.get(event) ?? []) {
    try { fn(payload) } catch { /* 单个订阅者异常不拖垮分发 */ }
  }
}

export const useRealtimeStore = defineStore('admin-realtime', {
  state: () => ({
    status: 'idle' as RealtimeStatus,
    unread: 0,
    sessionExpiresAt: '' as string,
    lastEventAt: '' as string,
  }),
  getters: {
    connected: (s) => s.status === 'connected',
    statusLabel: (s) =>
      ({ idle: '未连接', connecting: '连接中', connected: '已连接', reconnecting: '重连中', disconnected: '已断开', unauthorized: '登录已失效' })[s.status],
  },
  actions: {
    on(event: string, fn: Handler): () => void {
      if (!handlers.has(event)) handlers.set(event, new Set())
      handlers.get(event)!.add(fn)
      return () => handlers.get(event)?.delete(fn)
    },
    onResync(fn: () => void): () => void {
      resyncHandlers.add(fn)
      return () => resyncHandlers.delete(fn)
    },
    start() {
      if (import.meta.server || socket) return
      this.status = 'connecting'
      socket = io(socketUrl('/admin'), {
        path: '/socket.io',
        withCredentials: true,
        transports: ['websocket', 'polling'],
        reconnection: true,
        reconnectionAttempts: Infinity,
        reconnectionDelay: 1000,
        reconnectionDelayMax: 5000,
        randomizationFactor: 0.5,
      })
      let firstConnect = true
      socket.on('connect', () => {
        this.status = 'connected'
        if (!firstConnect) {
          for (const fn of resyncHandlers) { try { fn() } catch { /* 忽略 */ } }
          dispatch('realtime:resync', {})
        }
        firstConnect = false
      })
      socket.on('disconnect', (reason: string) => {
        if (this.status !== 'unauthorized') {
          this.status = reason === 'io server disconnect' ? 'disconnected' : 'reconnecting'
        }
      })
      socket.on('connect_error', (err: Error) => {
        const msg = String(err?.message ?? '')
        if (msg.includes('unauthorized')) {
          this.status = 'unauthorized'
          this.stop()
          if (typeof window !== 'undefined' && !window.location.pathname.startsWith('/login')) {
            window.location.href = '/login'
          }
        } else if (msg.includes('must_change_password')) {
          // 初始密码未改：不建连，留在改密流程，不跳登录死循环
          this.status = 'unauthorized'
          this.stop()
        } else {
          this.status = 'reconnecting'
        }
      })
      const forward = (event: string) => socket!.on(event, (payload: any) => {
        this.lastEventAt = new Date().toISOString()
        if (event === 'notification:unread') this.unread = Number(payload?.count ?? 0)
        if (event === 'auth:session:extended') this.sessionExpiresAt = String(payload?.expiresAt ?? '')
        if (event === 'auth:session:revoked') {
          this.status = 'unauthorized'
          this.stop()
          if (typeof window !== 'undefined') window.location.href = '/login'
          return
        }
        dispatch(event, payload)
      })
      for (const event of [
        'job:updated', 'order:updated', 'notification:new', 'notification:unread',
        'catalog:updated', 'risk:signal', 'scheduler:task', 'presence:changed',
        'auth:session:extended', 'auth:session:revoked', 'assistant:event',
      ]) forward(event)
    },
    stop() {
      if (socket) { socket.removeAllListeners(); socket.disconnect(); socket = null }
      if (this.status !== 'unauthorized') this.status = 'idle'
    },
  },
})
