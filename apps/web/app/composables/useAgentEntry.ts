import type { AgentTab } from '~/stores/agent';

/**
 * 我的 Agent 唯一入口：侧栏置顶、顶栏、dock、⌘K、命令面板、铃铛
 * 全部打开同一常驻面同一状态（/agent?tab=…，store 单例）。
 */
export function openAgent(tab: AgentTab = 'chat', taskId = '') {
  const query: Record<string, string> = { tab };
  if (taskId) query.task = taskId;
  return navigateTo({ path: '/agent', query });
}

export function useAgentEntry() {
  return { openAgent };
}
