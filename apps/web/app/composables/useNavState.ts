/**
 * 侧栏一级分组折叠状态
 *
 * 每次进入页面默认全部展开；用户可在本次会话内手动折叠，
 * 但折叠状态不持久化，刷新或重新进入后恢复默认展开。
 */
const LEGACY_STORAGE_KEY = 'metadream-nav-open';

export const useNavState = () => {
  const openMap = useState<Record<string, boolean>>('nav-open', () => ({}));

  /** 默认展开：没有记录（或不是 false）就当作展开 */
  const isOpen = (key: string) => openMap.value[key] !== false;

  const setOpen = (key: string, next: boolean) => {
    openMap.value = { ...openMap.value, [key]: next };
  };

  const toggle = (key: string) => setOpen(key, !isOpen(key));

  /** 清掉旧版本保存的折叠状态，确保升级后也默认展开 */
  const load = () => {
    openMap.value = {};
    try {
      localStorage.removeItem(LEGACY_STORAGE_KEY);
    } catch {
      /* private mode */
    }
  };

  return { openMap, isOpen, setOpen, toggle, load };
};
