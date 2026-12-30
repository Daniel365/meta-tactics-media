import type { RouterOptions } from 'vue-router';
import { createWebHistory } from 'vue-router';

export default {
  history: (base: string) => createWebHistory(base),
  // 后退/前进恢复原滚动位置（列表进详情再返回不跳回顶部刷新感）；新导航回顶。
  scrollBehavior: (_to: any, _from: any, savedPosition: any) => savedPosition ?? { top: 0 },
} as unknown as RouterOptions;
