import type { MonitorWork } from '~/composables/useBenchmark';

/**
 * 监控作品 → 详情预览（与选题页同一套 MediaPreview，不新造详情形态）。
 *
 * MonitorWork.id 是 work_key（sources:<id> / video_intel:<aweme_id>），
 * 不是任何一张表的行 id，直接喂详情组件会打错接口。按 source_kind 映射：
 *   sources    → id = sources 行 id，__preview_kind='source'
 *                （图文/长文走 ContentDetail 拉 sources 详情+点开补采；
 *                  抖音视频走 VideoPreview 带 source 解析播放，与选题雷达一致）
 *   video_intel → id = video_intel 行 id，__preview_kind='videoIntel'
 *                （VideoPreview 按行 id 拉 preview，与视频情报列表一致）
 * body_excerpt 只是摘要级摘录，放 digest 先展示，详情接口回来后被真数据替换；
 * 完整度提示由 ContentDetail 的 CompletenessHint 明示，不假装齐全。
 */
export const monitorWorkPreviewItem = (
  w: MonitorWork,
  authorName?: string,
  authorAvatarUrl?: string | null,
) => ({
  ...w,
  id: w.row_id,
  __preview_kind: w.source_kind === 'video_intel' ? 'videoIntel' : 'source',
  aweme_id: w.source_kind === 'video_intel'
    ? w.work_key.replace(/^video_intel:/, '')
    : undefined,
  author: authorName ?? w.account_name ?? '',
  author_avatar_url: authorAvatarUrl ?? w.account_avatar_url ?? (w as any).author_avatar_url ?? null,
  digest: w.body_excerpt ?? undefined,
});

/**
 * 监控作品详情预览状态：整列作品一起喂 MediaPreview，详情里 ↑/↓ 可切同列上下条；
 * 关闭只关预览层，底下的抽屉/列表状态（页签、分页、滚动）原样保留。
 */
export function useMonitorWorkPreview() {
  const workspace = useWorkspace();
  const previewOpen = ref(false);
  const previewIndex = ref(0);
  const previewItems = ref<any[]>([]);
  const openWorkPreview = (
    works: MonitorWork[],
    index: number,
    authorName?: string,
    authorAvatarUrl?: string | null,
  ) => {
    if (!works.length) return;
    previewItems.value = works.map((w) => monitorWorkPreviewItem(w, authorName, authorAvatarUrl));
    previewIndex.value = Math.min(Math.max(index, 0), works.length - 1);
    previewOpen.value = true;
  };
  return { workspace, previewOpen, previewIndex, previewItems, openWorkPreview };
}
