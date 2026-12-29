/**
 * 对标账号（sources → 对标账号）六个薄接口的前端编排。
 *
 * 首屏只发两个请求：sector-map/summary 与 account-monitors。
 * 两者用 Promise.allSettled 并发，各自有独立 loading ref → 独立骨架屏，
 * 谁先回来谁先渲染。参考站 gxai 是两个巨型接口并行卡 10 秒，这里不再重演。
 *
 * 其余接口全部按需：
 *   creators  赛道下钻（点主赛道 / 点二级细分）
 *   works     单账号作品切片（切「最新 3 / 高赞 Top 10」时才发）
 *   report    单账号对标报告（点开才发）
 */

export interface SectorGroup {
  key: string;
  label: string;
  audience: string;
  monetization: string;
  content_form: string;
  share_pct: number;
  creator_share_pct: number;
  creator_count: number;
  work_count: number;
  high_likes_threshold: number;
  sub_tracks: Array<{
    name: string; work_count: number; share_pct: number; creator_count: number;
    sample_creators: string[]; median_likes: number; top_work_title: string; top_work_url: string;
  }>;
  series: Array<{
    platform: string; observed: { previous: number; recent: number }; accounts: number;
    median: { previous: number; recent: number }; change: number; trend: string;
    points: Array<{ label: string; median_likes: number }>;
  }>;
}

export interface SectorSummary {
  track: string;
  as_of: string;
  method: string;
  window_days: number;
  groups: SectorGroup[];
  scanned_works: number;
  matched_works: number;
  unclassified_works: number;
  total_verified_creators: number;
  tracked_accounts: number;
  platform?: string;
  low_fans_rules?: { low_fans_max: number; low_fans_min_likes: number; like_fan_ratio_min: number };
  dark_horse_radar: {
    threshold?: { low_fans_max: number; low_fans_min_likes: number; like_fan_ratio_min: number };
    dark_horse_count: number;
    recent_dark_horses: Array<{
      name: string; followers: number; best_likes: number; like_fan_ratio: number;
      sub_track: string; macro: string; best_title: string; best_url: string; best_aweme_id: string;
    }>;
    rising_keywords: string[];
  };
  best_group: { key: string; label: string; change: number } | null;
  source_counts: Record<string, number>;
}

export interface SectorCreator {
  name: string; sec_uid: string; unique_id: string; avatar_url: string;
  followers: number | null; follower_count?: number | null; macro: string; sub_track: string; tier_label: string;
  low_fan_hit: boolean; work_count: number; recent_7d: number; median_likes: number | null;
  high_likes: number; best_likes: number | null; like_fan_ratio: number | null;
  best_title: string; best_url: string; best_aweme_id: string; identity_verified: boolean;
}

export interface MonitorAccount {
  id: string; name: string; url: string; platform: string; external_uid: string; note: string;
  follower_count: number | null; avatar_url: string; synced_count: number; last_sync_at: string | null;
  work_count: number; recent_30d_count: number; period_count: number; period_days: number;
  metric_name: 'reads' | 'likes'; metric_label: string;
  median_performance: number | null; best_performance: number | null;
  median_likes: number | null; best_likes: number | null;
  best_work: { title: string; url: string; metric_value: number | null; work_key: string } | null;
  low_fans_hits: number; outlier_count: number; max_multiplier: number | null;
  baseline_sample: number; baseline_ready: boolean; baseline_note: string;
  completeness_pct: number | null;
  last_published_at: string | null; last_effective_at: string | null;
  last_fetched_at?: string | null; last_synced_at?: string | null; next_sync_at?: string | null;
  last_error?: string | null; syncing?: boolean; source?: string; status?: string;
  sync_supported?: boolean; sync_note?: string; sync_status?: string;
  source_label: string; identity_verified: boolean; created_at?: string | null;
  identity_id?: string | null; identity_name?: string | null; identity_platforms?: string[];
}

export interface BenchmarkCandidate {
  id: string; platform: string; author_id: string; name: string;
  avatar_url: string | null; follower_count: number | null;
  reason_codes: string[]; reasons: string[];
  work_count: number; recent_30d_count: number;
  best_likes: number | null; median_likes: number | null; low_fans_hits: number;
  metric_name?: 'reads' | 'likes'; metric_label?: string;
  median_performance?: number | null; best_performance?: number | null;
  outlier_count?: number; max_multiplier?: number | null;
  baseline_sample?: number; baseline_ready?: boolean;
  sample_title: string; sample_url: string; profile_url?: string; last_published_at: string | null; status: string;
}

