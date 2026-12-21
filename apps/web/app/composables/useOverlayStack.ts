/**
 * 全局 ESC 栈顶：Dialog / SideDrawer / 抽屉内详情视图共用。
 * 只有栈顶响应 Escape，避免一次 Esc 关掉多层（导入 Dialog 盖在管理抽屉上时尤其重要）。
 *
 * 老的 Dialog 与 SideDrawer 各自监听 keydown；这里只加一个「是不是我」的判定，
 * 不改变它们各自的关闭逻辑，也不影响命令面板等既有 z-index 约定。
 */
const stack: string[] = [];

export const pushOverlay = (id: string) => {
  const i = stack.indexOf(id);
  if (i >= 0) stack.splice(i, 1);
  stack.push(id);
};

export const removeOverlay = (id: string) => {
  const i = stack.indexOf(id);
  if (i >= 0) stack.splice(i, 1);
};

export const isTopOverlay = (id: string) => stack.length > 0 && stack[stack.length - 1] === id;
