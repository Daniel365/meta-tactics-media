/**
 * 侧栏一级分组折叠状态
 *
 * 只存「显式关掉的组」：Record<node.key, 是否展开>，默认全部展开。
 * 读写照 useTheme 的模式：useState 持有内存态，localStorage 负责持久化，两端都 try/catch 包住。
 */
const STORAGE_KEY = 'metadream-nav-open';

export const useNavState = () => {
  const openMap = useState<Record<string, boolean>>('nav-open', () => ({}));

  const persist = () => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(openMap.value));
    } catch {
      /* private mode */
    }
  };

  /** 资源/账户组默认折叠二级，其余默认展开；用户显式展开/折叠后记住 */
  const DEFAULT_CLOSED = new Set(['resources', 'studio']);
  const isOpen = (key: string) =>
    key in openMap.value ? openMap.value[key] !== false : !DEFAULT_CLOSED.has(key);

  const setOpen = (key: string, next: boolean) => {
    openMap.value = { ...openMap.value, [key]: next };
    persist();
  };

  const toggle = (key: string) => setOpen(key, !isOpen(key));

  const load = () => {
    if (typeof window === 'undefined') return;
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        openMap.value = { ...openMap.value, ...(parsed as Record<string, boolean>) };
      }
    } catch {
      /* 坏数据当没有，保持默认展开 */
    }
  };

  return { openMap, isOpen, setOpen, toggle, load };
};