export interface SyncSettings {
  enabled: boolean; max_accounts: number; account_count: number;
  interval_hours: number; max_items: number; note: string;
}

export interface MonitorWork {
  id: string; work_key: string; row_id: string; source_kind: string;
  platform: string; form: string; title: string; hashtags: string[]; topics: string[];
  url: string; cover_url: string | null;
  likes: number | null; reads: number | null; comments: number | null;
  collects: number | null; shares: number | null; plays: number | null;
  metric_name: 'reads' | 'likes'; metric_label: string; metric_value: number | null;
  multiplier: number | null; baseline_median: number | null; baseline_sample: number;
  outlier_level: string | null; multiplier_note: string;
  published_at: string | null; fetched_at: string | null;
  effective_at: string | null; time_basis: string; fetched_label: string;
  duration_s: number | null; video_url: string | null; body_excerpt: string | null;
  account_id?: string; account_name?: string; account_avatar_url?: string;
}

export interface MonitorFeed {
  period_days: number; account_count: number;
  latest: MonitorWork[]; outliers: MonitorWork[]; note: string;
}

export interface MonitorReport {
  monitor_id: string; name: string; platform: string; as_of: string; period_days: number;
  account: MonitorAccount;
  conclusion: { text: string; evidence: string[] };
  aggregate: Record<string, any>;
  work_count: number; median_likes: number | null; median_performance: number | null;
  best_work: MonitorAccount['best_work'];
  scatter: Array<{ work_key: string; title: string; url: string; at: string; time_basis: string; metric_value: number | null; multiplier: number | null; is_outlier: boolean }>;
  milestones: Array<{ at: string; kind: string; label: string; url: string }>;
  breakout: {
    outliers: MonitorWork[]; lows: MonitorWork[]; note: string;
    topic_patterns: Array<{
      topic: string; work_count: number; share_pct: number;
      median_performance: number | null; max_multiplier: number | null;
      outlier_rate_pct: number | null; recent_count: number; trend: string;
      sample_title: string; sample_url: string;
    }>;
  };
  rhythm: {
    sample_count: number; total_count: number; note: string;
    avg_gap_days: number | null; median_gap_days: number | null; max_gap_days: number | null;
    days_since_last: number | null; stalled: boolean;
    heatmap: Array<{ weekday: number; bucket: string; count: number; median_performance: number | null }>;
    form_mix: Array<{ form: string; count: number; share_pct: number }>;
    weekday_median: Array<{ weekday: number; count: number; median_performance: number | null }>;
  };
  data_status: {
    work_count: number; completeness_pct: number | null;
    metric_coverage: number; published_coverage: number; missing: string[];
    baseline_sample: number; baseline_ready: boolean; baseline_note: string;
    sync_supported: boolean; sync_note: string;
    last_synced_at: string | null; last_error: string | null; status: string;
    cost_note: string; ungenerated: string[];
  };
  reusable_angles: Array<{
    angle_index: number; source_work_key: string; angle: string; evidence: string;
    source_url: string; source_title: string; multiplier: number | null;
    baseline_median: number | null; topics: string[]; copyright_note: string;
    handoff_thread_id: string | null; repurpose_thread_id: string | null;
  }>;
  topic_terms: Array<{ term: string; count: number }>;
  snapshot_trend: AccountSnapshotTrend | null;
}

export interface SnapshotTrendPoint {
  day: string; total?: number; low_fans_count?: number;
  by_platform?: Record<string, number>; by_keyword?: Record<string, number>;
  source_count?: number; likes_coverage?: number; median_likes?: number | null;
}
export interface SnapshotTrend {
  points: SnapshotTrendPoint[]; sample_days: number; trend_ready: boolean;
  first_day: string | null; latest_day: string | null; gap_days: number;
  delta: number | null; note: string;
}
export interface AccountSnapshotTrend extends Omit<SnapshotTrend, 'points'> {
  points: Array<{ day: string; follower_count: number | null; work_count: number; median_likes: number | null; best_likes: number | null }>;
  follower_delta: number | null;
}
export interface SnapshotSummary {
  pool_days: number; metric_days: number;
  latest: SnapshotTrendPoint | null;
  trend: SnapshotTrend; metric_trend: SnapshotTrend; note: string;
}
export interface IdentityMember {
  kind: 'monitor' | 'candidate'; platform: string;
  account_id: string | null; candidate_id: string | null;
  author_id: string; name: string; follower_count: number | null;
}
export interface IdentityGroup {
  id: string | null; name_key: string; display_name: string;
  status: 'suspected' | 'confirmed' | 'rejected' | 'split';
  platforms: string[]; members: IdentityMember[]; note: string;
}
export interface IdentityList {
  suspected: IdentityGroup[]; confirmed: IdentityGroup[]; dismissed: IdentityGroup[]; note: string;
}

