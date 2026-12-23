/**
 * 数字人档案。与后端 apps/api/src/digital-human 一一对应：
 *   GET    /digital-humans?workspace_id=   档案清单（全局 + 该工作台私有）
 *   GET    /digital-humans/drivers         驱动清单 + 实时可用性
 *   GET    /digital-humans/default         默认形象解析结果（workspace | global | none）
 *   PUT    /digital-humans/default         设工作台默认形象
 *   POST   /digital-humans                 新增（带形象图 base64）
 *   PUT    /digital-humans/:id             改
 *   DELETE /digital-humans/:id             删
 *
 * 与 useTtsVoices 同构：资源这一栏的三种可复用素材（音色 / 模型 / 数字人）
 * 是同一套心智——全局 + 工作台私有、有默认链、被任务引用时不能删。
 */

export interface DigitalHuman {
  id: string;
  workspace_id: string;
  name: string;
  gender: string;
  description: string;
  image_name?: string;
  image_url?: string;
  /** 样片试看视频（网关供给时透传），无则试看走形象图动效 */
  sample_video_url?: string;
  image_w: number;
  image_h: number;
  voice_key: string;
  driver: string;
  driver_available: boolean;
  driver_reason: string;
  consent: boolean;
  consent_note: string;
  consent_at: string;
  enabled: boolean;
  is_default: boolean;
  sort_order: number;
  source: string;
  created_at: string;
  updated_at: string;
}

/** 平台数字人：网关供给，只读展示，驱动/可用状态由平台维护 */
export interface PlatformDigitalHuman {
  id: string;
  external_id: string;
  name: string;
  provider: string;
  source: 'gateway';
  status: string;
  available: boolean;
  basic: boolean;
  preview_url: string;
  image_url?: string;
  sample_video_url?: string;
  sample_url?: string;
  video_url?: string;
  driver?: string;
  driver_available?: boolean;
  driver_reason?: string;
  gender: string;
  description: string;
  ratios: string[];
  drive_mode: string;
  note: string;
  synced_at: string;
}

export interface DigitalHumanDriverInfo {
  key: string;
  label: string;
  summary: string;
  available: boolean;
  reason: string;
}

export interface DigitalHumanDefault {
  id: string;
  name: string;
  source: 'workspace' | 'global' | 'none';
}

/** 性别筛选（用户端数字人页与成片页共用）：全部 / 男 / 女，未标注只在「全部」出现 */
export const GENDER_FILTER_OPTIONS = [
  { key: 'all', label: '全部' },
  { key: 'male', label: '男' },
  { key: 'female', label: '女' },
] as const;
export type GenderFilter = (typeof GENDER_FILTER_OPTIONS)[number]['key'];

/** gender 归一化：种子/表单存 female|male，容忍 f/m/女/男 等写法，其余视为未标注 */
export const normalizeGender = (gender: string | null | undefined): 'female' | 'male' | '' => {
  const g = String(gender ?? '').trim().toLowerCase();
  if (g === 'female' || g === 'f' || g === '女') return 'female';
  if (g === 'male' || g === 'm' || g === '男') return 'male';
  return '';
};

export const matchesGenderFilter = (gender: string | null | undefined, filter: GenderFilter): boolean =>
  filter === 'all' || normalizeGender(gender) === filter;

export const AVATAR_DEFAULT_SOURCE_LABEL: Record<DigitalHumanDefault['source'], string> = {
  workspace: '本工作台默认',
  global: '全局默认',
  none: '未设置',
};

/** 形象图上限与后端 AVATAR_IMAGE_MAX_BYTES 一致 */
export const AVATAR_IMAGE_MAX_BYTES = 5 * 1024 * 1024;

