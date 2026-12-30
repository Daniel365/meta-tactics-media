/**
 * 插件启停/授权服务端强制点（插件中心 P0，规范 §4.3/§12.5）。
 *
 * 调用方（本地桥接 chat、MultiPost 发布、引擎 attach）现读现判，不信前端开关：
 * - 无安装记录（plugin_user_state 无行）= 未安装，拒绝并指引去插件中心安装启用；
 *   存量用户已在迁移 plugin_center_p0_v1 回填保现状，不受收紧影响。
 * - enabled=0 拒绝；permissions_json 里显式 false 的权限拒绝（缺省视为已授权，
 *   与安装时权限清单确认口径一致，撤销才落 false）。
 * - 无 owner 上下文（平台级模型行 owner 为空）查全局 plugins 表开关，兼容旧全局语义。
 *
 * 纯函数 + 最小 db 接口（StorageService.get），不引 Nest，避免模块环。
 */
export interface PluginGateDb {
  get<T = any>(sql: string, ...params: any[]): T | undefined;
}

export interface PluginGateResult {
  ok: boolean;
  /** not_installed / not_enabled / permission_denied / ready */
  state: 'not_installed' | 'not_enabled' | 'permission_denied' | 'ready';
  /** 拒绝时的一句人话（明示去哪开），通过时为空 */
  message: string;
}

const PLUGIN_LABELS: Record<string, string> = {
  'local-agent-bridge': '本地 Agent 桥',
  'multipost-publisher': '浏览器一键发布',
};

export function checkPluginGate(
  db: PluginGateDb,
  ownerType: string,
  ownerUserId: string,
  pluginId: string,
  permissionKey?: string,
): PluginGateResult {
  const label = PLUGIN_LABELS[pluginId] ?? pluginId;
  try {
    if (!ownerUserId) {
      // 平台级/全局上下文：查全局开关（旧语义），无行视为未停用不拦截系统通道
      const row = db.get<any>('SELECT enabled FROM plugins WHERE id=?', pluginId);
      if (row && !row.enabled) {
        return { ok: false, state: 'not_enabled', message: `「${label}」已被停用，请先在插件中心启用` };
      }
      return { ok: true, state: 'ready', message: '' };
    }
    const row = db.get<any>(
      'SELECT enabled, permissions_json FROM plugin_user_state WHERE owner_type=? AND owner_user_id=? AND plugin_id=?',
      ownerType || 'user',
      ownerUserId,
      pluginId,
    );
    if (!row) {
      return {
        ok: false,
        state: 'not_installed',
        message: `「${label}」尚未安装启用，请先到插件中心安装并启用后再用`,
      };
    }
    if (!row.enabled) {
      return { ok: false, state: 'not_enabled', message: `「${label}」已停用，请先在插件中心启用` };
    }
    if (permissionKey) {
      let perms: Record<string, any> = {};
      try {
        perms = JSON.parse(row.permissions_json || '{}');
      } catch {
        perms = {};
      }
      if (perms[permissionKey] === false) {
        return {
          ok: false,
          state: 'permission_denied',
          message: `「${label}」的对应授权已关闭，请先在插件中心详情重新开启授权`,
        };
      }
    }
    return { ok: true, state: 'ready', message: '' };
  } catch {
    // 表未就绪（极早期启动）不拖垮调用方；正常运行期表必存在
    return { ok: true, state: 'ready', message: '' };
  }
}