export const WORK_MODES = [
  { key: 'latest3', label: '最近采集 3 条', mode: 'latest', limit: 3 },
  { key: 'latest10', label: '最近采集 10 条', mode: 'latest', limit: 10 },
  { key: 'likes10', label: '高赞 Top 10', mode: 'likes', limit: 10 },
  { key: 'likes15', label: '高赞 Top 15', mode: 'likes', limit: 15 },
  { key: 'likes20', label: '高赞 Top 20', mode: 'likes', limit: 20 },
];

export function useBenchmark() {
  const api = useApi();
  const workspace = useWorkspace();

  /** 01 首屏：聚合 */
  const summary = ref<SectorSummary | null>(null);
  const summaryLoading = ref(false);
  const summaryError = ref('');
  const showSummarySkeleton = useDeferredLoading(summaryLoading);

  /** 02 首屏：账号壳 */
  const accounts = ref<MonitorAccount[]>([]);
  const syncSettings = ref<SyncSettings | null>(null);
  const candidates = ref<BenchmarkCandidate[]>([]);
  const candidatesLoading = ref(false);
  const candidatesNote = ref('');
  const accountsLoading = ref(false);
  const accountsError = ref('');
  const showAccountsSkeleton = useDeferredLoading(accountsLoading);

  /** 下钻：博主分页 */
  const creators = ref<SectorCreator[]>([]);
  const creatorsLoading = ref(false);
  const showCreatorsSkeleton = useDeferredLoading(creatorsLoading);
  const drill = ref<{ group: string; sub: string } | null>(null);

  /** 02 卡片作品切片 */
  const worksById = reactive<Record<string, MonitorWork[]>>({});
  const worksLoading = reactive<Record<string, boolean>>({});
  const worksMode = reactive<Record<string, string>>({});
  /** 02 报告 */
  const reportById = reactive<Record<string, MonitorReport | null>>({});
  const snapshots = ref<SnapshotSummary | null>(null);
  const snapshotsLoading = ref(false);
  const identities = ref<IdentityList | null>(null);
  const identitiesLoading = ref(false);
  const reportLoading = reactive<Record<string, boolean>>({});

  const wsId = async (): Promise<string> => {
    if (workspace.value?.id) return workspace.value.id;
    try {
      await loadSession();
      if (workspace.value?.id) return workspace.value.id;
    } catch { /* 未登录 */ }
    const ws = await ensureWorkspace();
    return ws?.id ?? '';
  };

  const loadSummary = async () => {
    if (summaryLoading.value) return;
    summaryLoading.value = true;
    summaryError.value = '';
    try {
      const id = await wsId();
      if (!id) return;
      summary.value = await api.get(`/workspaces/${id}/benchmark/sector-map/summary`);
    } catch (e: any) {
      summaryError.value = e?.message ?? '发现对标博主加载失败'; 
    } finally {
      summaryLoading.value = false;
    }
  };

  const feed = ref<MonitorFeed | null>(null);
  const feedLoading = ref(false);
  const periodDays = ref(28);

  const loadAccounts = async (period?: number) => {
    if (period) periodDays.value = period;
    accountsLoading.value = true;
    accountsError.value = '';
    try {
      const id = await wsId();
      if (!id) return;
      const res = await api.get<{ items: MonitorAccount[]; settings?: SyncSettings }>(
        `/workspaces/${id}/benchmark/account-monitors?period_days=${periodDays.value}`);
      accounts.value = res?.items ?? [];
      syncSettings.value = res?.settings ?? null;
    } catch (e: any) {
      accountsError.value = e?.message ?? '监控账号加载失败';
    } finally {
      accountsLoading.value = false;
    }
  };

  const loadFeed = async (period?: number) => {
    if (period) periodDays.value = period;
    feedLoading.value = true;
    try {
      const id = await wsId();
      if (!id) return;
      feed.value = await api.get(`/workspaces/${id}/benchmark/monitor-feed?period_days=${periodDays.value}&limit=50`);
    } catch (e: any) {
      notify(e?.message ?? '动态加载失败');
    } finally {
      feedLoading.value = false;
    }
  };

  /** 首屏：两个请求并发，谁先回来谁先渲染 */
  const loadFirstScreen = () => Promise.allSettled([loadSummary(), loadAccounts()]);

  const loadCreators = async (group: string, sub = '') => {
    drill.value = { group, sub };
    creatorsLoading.value = true;
    creators.value = [];
    try {
      const id = await wsId();
      if (!id) return;
      const q = new URLSearchParams({ sort: 'followers', limit: '12' });
      if (sub) q.set('sub', sub);
      const res = await api.get<{ creators: SectorCreator[] }>(
        `/workspaces/${id}/benchmark/sector-map/${encodeURIComponent(group)}/creators?${q}`,
      );
      creators.value = res?.creators ?? [];
    } catch (e: any) {
      notify(e?.message ?? '博主列表加载失败');
      creators.value = [];
    } finally {
      creatorsLoading.value = false;
    }
  };

  const clearDrill = () => { drill.value = null; creators.value = []; };

  const worksTotal = reactive<Record<string, number>>({});
  const loadWorks = async (
    mid: string,
    opts: { sort?: string; form?: string; only_outliers?: boolean; period_days?: number; limit?: number; offset?: number } | string = {},
  ) => {
    const o = typeof opts === 'string'
      ? { sort: opts.startsWith('likes') ? 'performance' : 'latest', limit: 12, offset: 0 }
      : opts;
    worksLoading[mid] = true;
    try {
      const id = await wsId();
      if (!id) return null;
      const q = new URLSearchParams({
        sort: o.sort ?? 'latest',
        limit: String(o.limit ?? 12),
        offset: String(o.offset ?? 0),
      });
      if (o.form) q.set('form', o.form);
      if (o.only_outliers) q.set('only_outliers', '1');
      if (o.period_days) q.set('period_days', String(o.period_days));
      const res = await api.get<{ works: MonitorWork[]; total: number }>(
        `/workspaces/${id}/benchmark/account-monitors/${mid}/works?${q}`,
      );
      worksById[mid] = res?.works ?? [];
      worksTotal[mid] = res?.total ?? 0;
      return res;
    } catch (e: any) {
      notify(e?.message ?? '作品加载失败');
      return null;
    } finally {
      worksLoading[mid] = false;
    }
  };

  const toggleWorks = async (mid: string) => {
    if (worksById[mid]) { delete worksById[mid]; delete worksMode[mid]; return; }
    await loadWorks(mid, { sort: 'latest', limit: 12 });
  };

  const loadReport = async (mid: string, force = false) => {
    if (reportLoading[mid]) return;
    if (reportById[mid] && !force) return;
    reportLoading[mid] = true;
    try {
      const id = await wsId();
      if (!id) return;
      reportById[mid] = await api.get(
        `/workspaces/${id}/benchmark/account-monitors/${mid}/detail?period_days=${periodDays.value}`);
    } catch (e: any) {
      notify(e?.message ?? '报告加载失败');
    } finally {
      reportLoading[mid] = false;
    }
  };

  /** 系统推荐候选：后端从选题作者聚合四类理由，确认才加入、忽略不再推 */
  const loadCandidates = async () => {
    if (candidatesLoading.value) return;
    candidatesLoading.value = true;
    try {
      const id = await wsId();
      if (!id) return;
      const res = await api.get<{ items: BenchmarkCandidate[]; note?: string }>(`/workspaces/${id}/benchmark/candidates`);
      candidates.value = res?.items ?? [];
      candidatesNote.value = res?.note ?? '';
    } catch (e: any) {
      notify(e?.message ?? '推荐候选加载失败');
    } finally {
      candidatesLoading.value = false;
    }
  };

  const acceptCandidate = async (c: BenchmarkCandidate) => {
    const id = await wsId();
    if (!id) return;
    const res: any = await api.post(`/workspaces/${id}/benchmark/candidates/${c.id}/accept`, {});
    candidates.value = candidates.value.filter((x) => x.id !== c.id);
    notify(res?.sync_supported ? `已加入对标并开始同步：${c.name}` : `已加入对标：${c.name}（${res?.sync_note ?? '暂不支持自动采集新作'}）`);
    await loadAccounts();
  };

  const ignoreCandidate = async (c: BenchmarkCandidate) => {
    const id = await wsId();
    if (!id) return;
    await api.post(`/workspaces/${id}/benchmark/candidates/${c.id}/ignore`, {});
    candidates.value = candidates.value.filter((x) => x.id !== c.id);
    notify(`已忽略，不再推荐：${c.name}`);
  };

  const addAccount = async (payload: { input?: string; platform_hint?: string; url?: string; name?: string; note?: string }) => {
    const id = await wsId();
    if (!id) return;
    const acc = await api.post(`/workspaces/${id}/benchmark/account-monitors`, payload);
    await loadAccounts();
    notify(acc?.already_exists ? `该账号已在监控中：${acc?.name}` : `已添加监控账号：${acc?.name ?? payload.name ?? payload.input ?? payload.url}${acc?.recognized ? `（${acc.recognized}）` : ''}`); 
    if (acc?.platform === 'wechat') notify('公众号只手动添加，不自动监控；作品靠既有采集匹配');
    else if (acc?.platform === 'douyin') notify('抖音暂不支持自动采集新作，作品靠既有采集同 ID/同名匹配');
    else if (acc?.platform === 'xiaohongshu') notify('小红书账号将每天自动同步 1 次新作'); 
    return acc;
  };

  const removeAccount = async (mid: string) => {
    const id = await wsId();
    if (!id) return;
    await api.del(`/workspaces/${id}/benchmark/account-monitors/${mid}`);
    delete worksById[mid];
    delete reportById[mid];
    await loadAccounts();
    notify('已移除监控账号');
  };

  /** 01 博主卡：加入对标（仅真支持同步的平台后端才起采集任务，抖音明示暂不支持） */
  const followCreator = async (c: SectorCreator, macro: string) => {
    const id = await wsId();
    if (!id) return;
    const url = c.sec_uid
      ? `https://www.douyin.com/user/${c.sec_uid}`
      : c.best_url;
    try {
      const res: any = await api.post(`/workspaces/${id}/benchmark/account-monitors/follow`, {
        url, name: c.name, followers: c.follower_count ?? c.followers ?? 0, note: `sector:${macro}`,
        platform: 'douyin', author_id: c.sec_uid || c.unique_id || '',
      });
      notify(res?.sync_supported ? `已加入对标并开始同步：${c.name}` : `已加入对标：${c.name}（${res?.sync_note ?? '暂不支持自动采集新作'}）`); 
      await loadAccounts();
    } catch (e: any) {
      notify(e?.message ?? '加入对标失败');
    }
  };

  /** 单账号同步：不支持的平台后端明示 supported=false，不轮询、不报完成 */
  const syncAccount = async (mid: string) => {
    const id = await wsId();
    if (!id) return;
    const job = await api.post<{ job_id?: string; supported?: boolean; reason?: string }>(`/workspaces/${id}/benchmark/account-monitors/${mid}/sync`, {});
    if (job?.supported === false) { notify(job.reason ?? '该平台暂不支持自动同步'); return; } 
    const jid = job?.job_id;
    if (jid) {
      for (let i = 0; i < 60; i++) {
        await new Promise((r) => setTimeout(r, 1500));
        const st = await api.get<{ status: string; error?: string }>(`/workspaces/${id}/video-intel/fetch/status/${jid}`);
        if (st?.status === 'done') break;
        if (st?.status === 'error') throw new Error(st.error || '同步失败');
      }
    }
    await loadAccounts();
    delete worksById[mid];
    delete reportById[mid];
    notify('同步完成');
  };

  const isFollowed = (c: SectorCreator) =>
    accounts.value.some((a) => (c.sec_uid && a.url?.includes(c.sec_uid)) || a.name === c.name);

  /** P2 快照趋势：有几天画几天，样本不足后端明示不合成 */
  const loadSnapshots = async () => {
    if (snapshotsLoading.value) return;
    snapshotsLoading.value = true;
    try {
      const id = await wsId();
      if (!id) return;
      snapshots.value = await api.get(`/workspaces/${id}/benchmark/snapshots`);
    } catch { snapshots.value = null; }
    finally { snapshotsLoading.value = false; }
  };

  /** P2 跨平台同人：疑似/已确认/已拒绝，人工确认才合并 */
  const loadIdentities = async () => {
    if (identitiesLoading.value) return;
    identitiesLoading.value = true;
    try {
      const id = await wsId();
      if (!id) return;
      identities.value = await api.get(`/workspaces/${id}/benchmark/identities`);
    } catch (e: any) { notify(e?.message ?? '同人分组加载失败'); }
    finally { identitiesLoading.value = false; }
  };

  const identityAction = async (path: string, body: Record<string, any>, doneMsg: string) => {
    const id = await wsId();
    if (!id) return;
    await api.post(`/workspaces/${id}/benchmark/${path}`, body);
    notify(doneMsg);
    await Promise.allSettled([loadIdentities(), loadAccounts()]);
  };
  const confirmIdentity = (g: IdentityGroup) =>
    identityAction('identities/confirm', { name_key: g.name_key }, `已确认同人并合并标记：${g.display_name}`);
  const rejectIdentity = (g: IdentityGroup) =>
    identityAction('identities/reject', { name_key: g.name_key }, `已标记不是同人，不再提示：${g.display_name}`);
  const resetIdentity = (g: IdentityGroup) =>
    identityAction('identities/reset', { name_key: g.name_key }, `已恢复同人提示：${g.display_name}`);
  const splitIdentity = (g: IdentityGroup, member?: IdentityMember) => {
    if (!g.id) return Promise.resolve();
    const member_key = member
      ? `${member.kind}:${member.account_id ?? member.candidate_id ?? ''}`
      : undefined;
    return identityAction(`identities/${g.id}/split`, member_key ? { member_key } : {},
      member ? `已拆出 ${member.name}（${member.platform}）` : `已解散合并：${g.display_name}`);
  };

  const pauseAccount = async (mid: string) => {
    const id = await wsId();
    if (!id) return;
    const res: any = await api.post(`/workspaces/${id}/benchmark/account-monitors/${mid}/pause`, {});
    notify(res?.note ?? '已暂停监控');
    await loadAccounts();
  };
  const resumeAccount = async (mid: string) => {
    const id = await wsId();
    if (!id) return;
    const res: any = await api.post(`/workspaces/${id}/benchmark/account-monitors/${mid}/resume`, {});
    notify(res?.sync_supported ? '已恢复监控，将按周期自动同步' : `已恢复监控（${res?.note ?? '暂不支持自动同步'}）`);
    await loadAccounts();
  };

  /** 拆解进流水线/一稿多吃：按来源作品标识键控，后端重算证据链 */
  const toPipeline = async (mid: string, source_work_key: string, target: 'writing' | 'repurpose') => {
    const id = await wsId();
    if (!id) return null;
    const res: any = await api.post(`/workspaces/${id}/benchmark/account-monitors/${mid}/to-pipeline`, { source_work_key, target });
    notify(res?.reused ? '这条角度已建过流水线，直接打开' : (res?.note ?? '已新建流水线'));
    return res as { thread_id: string; href: string; reused: boolean };
  };

  return {
    summary, summaryLoading, summaryError, showSummarySkeleton,
    accounts, accountsLoading, accountsError, showAccountsSkeleton,
    creators, creatorsLoading, showCreatorsSkeleton, drill,
    worksById, worksLoading, worksMode, worksTotal, reportById, reportLoading,
    feed, feedLoading, periodDays, loadFeed, pauseAccount, resumeAccount,
    syncSettings, candidates, candidatesLoading, candidatesNote,
    snapshots, snapshotsLoading, identities, identitiesLoading,
    loadSummary, loadAccounts, loadFirstScreen, loadCandidates, acceptCandidate, ignoreCandidate,
    loadCreators, clearDrill,
    loadWorks, toggleWorks, loadReport,
    addAccount, removeAccount, followCreator, isFollowed, syncAccount,
    loadSnapshots, loadIdentities, confirmIdentity, rejectIdentity, resetIdentity, splitIdentity, toPipeline,
  };
}