export const useDigitalHumans = () => {
  const api = useApi();

  const avatars = ref<DigitalHuman[]>([]);
  const platformAvatars = ref<PlatformDigitalHuman[]>([]);
  const drivers = ref<DigitalHumanDriverInfo[]>([]);
  const defaultAvatar = ref<DigitalHumanDefault>({ id: '', name: '', source: 'none' });
  const loading = ref(false);
  const error = ref('');

  /** 记住当前工作台，写操作后回刷才不会掉回全局视角 */
  const currentWs = ref('');

  const load = async (workspaceId = currentWs.value) => {
    currentWs.value = workspaceId ?? '';
    loading.value = true;
    error.value = '';
    const qs = workspaceId ? `?workspace_id=${encodeURIComponent(workspaceId)}` : '';
    try {
      const [list, def, drv] = await Promise.all([
        api.get<{ items: DigitalHuman[]; platform_items?: PlatformDigitalHuman[] }>(`/digital-humans${qs}`),
        api.get<DigitalHumanDefault>(`/digital-humans/default${qs}`),
        api.get<{ items: DigitalHumanDriverInfo[] }>('/digital-humans/drivers'),
      ]);
      avatars.value = list.items ?? [];
      platformAvatars.value = list.platform_items ?? [];
      if (def) defaultAvatar.value = def;
      drivers.value = drv.items ?? [];
    } catch (e: any) {
      error.value = e?.message ?? '加载数字人失败';
    } finally {
      loading.value = false;
    }
  };

  /**
   * 出片页可选形象：我的（启用 + 已授权）+ 平台可用（available 以后端真实可出片为准）。
   * 平台条目映射成与我的同形的选项，source='gateway' 供成片页标注「平台 · 形象合成」；
   * 维护中/下架的平台条目不进下拉（数字人页仍明示状态与原因）。
   */
  const selectable = computed(() => [
    ...avatars.value.filter((v) => v.enabled && v.consent),
    ...platformAvatars.value
      .filter((v) => v.available)
      .map((v) => ({
        id: v.id,
        workspace_id: '',
        name: v.name,
        gender: v.gender,
        description: v.description,
        image_url: v.image_url || v.preview_url || undefined,
        sample_video_url: v.sample_video_url || v.sample_url || v.video_url || undefined,
        image_w: 0,
        image_h: 0,
        voice_key: '',
        driver: v.driver || 'local',
        driver_available: v.driver_available !== false,
        driver_reason: v.driver_reason || '',
        consent: true,
        consent_note: '平台内置形象',
        consent_at: '',
        enabled: true,
        is_default: false,
        sort_order: 0,
        source: 'gateway',
        created_at: '',
        updated_at: '',
      }) as DigitalHuman),
  ]);

  /** 可用驱动（给表单下拉用） */
  const availableDrivers = computed(() => drivers.value.filter((d) => d.available));

  const driverLabel = (key: string) =>
    drivers.value.find((d) => d.key === key)?.label ?? key;

  /** id → 展示名；历史任务里可能存着已删除的形象，查不到退回 id 本身 */
  const avatarLabel = (id: string) => {
    const k = String(id ?? '');
    if (!k) return '';
    return avatars.value.find((v) => v.id === k)?.name ?? k;
  };

  const setDefault = async (workspaceId: string, id: string) => {
    await api.put<DigitalHumanDefault>('/digital-humans/default', { workspace_id: workspaceId, id });
    await load(workspaceId);
  };

  const create = async (body: Record<string, any>) => {
    const row = await api.post<DigitalHuman>('/digital-humans', body);
    await load(currentWs.value);
    return row;
  };

  const update = async (id: string, body: Record<string, any>) => {
    const row = await api.put<DigitalHuman>(`/digital-humans/${id}`, body);
    await load(currentWs.value);
    return row;
  };

  const remove = async (id: string) => {
    const res = await api.del(`/digital-humans/${id}`);
    await load(currentWs.value);
    return res;
  };

  return {
    avatars,
    platformAvatars,
    drivers,
    availableDrivers,
    defaultAvatar,
    loading,
    error,
    load,
    selectable,
    driverLabel,
    avatarLabel,
    setDefault,
    create,
    update,
    remove,
  };
};

/**
 * 读图并转成 base64 data URL + 宽高。
 *
 * 为什么在浏览器里量宽高：后端只校验字节数与 mime，不想为了读尺寸
 * 在服务端再拉一个图片解码器。浏览器这边 `<img>` 加载是最便宜的路径。
 */
export const readImageAsDataUrl = (file: File): Promise<{ dataUrl: string; width: number; height: number }> =>
  new Promise((resolve, reject) => {
    if (file.size > AVATAR_IMAGE_MAX_BYTES) {
      reject(new Error(`图片超过 ${(AVATAR_IMAGE_MAX_BYTES / 1024 / 1024).toFixed(0)}MB 上限`));
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('读取图片失败'));
    reader.onload = () => {
      const dataUrl = String(reader.result ?? '');
      const img = new Image();
      img.onerror = () => reject(new Error('图片无法解码，请换一张'));
      img.onload = () => resolve({ dataUrl, width: img.naturalWidth, height: img.naturalHeight });
      img.src = dataUrl;
    };
    reader.readAsDataURL(file);
  });
