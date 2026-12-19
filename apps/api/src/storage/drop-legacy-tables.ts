import type { DatabaseSync } from 'node:sqlite';

/**
 * 统一流水线：直接删除旧内容域 7 张表（用户决策：不搬迁，直接删）。
 *
 * 真相现在只存在于 content_threads（主表产物字段）+ 磁盘文件；
 * 进度表 content_progress 是它的物化投影。旧表已全部停写，删掉即可。
 *
 * 注意：publish_jobs / publish_job_items 由 publish.service.ts 的 onModuleInit()
 * 建表，那里已同步移除 CREATE TABLE，否则下次启动会被重建。
 * storage SCHEMA 里也不再有 contents / production_jobs / cover_projects /
 * repurpose_outputs / review_posts 的 CREATE TABLE，避免启动时被重建。
 *
 * 幂等：DROP TABLE IF EXISTS 重复执行无副作用。
 */
const LEGACY_TABLES = [
  'contents',
  'production_jobs',
  'cover_projects',
  'repurpose_outputs',
  'review_posts',
  'publish_jobs',
  'publish_job_items',
] as const;

export function dropLegacyTables(db: DatabaseSync): void {
  for (const table of LEGACY_TABLES) {
    db.exec(`DROP TABLE IF EXISTS ${table}`);
  }
}
