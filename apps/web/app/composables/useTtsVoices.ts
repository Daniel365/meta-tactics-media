/**
 * 音色中心。与后端 apps/api/src/tts 一一对应：
 *   GET    /tts-voices?workspace_id=   音色清单（全局 + 该工作台私有）
 *   GET    /tts-voices/default         默认音色解析结果（workspace | global | builtin）
 *   PUT    /tts-voices/default         设工作台默认音色
 *   POST   /tts-voices                新增
 *   PUT    /tts-voices/:id            改
 *   DELETE /tts-voices/:id            删
 *
 * 关键点：`key` 是传给 `say -v` 的**完整音色名**。
 * 带语言限定的必须写全（`Eddy (中文（中国大陆）)`）——裸 `Eddy` 会落到德语 de_DE，
 * 实测只合成出 0.016s 的空音频。所以这里任何地方都不对 key 做「友好化」处理，
 * 中文展示一律走 label。
 */

export interface TtsVoice {
  id: string;
  key: string;
  label: string;
  engine: string;
  locale: string;
  gender: string;
  description: string;
  enabled: number;
  sort_order: number;
  workspace_id: string;
  source: string;
  created_at: string;
  updated_at: string;
}

export interface TtsVoiceDefault {
  key: string;
  label: string;
  source: 'workspace' | 'global' | 'builtin';
}

export const GENDER_LABEL: Record<string, string> = {
  female: '女声',
  male: '男声',
  '': '未标注',
};

/** 音色性别筛选（用户端与管理端音色中心一致）：全部 / 男声 / 女声 */
export const VOICE_GENDER_FILTER_OPTIONS = [
  { key: 'all', label: '全部' },
  { key: 'male', label: '男声' },
  { key: 'female', label: '女声' },
] as const;

export type VoiceGenderFilter = (typeof VOICE_GENDER_FILTER_OPTIONS)[number]['key'];

/** gender 归一化：种子/表单存 female|male，容忍 f/m/女/男 等写法，其余视为未标注 */
export const normalizeVoiceGender = (gender: string | null | undefined): 'female' | 'male' | '' => {
  const g = String(gender ?? '').trim().toLowerCase();
  if (g === 'female' || g === 'f' || g === '女' || g === '女声') return 'female';
  if (g === 'male' || g === 'm' || g === '男' || g === '男声') return 'male';
  return '';
};

/** 未标注音色只在「全部」出现，筛男声/女声时不误含 */
export const matchesVoiceGenderFilter = (
  gender: string | null | undefined,
  filter: VoiceGenderFilter,
): boolean => filter === 'all' || normalizeVoiceGender(gender) === filter;

export const VOICE_DEFAULT_SOURCE_LABEL: Record<TtsVoiceDefault['source'], string> = {
  workspace: '本工作台默认',
  global: '全局默认',
  builtin: '内置兜底',
};

/** 后端连不上/没返回时，成片页至少还有这些可选，不至于是个空下拉 */
export const FALLBACK_VOICES: TtsVoice[] = [
  { key: 'Tingting', gender: 'female' },
  { key: 'Eddy (中文（中国大陆）)', gender: 'male' },
  { key: 'Flo (中文（中国大陆）)', gender: 'female' },
].map(({ key, gender }, i) => ({
  id: `fallback_${i}`,
  key,
  label: key.split(' (')[0],
  engine: 'say',
  locale: 'zh_CN',
  gender,
  description: '',
  enabled: 1,
  sort_order: i * 10,
  workspace_id: '',
  source: 'builtin-seed',
  created_at: '',
  updated_at: '',
}));

export const useTtsVoices = () => {
  const api = useApi();

  const voices = ref<TtsVoice[]>([]);
  const defaultVoice = ref<TtsVoiceDefault>({ key: 'Tingting', label: 'Tingting', source: 'builtin' });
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
      const [list, def] = await Promise.all([
        api.get<{ voices: TtsVoice[] }>(`/tts-voices${qs}`),
        api.get<TtsVoiceDefault>(`/tts-voices/default${qs}`),
      ]);
      voices.value = list.voices ?? [];
      if (def?.key) defaultVoice.value = def;
    } catch (e: any) {
      error.value = e?.message ?? '加载音色失败';
    } finally {
      loading.value = false;
    }
  };

  /** 可选音色：接口没返回时用内置兜底，避免成片页下拉是空的 */
  const selectable = computed(() => {
    const list = voices.value.filter((v) => v.enabled);
    return list.length ? list : FALLBACK_VOICES;
  });

  /**
   * key → 中文展示名。
   * 历史任务里可能存着已被删除的音色，label 查不到时退回 key 本身，
   * 不能显示成空白（那样用户以为任务没音色）。
   */
  const voiceLabel = (key: string) => {
    const k = String(key ?? '');
    if (!k) return '未指定';
    return voices.value.find((v) => v.key === k)?.label
      ?? FALLBACK_VOICES.find((v) => v.key === k)?.label
      ?? k;
  };

  const setDefault = async (workspaceId: string, key: string) => {
    await api.put<TtsVoiceDefault>('/tts-voices/default', { workspace_id: workspaceId, key });
    await load(workspaceId);
  };

  const create = async (body: Record<string, any>) => {
    const row = await api.post<TtsVoice>('/tts-voices', body);
    await load(currentWs.value);
    return row;
  };

  const update = async (id: string, body: Record<string, any>) => {
    // 带当前工作台做 owner 校验：全局音色后端只认管理员，私有音色只认本工作台
    const row = await api.put<TtsVoice>(`/tts-voices/${id}`, { ...body, workspace_id: currentWs.value });
    await load(currentWs.value);
    return row;
  };

  const remove = async (id: string) => {
    const qs = currentWs.value ? `?workspace_id=${encodeURIComponent(currentWs.value)}` : '';
    const res = await api.del(`/tts-voices/${id}${qs}`);
    await load(currentWs.value);
    return res;
  };

  return {
    voices,
    selectable,
    defaultVoice,
    loading,
    error,
    load,
    voiceLabel,
    setDefault,
    create,
    update,
    remove,
  };
};
