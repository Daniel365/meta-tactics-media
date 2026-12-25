# 04 · 数字人管理 + 音色管理 + 文案带感情口播 —— 产品架构与数据模型设计

> 作者：research-architecture（子代理）｜日期：2026-12-14
> 仓库：`metadream-media`（Nuxt4 `apps/web` + NestJS `apps/api` + FastAPI `apps/agent`，`node:sqlite`）
> 输入：`docs/DIGITAL_HUMAN_RESEARCH.md`、`docs/PRD.md`、`docs/TECH.md`、`docs/FEATURE_SPEC_2026-12-13.md`、`docs/PRIVACY_HARDENING.md` + `apps/api/src`、`apps/web/app`、`apps/agent` 只读侦察
> 定位：可直接落地的架构基线，字段名/端点/接口签名按本文执行；与现有代码冲突处以「现状优先」标注。

---

## 0. 结论先行 & 现状盘点

### 0.1 八条结论

1. **领域拆三层**：`Asset 层`（DigitalHuman / Voice / VoiceSample / GeneratedAsset）、`Job 层`（CloneJob / SynthesisTask + SynthesisStep 可重试步骤）、`治理层`（ConsentRecord / PolicyRule / ModerationRecord / AuditLog / Quota / ShareGrant）。三层都带 `workspace_id`，沿用 `WorkspaceGuard` 的工作台归属校验。
2. **不要重造任务/计费**：复用 `JobsService.enqueue` 的「先扣分 → 异步执行 → 失败自动退分」、`BillingService.charge/refund` 账本、`common/pricing.ts` 的 `quote(kind, params, member)`、`ledger` 按 `workspace_id` 隔离。但新增的合成流水线需要在 `jobs` 之上再挂一张 `synthesis_tasks`（业务态）+ `synthesis_steps`（步骤态，可重试），因为 11 步流水线需要**每步幂等键与断点续跑**，单行 `jobs` 的 `run()` 闭包无法持久化重跑。
3. **口播成片的真实现状**：`apps/api/src/production/production.service.ts` 已有 `production_jobs` 表和 `scripts/production_render.py`（macOS `say -v Tingting` 生成 aiff → `afconvert` → 帧图 + 拼接 + SRT），`apps/web/app/pages/production.vue` 硬编码 3 个音色（Tingting / Eddy / Flo）。**它没有计费、没有口型驱动、没有情感、没有授权、没有步骤持久化**。本次方案把 production 升级为「legacy 引擎」，新链路落在新模块 `voice/` + `digital-human/` + `synthesis/`，`production` 只保留兼容。
4. **没有现成 voice/tts/avatar 表**：侦察确认 `storage.service.ts` 的全部表里无 voice/tts/avatar/digital_human/synthesis/consent/policy 表（仅 `editorial_profiles.voice` 是文风字段，不是音色）。`apps/api/src` 只有 `common/transcribe*.ts`（ASR 语音→文字）与 `common/ai.service.ts`（LLM），属于反向能力，可复用其「provider 调用 + 超时 + 降级」封装风格。
5. **音色克隆的合规核心 = 授权链 + 口令验证**：`consent_records` 是独立一等实体，`voices.active_consent_id` / `digital_humans.active_consent_id` 指向它；授权过期通过定时任务把资产置 `frozen`，合成前置闸门校验。克隆必须过「随机口令口述」验证（同一授权人本人口令），并在样本上传前做质检（时长/信噪比/说话人数/降噪）。
6. **情感控制抽象成脚本中间表示 `EmotionScript`**：LLM 把文稿解析为 `Segment[]`（每段带 `emotion/emotion_intensity/rate/volume/pitch/pause_before/pause_after/emphasis[]/instruct`），再按不同 TTS 供应商的能力矩阵「投影」成厂商参数（ElevenLabs `stability/style/emotion`、火山 `emotion` 枚举、CosyVoice `instruct_text`）。前端显示的是同一份脚本，供应商可切换。
7. **驱动层接口 `AvatarDriver`**：`submit / poll / cancel / capabilities`，MVP 首选火山即梦数字人快速模式（1 元/秒、480P、单段建议 <15s → 必须分段生成后 ffmpeg 拼接），P1 切自托管 MuseTalk（MIT，V100 30fps+）；分段即「重试单元」，是天然幂等粒度。
8. **计费四件套**：克隆音色一次性（`voice_clone`）、合成按字符/秒（`tts_synth`）、数字人视频按秒（`dh_video`）、会员套餐月度额度（`plans.quota_json` + `quotas` 表）。先 `quote` 预扣，全链失败退分，部分失败按已完成 step 结算或全退（策略：全退，简单透明）。

### 0.2 现状代码侦察表（可复用点）

| 能力 | 文件 | 关键事实 | 复用方式 |
|---|---|---|---|
| 任务入队+退分 | `apps/api/src/tasks/jobs.service.ts` | `enqueue({workspaceId,type,label,credits,payload,run})` 先扣分、`setImmediate` 执行、失败 `billing.refund`、`cancel` 退分；`JobType` 联合类型 | 增加 `'voice_clone' \| 'synthesis' \| 'avatar_clone'`；**但**闭包不持久，重启丢失 → 新模块用 DB 驱动的 `SynthesisStep` 重放，`jobs` 仅作计费外壳/列表展示 |
| 计价 | `apps/api/src/common/pricing.ts` | `quote(kind, params, member)` + `PRICES` | 新增 `voice_clone: 30`、`tts_per_kchar: 4`、`dh_video_per_sec: 2` 等 key，按 `params.chars / durationSec` 计算 |
| 计费账本 | `apps/api/src/billing/billing.service.ts` | `charge(kind,label,credits,ref,workspaceId)`、`refund(...)`；`ledger` 按 workspace 隔离 | 直接复用；新增 `ledger.kind`：`voice_clone / synthesis / synthesis_refund / quota_grant` |
| 归属守卫 | `apps/api/src/common/workspace.guard.ts` | 全局 `APP_GUARD`，`/api/workspaces/:id/*` 校验 `members(workspace_id,user_id)` | 新增 `/api/workspaces/:id/voices/*`、`/digital-humans/*`、`/syntheses/*` 自动覆盖；**但**主路由偏好写 `/api/voices`（用户指定），需 `OwnerGuard` 按 `voice.workspace_id` 走同一逻辑，见 §7 |
| 存储/迁移 | `apps/api/src/storage/storage.service.ts` | 单文件 SQLite，`exec(sql)` / `all/get/run/tx`；轻量 `ALTER TABLE` 迁移块 | 新模块 `onModuleInit` 建表（同 `ProductionService` 做法），迁移走 `runMigration` 幂等 ALTER |
| 成片任务范例 | `apps/api/src/production/production.service.ts` + `apps/api/scripts/production_render.py` | `production_jobs` 含 `status/progress/result(srt/mp4)/remove`；Python `PROGRESS:n` 行解析 | 复用 `progress` 解析与 `resolveOutput` 安全路径；新 `synthesis` 用结构化 step 回调替代 |
| 媒体产物 | `apps/api/src/common/media-stream.ts`、`library/` | 流式输出、素材导入/收藏/删除 | `GeneratedAsset` 入库后调用 library 导入，复用预览 `VideoPreview.vue` |
| 前端 API | `apps/web/app/composables/useApi.ts` | `get/post/put/del` + credentials cookie | 新 composable `useVoices/useDigitalHumans/useSynthesis` 底层都用它 |
| 轮询 UI | `apps/web/app/pages/production.vue`（`setInterval`）、`ProgressCenter.vue`、`useProgressCenter.ts` | 任务中心统一进度 | 合成任务接入 `ProgressCenter`，不必自绘轮询 |
| 侧栏导航 | `apps/web/app/components/AppSidebar.vue` | `workflow` 数组（01–06）+ 工具区（素材库/技能/IP 风格） | 在 `workflow` 前或后新增一级组「资产」：数字人 `/avatars`、音色 `/voices` |
| 面板/控件 | `apps/web/app/components/ui/*`（Panel/Tabs/Select/Dialog/Input/Textarea/Badge/Skeleton） | 统一 UI 基元 | 列表页/向导页/合成工作台全部基于此 |
| ASR/LLM 调用风格 | `apps/api/src/common/ai.service.ts`、`common/transcribe.service.ts`、`apps/agent` | provider 封装、超时/降级、FastAPI 编排 | `TTSProvider` 等适配层沿用「接口 + registry」写法；重推理（MuseTalk）放 `apps/agent` 或独立推理服务 |
| 内容审核/复盘 | `apps/api/src/review/`、`common/ai.service.ts` | 已有 LLM 调用能力 | 审核 `ModerationService` 用 LLM + 本地敏感词词表 + 黑名单 |
| 加密/签名 | `apps/api/src/security/*`（`backend-signer.ts`、`keys.ts`、`user-ticket.ts`） | 已有签名与密钥基础设施 | 成片内容签名（C2PA 或自研 HMAC manifest）复用 `keys.ts` |

---

## 1. 领域模型

### 1.1 总体 ER 图

```mermaid
erDiagram
  WORKSPACES ||--o{ MEMBERS : has
  USERS ||--o{ MEMBERS : joins
  WORKSPACES ||--o{ DIGITAL_HUMANS : owns
  WORKSPACES ||--o{ VOICES : owns
  WORKSPACES ||--o{ SYNTHESIS_TASKS : owns
  WORKSPACES ||--o{ CONSENT_RECORDS : holds

  DIGITAL_HUMANS ||--o{ AVATAR_ASSETS : versions
  DIGITAL_HUMANS ||--o| CONSENT_RECORDS : active_consent
  DIGITAL_HUMANS ||--o{ AVATAR_CLONE_JOBS : clones

  VOICES ||--o{ VOICE_SAMPLES : samples
  VOICES ||--o| VOICE_VERSIONS : current_version
  VOICES ||--o{ VOICE_CLONE_JOBS : clones
  VOICES ||--o| CONSENT_RECORDS : active_consent

  VOICE_CLONE_JOBS ||--o| VOICES : produces
  AVATAR_CLONE_JOBS ||--o| DIGITAL_HUMANS : produces

  SYNTHESIS_TASKS ||--o{ SYNTHESIS_STEPS : steps
  SYNTHESIS_TASKS ||--o| DIGITAL_HUMANS : avatar
  SYNTHESIS_TASKS ||--o| VOICES : voice
  SYNTHESIS_TASKS ||--o{ GENERATED_ASSETS : outputs
  SYNTHESIS_TASKS ||--o{ MODERATION_RECORDS : checked_by

  GENERATED_ASSETS ||--o{ SHARE_GRANTS : shared_via
  POLICY_RULES ||--o{ MODERATION_RECORDS : matched
  AUDIT_LOGS }o--|| WORKSPACES : scoped

  PLANS ||--o{ QUOTAS : grants
  WORKSPACES ||--o{ QUOTAS : consumes
```

### 1.2 表清单与关键字段

> 约定：所有表 `id TEXT PRIMARY KEY` 用 `randomUUID().replace(/-/g,'')`（与现有 `uid()` 一致）；时间用 ISO8601 `TEXT`；枚举用 `TEXT` + CHECK/应用层校验（SQLite 无原生 enum）；JSON 存 `TEXT`。**新表统一带 `workspace_id`**，所有查询必须带 `workspace_id = ?`（同 `PRIVACY_HARDENING.md` 规则）。

#### A. 数字人

**digital_humans**（形象实体）

| 字段 | 类型 | 说明 |
|---|---|---|
| id | TEXT PK | |
| workspace_id | TEXT NOT NULL | |
| owner_id | TEXT NOT NULL | 创建者 user_id |
| name | TEXT NOT NULL | |
| description | TEXT | |
| kind | TEXT | `template` \| `photo` \| `video` \| `3d`（创建方式） |
| status | TEXT | `draft` \| `uploading` \| `processing` \| `ready` \| `failed` \| `frozen` \| `archived` |
| visibility | TEXT | `private` \| `team` \| `public` |
| current_asset_id | TEXT | 指向 `avatar_assets.id`（当前版本） |
| active_consent_id | TEXT | 指向 `consent_records.id`；模板形象为 NULL |
| cover_url | TEXT | 列表预览图（缩略） |
| preview_url | TEXT | 口型测试/循环预览 mp4 |
| test_status | TEXT | `none` \| `queued` \| `running` \| `passed` \| `failed`（口型测试） |
| tags_json | TEXT | `["知识口播","女性","正面半身"]` |
| group_name | TEXT | 分组（可空） |
| language | TEXT | 默认 `zh-CN` |
| aspect_ratios_json | TEXT | 支持画幅 `["9:16","16:9","1:1"]` |
| default_prompt_json | TEXT | 模板默认背景/BGM 配置 |
| engine | TEXT | 当前选用驱动 `jimeng_fast` \| `musetalk` |
| engine_meta_json | TEXT | 引擎产物指纹（模型版本、face bbox 等） |
| usage_count | INTEGER DEFAULT 0 | |
| frozen_reason | TEXT | 授权过期/下架原因 |
| created_at / updated_at / deleted_at | TEXT | 软删 `deleted_at` |
| search_text | TEXT | 小写拼接 name+tags+group，供 LIKE 搜索 |

**avatar_assets**（资产版本，每次上传/换素材生成新版本）

| 字段 | 类型 | 说明 |
|---|---|---|
| id | TEXT PK | |
| avatar_id | TEXT FK | digital_humans.id |
| workspace_id | TEXT | |
| version | INTEGER | 从 1 递增 |
| asset_type | TEXT | `image` \| `video` \| `template_ref` \| `mesh_3d` |
| source_object_key | TEXT | 对象存储原文件 key（私有桶） |
| poster_key | TEXT | 预览图 key |
| thumb_key | TEXT | 列表缩略图 key |
| mime | TEXT | `image/png` `video/mp4` |
| width / height / duration_ms / fps | INTEGER | 视频类必填 |
| sha256 | TEXT | 原始文件指纹，去重 + 审计 |
| face_count | INTEGER | 质检：人脸数（须=1） |
| face_bbox_json | TEXT | 驱动区域（MuseTalk 需要的 face box） |
| quality_score | REAL | 质检分（清晰度/正脸/遮挡/亮度） |
| qc_json | TEXT | 质检明细 `{checks:[{code,passed,detail}]}` |
| is_current | INTEGER | 0/1 |
| created_at | TEXT | |

**avatar_clone_jobs**（照片驱动/视频克隆/3D 生成）

| 字段 | 类型 | 说明 |
|---|---|---|
| id | TEXT PK | |
| avatar_id | TEXT FK | |
| workspace_id | TEXT | |
| kind | TEXT | `photo` \| `video` \| `3d` |
| status | TEXT | `queued` \| `validating` \| `extracting` \| `training` \| `ready` \| `failed` \| `cancelled` |
| progress | INTEGER | 0–100 |
| provider | TEXT | `jimeng` \| `heygen` \| `musetalk_prepare` \| `local_3d` |
| provider_job_id | TEXT | 外部任务 id |
| input_json | TEXT | `{asset_id, ratio, bg, prompt}` |
| output_json | TEXT | `{asset_id, poster_key, preview_key, face_bbox}` |
| error_code / error_message | TEXT | |
| retry_count | INTEGER DEFAULT 0 | |
| idempotency_key | TEXT UNIQUE | |
| credits_charged / refunded | INTEGER | |
| created_at / started_at / finished_at | TEXT | |

#### B. 音色

**voices**（音色实体；内置库与克隆音色同表，`source` 区分）

| 字段 | 类型 | 说明 |
|---|---|---|
| id | TEXT PK | |
| workspace_id | TEXT | 内置音色为 `__global__`（只读，不参与工作台过滤） |
| owner_id | TEXT | 内置为 `system` |
| source | TEXT | `builtin` \| `cloned` \| `designed`（文生音色，P2） |
| name | TEXT | |
| description | TEXT | |
| status | TEXT | `draft` \| `uploading` \| `qc_failed` \| `verifying` \| `training` \| `ready` \| `failed` \| `suspended` \| `revoked` \| `archived` |
| visibility | TEXT | `private` \| `team` \| `public` |
| language | TEXT | `zh-CN` / `en-US` / `ja-JP` / `yue-HK` … |
| gender | TEXT | `female` \| `male` \| `neutral` |
| age_feel | TEXT | `child` \| `young` \| `adult` \| `middle` \| `senior` |
| style | TEXT | `neutral` \| `news` \| `storytelling` \| `lively` \| `gentle` \| `authoritative` |
| emotion_tags_json | TEXT | `["happy","sad","angry","surprised","fearful","neutral","excited","calm"]`（表示支持的情绪） |
| supported_params_json | TEXT | `{emotion:true, intensity:true, speed:[0.5,2.0], pitch:[-12,12], pause_max_ms:2000, instruct_text:false, styles:["narration"]}` |
| params_schema_json | TEXT | 每个参数的合法范围与默认值（前端动态渲染控件） |
| provider | TEXT | 实际合成路由 `volc_tts` \| `elevenlabs` \| `minimax` \| `cosyvoice` \| `indextts2` |
| provider_voice_id | TEXT | 供应商侧 voice id（不暴露给前端，只回 `provider`） |
| preview_url | TEXT | 试听音频（30s 缓存） |
| preview_text | TEXT | 试听文案 |
| active_version_id | TEXT | 指向 `voice_versions.id` |
| active_consent_id | TEXT | 克隆音色必填 |
| is_favorite | INTEGER DEFAULT 0 | 当前用户收藏（简化：单用户放这；多用户用 `voice_favorites`） |
| usage_count | INTEGER DEFAULT 0 | |
| created_at / updated_at / deleted_at | TEXT | |
| search_text | TEXT | |

**voice_versions**（每次克隆成功/重新克隆生成新版本）

| 字段 | 类型 | 说明 |
|---|---|---|
| id | TEXT PK | |
| voice_id | TEXT FK | |
| workspace_id | TEXT | |
| version | INTEGER | |
| provider / provider_voice_id | TEXT | |
| clone_job_id | TEXT | 来源克隆任务 |
| model_fingerprint | TEXT | 模型名+版本+参数 hash |
| qc_json | TEXT | 训练后质检（试听相似度、稳定性） |
| status | TEXT | `active` \| `superseded` \| `revoked` |
| created_at | TEXT | |

**voice_samples**（训练/验证样本）

| 字段 | 类型 | 说明 |
|---|---|---|
| id | TEXT PK | |
| voice_id | TEXT FK | 上传阶段可先占位 voice(draft) |
| workspace_id | TEXT | |
| kind | TEXT | `enroll`（训练） \| `verify`（口令验证） \| `anti_spoof`（防重放挑战） |
| object_key | TEXT | 对象存储 key（私有桶，加密） |
| mime / size_bytes / duration_ms / sample_rate / channels | | |
| sha256 | TEXT | |
| qc_json | TEXT | 质检明细（见 §3.2） |
| qc_status | TEXT | `pending` \| `passed` \| `failed` |
| transcript | TEXT | ASR 结果（口令验证比对用） |
| speaker_count | INTEGER | 说话人数（声纹聚类估计） |
| snr_db | REAL | 信噪比 |
| stored_until | TEXT | 保留截止日（训练成功后默认 7 天删原文件；仅留哈希与质检） |
| deleted_at | TEXT | |
| created_at | TEXT | |

**voice_clone_jobs**（克隆任务）

| 字段 | 类型 | 说明 |
|---|---|---|
| id | TEXT PK | |
| voice_id | TEXT FK | |
| workspace_id | TEXT | |
| status | TEXT | `created` \| `uploading` \| `qc` \| `verifying` \| `queued` \| `training` \| `ready` \| `failed` \| `cancelled` |
| progress | INTEGER | |
| provider | TEXT | `elevenlabs` \| `volc` \| `minimax` \| `cosyvoice` \| `indextts2` |
| provider_job_id | TEXT | |
| sample_ids_json | TEXT | 参与样本 id |
| verify_phrase | TEXT | 随机口令文本 |
| verify_challenge_id | TEXT | 挑战 id（防重放） |
| verify_result_json | TEXT | `{asr_match, speaker_sim, liveness, passed}` |
| train_params_json | TEXT | `{language, style, emotion, denoise, remove_bg...}` |
| result_version_id | TEXT | 成功后的 `voice_versions.id` |
| error_code / error_message | TEXT | |
| retry_count | INTEGER DEFAULT 0 | |
| idempotency_key | TEXT UNIQUE | |
| credits_charged / refunded | INTEGER | |
| created_at / started_at / finished_at | TEXT | |

#### C. 授权与治理

**consent_records**（授权记录/授权链）

| 字段 | 类型 | 说明 |
|---|---|---|
| id | TEXT PK | |
| workspace_id | TEXT | |
| subject_type | TEXT | `voice` \| `avatar` \| `template_license` |
| subject_id | TEXT | 音色/数字人 id（`draft` 阶段可空，绑定后回填） |
| grantor_user_id | TEXT | 授权人（本人）user_id |
| grantor_name | TEXT | 姓名（用于协议抬头） |
| grantor_id_hash | TEXT | 证件号哈希（不存明文） |
| attestation | TEXT | `self`（本人） \| `authorized_agent`（代理人，需附材料） |
| scope_json | TEXT | `{purposes:["clone_voice","synthesize"], channels:["all"], territories:["CN"], max_duration_months:12}` |
| valid_from / valid_to | TEXT | 有效期；过期 → 资产 `frozen` |
| revocation_status | TEXT | `active` \| `revoked` \| `expired` |
| revoked_at / revoke_reason | TEXT | |
| proof_object_key | TEXT | 授权书/录音签名文件 key |
| signature_hash | TEXT | 签署内容（用户点击勾选时的协议版本+快照）HMAC |
| policy_version | TEXT | 协议版本（如 `consent-2026-12-01`） |
| ip / user_agent | TEXT | 签署上下文（审计用） |
| created_at | TEXT | |

**policy_rules**（规则引擎数据；内容审核/名人黑名单/版权/输出标识）

| 字段 | 类型 | 说明 |
|---|---|---|
| id | TEXT PK | |
| workspace_id | TEXT | `__global__` 为平台规则 |
| rule_key | TEXT UNIQUE | 如 `block_celebrities`、`deny_words_cn`、`max_synth_seconds` |
| kind | TEXT | `keyword` \| `regex` \| `llm_classifier` \| `blocklist` \| `throttle` \| `billing_guard` |
| scope | TEXT | `script` \| `voice` \| `avatar` \| `output` \| `all` |
| stage | TEXT | `pre_create` \| `pre_synth` \| `post_synth` |
| action | TEXT | `allow` \| `warn` \| `require_review` \| `block` \| `watermark` \| `freeze` |
| severity | INTEGER | 1–5 |
| enabled | INTEGER | |
| config_json | TEXT | 规则参数（词表 id、阈值、类别、匹配方式、豁免白名单） |
| version | INTEGER | |
| created_by / created_at / updated_at | TEXT | |

**moderation_records**（每次审核结果）

| 字段 | 类型 | 说明 |
|---|---|---|
| id | TEXT PK | |
| workspace_id | TEXT | |
| subject_type | TEXT | `script` \| `synthesis` \| `generated_asset` \| `voice_sample` \| `avatar_asset` |
| subject_id | TEXT | |
| stage | TEXT | `pre_synth` \| `post_synth` \| `pre_create` |
| decision | TEXT | `pass` \| `block` \| `review` \| `warn` |
| matched_rules_json | TEXT | `[{rule_id, rule_key, action, evidence}]` |
| provider | TEXT | `local` \| `volc_content` \| `aliyun_green` \| `llm` |
| provider_raw_json | TEXT | 脱敏后的原始响应（≤ 8KB） |
| score | REAL | |
| categories_json | TEXT | `["porn","violence","political","celebrity","private_info"]` |
| reviewer_id / review_note | TEXT | 人工复审（P2） |
| created_at | TEXT | |

**audit_logs**（不可变审计流水）

| 字段 | 类型 | 说明 |
|---|---|---|
| id | TEXT PK | |
| workspace_id | TEXT | |
| actor_id | TEXT | user_id 或 `system` |
| actor_role | TEXT | `owner` \| `admin` \| `editor` \| `viewer` \| `system` |
| action | TEXT | `voice.create` `voice.clone.submit` `voice.revoke` `avatar.create` `consent.sign` `consent.revoke` `synthesis.create` `synthesis.fail` `asset.download` `policy.update` `share.grant` … |
| target_type / target_id | TEXT | |
| result | TEXT | `ok` \| `denied` \| `failed` |
| reason_code | TEXT | 拒绝原因（如 `consent_expired`、`policy_block_celeb`） |
| meta_json | TEXT | 脱敏上下文（不含原文正文，最多存前 64 字 + hash） |
| ip_hash / ua_hash | TEXT | 哈希后存 |
| trace_id | TEXT | 关联 trace 模块 |
| created_at | TEXT | append-only，无 UPDATE/DELETE 权限 |

**share_grants**（共享/团队/公开授权）

| 字段 | 类型 | 说明 |
|---|---|---|
| id | TEXT PK | |
| workspace_id | TEXT | 资源所属台 |
| resource_type | TEXT | `voice` \| `avatar` \| `generated_asset` |
| resource_id | TEXT | |
| grantee_type | TEXT | `user` \| `workspace` \| `org` \| `link` |
| grantee_id | TEXT | user_id / workspace_id / org_id / link token id |
| permission | TEXT | `use`（可合成） \| `view` \| `edit` \| `admin` |
| granted_by | TEXT | |
| expires_at | TEXT | 可空 |
| revoked_at | TEXT | |
| created_at | TEXT | |

**plans / quotas**（套餐与额度）

**plans**：`id, code, name, price_fen, period(month|year|once), credits_per_period, quota_json {voice_clone_count, tts_chars, dh_seconds, storage_gb, max_resolution, concurrency}, features_json, enabled`

**quotas**（工作台/用户周期用量，按周期行累加）：

| 字段 | 说明 |
|---|---|
| id | PK |
| workspace_id | |
| plan_code | 当前生效套餐 |
| period_start / period_end | 周期 |
| limits_json | 从 plan 展开 `{voice_clone_count, tts_chars, dh_seconds, storage_bytes}` |
| used_json | `{voice_clone_count, tts_chars, dh_seconds, storage_bytes}`，原子增减在事务里 `json_set` 或读改写 |
| overage_policy | `block` \| `credits`（超出走积分） |
| updated_at | |

#### D. 合成与产物

**synthesis_tasks**（合成业务任务）

| 字段 | 类型 | 说明 |
|---|---|---|
| id | TEXT PK | |
| workspace_id | TEXT | |
| user_id | TEXT | |
| title | TEXT | |
| avatar_id / avatar_asset_id | TEXT | 可为空（纯音频/数字人口播区分） |
| voice_id / voice_version_id | TEXT | |
| mode | TEXT | `audio_only` \| `talking_head` \| `talking_head_bg` |
| script_text | TEXT | 最终文稿（原文） |
| emotion_script_json | TEXT | `EmotionScript`（§4.2） |
| tts_params_json | TEXT | `{emotion, intensity, speed, pitch, style, instruct}`（全局默认，段可覆盖） |
| video_params_json | TEXT | `{ratio:'9:16', resolution:'1080p', bg:{type,color,image_key}, subtitle:{enabled,style}, bgm:{key,volume}, watermark:{enabled,position}}` |
| status | TEXT | `draft` \| `quoted` \| `precheck_failed` \| `queued` \| `running` \| `partial_failed` \| `succeeded` \| `failed` \| `cancelled` \| `needs_review` |
| stage | TEXT | 当前阶段 `parse` \| `precheck` \| `tts` \| `lipsync` \| `compose` \| `postcheck` \| `done` |
| progress | INTEGER | 0–100 |
| estimated_seconds | REAL | 预计视频时长（由文稿字数/语速估算，TTS 后校正） |
| estimated_cost_json | TEXT | `{credits, provider_cost_fen, breakdown[]}` |
| credits_charged / refunded | INTEGER | |
| provider_tts / provider_driver | TEXT | 实际路由 |
| idempotency_key | TEXT UNIQUE | 客户端幂等键（`workspace_id + key` 唯一） |
| policy_snapshot_json | TEXT | 创建时的规则版本快照（防规则中途变更导致复现不一致） |
| output_asset_id | TEXT | 指向 `generated_assets.id` |
| error_code / error_message | TEXT | |
| legacy_job_id | TEXT | 若由 `/production` 升级而来，关联旧 `production_jobs.id` |
| created_at / started_at / finished_at | TEXT | |

**synthesis_steps**（流水线步骤，可重试与断点续跑的核心）

| 字段 | 类型 | 说明 |
|---|---|---|
| id | TEXT PK | |
| task_id | TEXT FK | |
| workspace_id | TEXT | |
| seq | INTEGER | 执行顺序 |
| step_key | TEXT | `parse` \| `precheck` \| `tts_seg:{segId}` \| `lipsync_seg:{segId}` \| `compose` \| `postcheck` \| `sign` |
| kind | TEXT | `llm` \| `tts` \| `lipsync` \| `ffmpeg` \| `moderation` \| `sign` |
| status | TEXT | `pending` \| `running` \| `retrying` \| `succeeded` \| `failed` \| `skipped` |
| attempt | INTEGER DEFAULT 0 | |
| max_attempts | INTEGER DEFAULT 3 | |
| input_json / output_json | TEXT | 每步产物（TTS 输出音频 key、耗时、字幕时间戳、lipsync 段 mp4 key） |
| idempotency_key | TEXT UNIQUE | `task_id + step_key`（或含分段内容 hash） |
| provider / provider_job_id | TEXT | |
| error_code / error_message | TEXT | |
| cost_fen | INTEGER | 供应商成本累计 |
| started_at / finished_at | TEXT | |

**generated_assets**（成片/音频/字幕产物）

| 字段 | 类型 | 说明 |
|---|---|---|
| id | TEXT PK | |
| workspace_id | TEXT | |
| task_id | TEXT FK | |
| asset_type | TEXT | `video` \| `audio` \| `poster` \| `subtitle` \| `emotion_script` |
| object_key | TEXT | 对象存储 key（私有桶 + CDN 签名） |
| mime / size_bytes / duration_ms | | |
| width / height / fps / bit_rate | | |
| sha256 | TEXT | |
| poster_key | TEXT | |
| subtitle_key | TEXT | srt |
| watermark_json | TEXT | `{visible:true, position:'top_right', text:'AI生成', opacity:0.7, implicit:true, manifest_id}` |
| signature_json | TEXT | `{alg:'HMAC-SHA256', key_id, signature, signed_at}`（内容来源标识） |
| manifest_json | TEXT | 内容凭证（谁、用何模型、何音色、何时、何规则） |
| library_item_id | TEXT | 导入素材库后的 `ip_materials.id`（若存在） |
| expires_at | TEXT | 下载链过期时间（不落库，签名时算） |
| deleted_at | TEXT | |
| created_at | TEXT | |

**idempotency_keys**（通用幂等表，覆盖创建类写接口）

`id TEXT PK, workspace_id, scope_key TEXT UNIQUE, request_hash TEXT, response_json TEXT, status (`in_progress`|`done`), created_at, expires_at`

### 1.3 状态机

**DigitalHuman**
```mermaid
stateDiagram-v2
  [*] --> draft: 创建
  draft --> uploading: 上传素材
  uploading --> processing: 上传完成+质检通过
  uploading --> failed: 质检/上传失败
  processing --> ready: 克隆/模板化成功+授权有效
  processing --> failed: 驱动准备失败
  failed --> uploading: 重新上传/重试
  ready --> frozen: 授权过期/撤销 或 规则冻结
  frozen --> ready: 授权续签
  ready --> archived: 用户归档
  archived --> draft: 恢复
  draft --> [*]: 删除(软删)
```
> 模板形象（`kind=template`）：`draft → ready` 直接跳过上传/克隆，仍可 `frozen`（模板下架）。`failed` 后重试新 `avatar_clone_jobs`，不改变实体 id。

**Voice**：`draft → uploading → qc → verifying → training → ready / failed`；`qc` 不过 → `qc_failed`（可补传样本回 `uploading`）；`ready → suspended`（平台风控）或 `revoked`（用户撤销/授权过期）；`revoked → archived`。

**SynthesisTask**：`draft → quoted → (precheck_failed) → queued → running → succeeded / partial_failed / failed / needs_review / cancelled`。
- `running` 中任何 step 失败且 `attempt < max_attempts` → 该 step `retrying`，task 保持 `running`，progress 不倒退（按已完成 step 权重）。
- 重试耗尽 → task `failed`（或 `partial_failed` 当已有可降级成片），资产可用时 `partial_failed` 仍暴露降级产物（无口型版音频视频）。
- `needs_review`：postcheck 命中 `require_review` 且配置为人工队列。

**Step**：`pending → running → succeeded / failed / retrying / skipped`；若 task 重入（resume），只把 `failed/retrying` 的 step 重置为 `pending`，`succeeded` 的 step 直接复用 `output_json`（**不重复调用供应商、不重复计费**）。

### 1.4 关键一致性与约束

- 唯一索引：`UNIQUE(workspace_id, name)`（voice/avatar 名称可重但提示）；`UNIQUE(task_id, step_key)`；`UNIQUE(workspace_id, idempotency_key)`。
- 外键级联：sqlite `PRAGMA foreign_keys = ON`；`digital_humans` 被 `synthesis_tasks` 引用时软删（`deleted_at`），硬删需先迁移引用。
- 计数：`usage_count` 用 `UPDATE ... SET usage_count = usage_count + 1` 原子语句；`quotas.used_json` 读写包在 `db.tx`。
- 版本指针：`current_asset_id` / `active_version_id` 与 `is_current` / `status='active'` 在事务中同步切换。

---

## 2. 数字人管理能力

### 2.1 创建方式

| 方式 | kind | 输入 | 质检点 | 后端处理 | 典型耗时 |
|---|---|---|---|---|---|
| 模板形象 | `template` | 模板 id（平台/团队公开 `digital_humans.kind=template` 行引用） | 模板许可有效 | 复制模板引用，直接 `ready`；`current_asset_id` 指向模板 `avatar_assets(asset_type=template_ref)` | 秒级 |
| 照片驱动 | `photo` | 单张正脸图（JPG/PNG/WEBP，≤10MB，短边 ≥512px） | 人脸数=1、人脸面积占比、清晰度（Laplacian 方差）、遮挡检测、合规（不在名人黑名单） | 生成缩略图/预览；调用驱动侧 `prepare`（火山即梦/HeyGen 直接可用；MuseTalk 需解算 face bbox） | 1–3 分钟 |
| 视频克隆 | `video` | 30 秒–3 分钟正脸视频（MP4/MOV，≤200MB，≥720p，≥25fps，单人，正面稳定） | 人脸命中率 ≥80%、音轨存在（可选）、无严重遮挡、镜头切换 ≤1 次、logo/水印检测 | 抽帧质检、识别稳定片段、生成训练素材（`avatar_clone_jobs` 可送 HeyGen / 本地模型 / 3D 重建） | 5–30 分钟（依赖供应商） |
| 3D 数字人（P2） | `3d` | 照片或多视角视频 | 人脸关键点、对称性 | 生成 3D 头部（如 HeadTTS/三维重建，暂不承诺具体供应商，接口预留） | 10 分钟+ |

上传约束：MIME 白名单 + 魔数校验（`ffprobe`/`image-size`），图片重编码（去 EXIF，转 WebP 缩略 + PNG 原图），视频转码为 H.264/AAC 私有原文件。

### 2.2 资产版本、预览、口型测试

- **版本**：每次重新上传或重新克隆，在 `avatar_assets` 插入 `version = max+1`，事务内把旧行 `is_current=0`，新行 `is_current=1`，`digital_humans.current_asset_id` 更新。`synthesis_tasks.avatar_asset_id` 固定引用当时版本，保证历史成片可复现。
- **预览**：`cover_url`（列表封面）、`preview_url`（5–10 秒循环打动人像，照片驱动可用静默微动或用 TTS 试听合成的小样）。预览由异步 job 生成，`preview_url` 为空时前端显示首帧 + 骨架。
- **口型测试**：`POST /avatars/:id/test-drive` 以固定文案 + 选定音色合成「5 秒测试片」（不计费或 0 积分，受 `throttle` 限流：每形象每小时 3 次），结果写 `digital_humans.test_status` 与一个 `generated_assets(asset_type=video)`（标记 `is_demo=1`，保留 7 天）。测试片复用合成流水线（`synthesis_tasks.mode='talking_head'` 可标记 `demo=true`）。
- **选择**：如果用户更换 `current_asset_id`，之前的口型测试状态重置为 `none`。

### 2.3 可见性、标签、搜索、删除/归档

- `visibility=private`：仅 `owner_id`；`team`：工作台 `members`（或 `share_grants(grantee_type=workspace, permission>=use)`）；`public`：P2 的公开形象库，需人工审核 + 模板授权，且禁止含任何真人授权过的个人形象（`active_consent_id IS NOT NULL` 的形象不可公开）。
- 标签：`tags_json` 文本数组 + `group_name`；列表筛选 `?tag=`、`?group=`、`?visibility=`、`?status=`、`?q=`（对 `search_text` 做 LIKE，命中后按 `usage_count DESC, updated_at DESC` 排序）。
- 删除：`DELETE` 软删（`deleted_at`），列表默认过滤；硬删（`?purge=1`，仅未引用过且超过 7 天）同时删除对象存储 key 与 `avatar_assets` 行，写 `audit_logs(action='avatar.purge')`。
- 归档：`status=archived`，不可用于新合成（前端隐藏，历史成片仍可查看）。授权过期/撤销时定时任务或惰性校验置 `frozen`，`frozen_reason='consent_expired'`。

### 2.4 接口（摘要，全量见 §7）

```
GET    /api/avatars?workspace_id=&q=&tag=&visibility=&status=&cursor=
POST   /api/avatars                   {name, kind, template_id?, tags?, visibility?, description?}
POST   /api/avatars/:id/assets        multipart(file) 或 {template_id}
POST   /api/avatars/:id/clone         {asset_id, mode:'photo'|'video'|'3d'}
POST   /api/avatars/:id/test-drive    {voice_id, text?, ratio?}
GET    /api/avatars/:id
PATCH  /api/avatars/:id               {name, tags, group_name, visibility, status}
DELETE /api/avatars/:id?purge=1
GET    /api/avatars/:id/assets
POST   /api/avatars/:id/assets/:assetId/activate
```

---

## 3. 音色管理能力

### 3.1 内置音色库与我的克隆音色

- 同一 `voices` 表，`source='builtin'` 且 `workspace_id='__global__'`。列表接口 `GET /api/voices?workspace_id=W&scope=all|builtin|mine`：
  - `builtin`：`WHERE source='builtin'`（不需要 workspace 过滤）
  - `mine`：`WHERE workspace_id='W' AND source='cloned' AND deleted_at IS NULL`（或 `source='builtin'` 不可复制）
- 内置音色首批建议（MVP 用云 TTS 的现成音色映射）：
  - 火山 TTS：通用女声/温柔淑女/活泼女声/知性女声/通用男声/新闻男声/情感男声/东北老铁等，每行一条 `voices`（`provider='volc_tts'`, `provider_voice_id` 为火山音色编码）。
  - ElevenLabs：预设音色（按需按 key 拉取后写入种子）。
  - CosyVoice：`中文女/中文男/日语男/粤语女/英文女/英文男/韩语女` 等。
- 每个内置音色必须带 `supported_params_json`（是否支持情绪/强度/语速/instruct），前端只展示受支持的控件。
- 收藏：简化 `voices.is_favorite`（单用户）；多用户时用 `voice_favorites(user_id, voice_id)`，本文多用户直接建表 `voice_favorites` 避免迁移。

### 3.2 试听

- `POST /api/voices/:id/preview` `{text?, emotion?, intensity?, speed?}`：用 `preview_text`（默认 `"大家好，欢迎来到我的频道，今天想和你聊聊这个话题。"`，≤60 字）合成 10–20 秒音频，结果缓存到对象存储 `tts_preview/{voice_id}/{params_hash}.mp3`，24h 内重复请求直接 302 到签名 URL。
- 内置音色试听可预生成；克隆音色训练完成后自动生成一条 `preview_url`。
- 批量试听：列表页 hover 播放 `preview_url`，不触发合成；只有点击「换情绪试听」才调 `preview` API。

### 3.3 克隆流程（问卷 → 质检 → 口令验证 → 训练 → 可用）

```mermaid
flowchart LR
  A[创建 draft voice<br/>填名称/语言/风格] --> B[上传样本 1..N<br/>录入授权信息]
  B --> C{单样本质检}
  C -- 失败 --> B
  C -- 通过 --> D[授权签发 consent_record<br/>+ 生成随机口令]
  D --> E[录制/上传口令验证音频]
  E --> F{ASR 文本比对 ≥0.9<br/>声纹相似度 ≥阈值<br/>liveness 通过}
  F -- 失败 3 次 --> X[qc_failed/failed<br/>退分]
  F -- 通过 --> G[提交克隆 job<br/>预扣费]
  G --> H[provider training<br/>轮询/webhook]
  H -- 成功 --> I[voice_versions active<br/>生成试听/质检]
  I --> J[voice ready]
  H -- 失败 --> K[voice failed / 退分]
```

**样本质检项（`voice_samples.qc_json.checks`）**

| 检查 | 规则 | 失败码 |
|---|---|---|
| 时长 | 训练样本总有效时长 30s–5min（单条 5s–60s，建议 3–5 条）；口令验证 3–15s | `qc.duration_too_short/long` |
| 格式 | WAV/MP3/M4A，采样率 ≥16kHz（推荐 44.1kHz），单声道优先；≤50MB/条 | `qc.format/sample_rate` |
| 信噪比 | 估计 SNR ≥ 20 dB；峰值削波比例 <0.1% | `qc.low_snr/clipping` |
| 静音/有效语音 | VAD 后有效语音占比 ≥60%；静音前后裁掉 | `qc.silence_ratio` |
| 说话人数 | 声纹聚类后 `speaker_count == 1` | `qc.multiple_speakers` |
| 背景 | 检测明显背景音乐/人声 → 拒绝；**降噪**：轻微环境噪（SNR 20–25）用 RNNoise/轻量降噪后重新质检，重噪直接拒 | `qc.background_music` |
| 内容 | ASR 文本为空/乱码/含指令性内容拒绝；与授权人声明不符（P2 人工） | `qc.no_speech` |
| 重复样本 | 与已上传样本 `sha256` 重复或声学相似度过高提示 | `qc.duplicate` |

> 设计取舍：**降噪只在轻度噪音时自动处理，重噪直接提示重录**，避免降噪把音色特征洗掉。质检用 Python（`apps/agent` 或 `apps/api/scripts/voice_qc.py`）异步执行 + 结果回写，Nest 只做编排。

**口令验证**：`voice_clone_jobs.verify_phrase` 生成随机 8–12 字中文口令（如「欢迎来到元弈梦媒，今天天气不错」），要求授权人本人朗读；ASR（复用现有 `/api/transcribe` 或 cron）比对文本（归一化后 WER ≤0.1），声纹相似度（与训练样本 embedding 余弦 ≥0.75），并做「挑战新鲜度/liveness」检查（随机口令无法预录，可选 P2 活体检测）。验证记录写 `verify_result_json`。

**提交训练**：`POST /api/voices/:id/clone` 校验：至少 1 条 `enroll` 样本通过质检 + 1 条 `verify` 通过 + `consent_record` active。扣费 `quote('voice_clone')`；成功后写 `voice_versions` + 更新 `voices.active_version_id/status=ready`；失败写 `voice_clone_jobs.status=failed/error_code` 并 `billing.refund`。

### 3.4 元数据与情感控制接口

**Voice 元数据**：`language`, `gender`, `age_feel`, `style`, `emotion_tags_json`, `supported_params_json`, `params_schema_json`。情感标签的规范集合（与脚本解析对齐）：
`neutral, happy, sad, angry, fearful, surprised, excited, calm, gentle, serious, humorous, whisper, urgent`。

**情感控制参数**（`EmotionScript` 全局 `tts_params`）：`emotion`、`intensity`（0–1）、`speed`（0.5–2.0）、`pitch`（-12..+12 semitone）、`pause_before_ms/pause_after_ms`、`style`（`narration|conversation|news|storytelling`）、`instruct`（自由文本，给 CosyVoice / IndexTTS2 这类 instruct 模型）。各供应商能力矩阵：

| Provider | emotion | intensity | speed | pitch | pause | instruct | 备注 |
|---|---|---|---|---|---|---|---|
| volc_tts（火山） | ✅ 枚举 | △ 部分音色 | ✅ | ✅ | ✅ | ❌ | 中文首选，枚举映射表维护在适配层 |
| elevenlabs | ✅（v3 audio tags / 情感标签有限） | △ | ✅ | △ | ✅ | △ prompt 风格 | 多语言强 |
| minimax speech-02 | ✅（emotion 枚举） | △ | ✅ | ✅ | ✅ | ❌ | 中文好，克隆开放 |
| cosyvoice（阿里/自托管） | △ | ❌ | ✅ | ✅ | ✅ | ✅ `instruct_text` | instruct 方式控制情绪最强 |
| indextts2（自托管） | ✅ 通过 instruct | △ | ✅ | ✅ | ✅ | ✅ | 开源中文强，需 GPU |

图例：✅ 原生支持；△ 需适配（映射/有限）；❌ 不支持。适配层对不支持的参数**软降级**并在响应 `applied_params` 中回报实际生效项（前端不报错，仅提示）。

### 3.5 版本与重新克隆、撤销与删除

- 重新克隆：`POST /api/voices/:id/reclone` 会新建 `voice_clone_jobs`（同 voice），成功后新增 `voice_versions(version=max+1, status='active')`，旧版本置 `superseded`；`voices.active_version_id` 切换。历史合成任务引用旧 `voice_version_id` 仍可播放/复现。
- 撤销：`POST /api/voices/:id/revoke`（用户表示不再授权）→ `voices.status='revoked'`，所有 `voice_versions.status='revoked'`，`consent_records.revocation_status='revoked'`，调用供应商删除克隆模型（尽力而为，记录 `provider_delete_status`），删除对象存储样本，写审计；引用该音色的历史成片保留但禁止再合成。
- 删除：软删 `deleted_at`；若为克隆音色，等价于撤销 + 隐藏；硬删仅在无 active 版本时允许。
- 内置音色不可删除，只能停用（`enabled=0`）。

---

## 4. 文案到成片流水线

### 4.1 端到端流程

```mermaid
flowchart TD
  S0[文稿输入<br/>粘贴/成稿模块/一句话成链] --> S1[1. 解析情感脚本<br/>LLM → EmotionScript]
  S1 --> S2[2. 合成前闸门<br/>内容审核+授权+黑名单+额度+预估费用]
  S2 -- block --> B[拒绝并记录 ModerationRecord<br/>不扣费]
  S2 -- pass --> S3[3. TTS 合成<br/>按段并发/串行 → wav + 时间戳]
  S3 --> S4[4. 音频后处理<br/>VAD/响度归一/静音裁剪/拼接]
  S4 --> S5[5. 唇形驱动<br/>按分段调用 AvatarDriver]
  S5 -- 全部失败 --> F[降级：无口型成片<br/>音频+静态形象+字幕+动效]
  S5 -- 成功/部分 --> S6[6. 合成/字幕/BGM/水印]
  F --> S6
  S6 --> S7[7. 合成后闸门<br/>输出审核+显式水印+隐式标识+签名]
  S7 --> S8[8. 入库 GeneratedAsset<br/>+ 导入素材库 + 回调]
```

### 4.2 情感脚本数据结构（SSML-like JSON）

```jsonc
// synthesis_tasks.emotion_script_json
{
  "version": 1,
  "language": "zh-CN",
  "total_chars": 182,
  "estimated_duration_ms": 47000,
  "segments": [
    {
      "id": "seg_001",
      "text": "你有没有发现，最近身边做AI视频的人越来越多了？",
      "emotion": "surprised",
      "emotion_intensity": 0.7,
      "rate": 1.05,
      "pitch": 0,
      "volume": 1.0,
      "pause_before_ms": 0,
      "pause_after_ms": 320,
      "emphasis": [{ "text": "AI视频", "level": "strong" }],
      "instruct": "用略带惊讶的语气，像跟朋友聊天",
      "subtitle": "你有没有发现，最近身边做 AI 视频的人越来越多了？",
      "est_ms": 5200
    },
    {
      "id": "seg_002",
      "text": "其实，做一条能爆的口播视频，只要三步。",
      "emotion": "calm",
      "emotion_intensity": 0.5,
      "rate": 0.98,
      "pause_before_ms": 120,
      "pause_after_ms": 400,
      "emphasis": [{ "text": "三步", "level": "medium" }],
      "instruct": "放慢一点，给出结论的语气"
    }
  ],
  "global": {
    "tts_params": { "speed": 1.0, "volume": 1.0, "style": "narration" },
    "voice_id": "v_xxx",
    "max_segment_chars": 80
  }
}
```

**LLM 解析 Prompt 约束**（放 `apps/api/src/synthesis/prompts/emotion_parse.ts`，可版本化）：
- 输入：完整文稿、可选「全局情绪基调」、目标时长。
- 输出严格 JSON（用 JSON schema / 校验失败重试 1 次）；禁止改写原文，只做断句与标注；段落切分规则：按标点断成 ≤60–80 字的口播句；数字/英文转写文本另存 `normalized_text` 供 TTS 用（避免多音字读错），字幕用 `subtitle`。
- 情绪只能取 §3.4 规范集合；`intensity ∈ [0,1]`；`rate ∈ [0.8,1.2]`；`emphasis` 不超过每段 2 处。
- 免费/低成本模式：LLM 不可用时用规则兜底（逗号/句号 → 停顿；感叹号 → `excited/intensity 0.6`；问号 → `surprised 0.4`），保证流水线不依赖 LLM 可用性。

### 4.3 步骤、重试点、幂等、费用预估、进度、降级

| # | step_key | 组件 | 输入 | 输出 | 幂等键 | 最多尝试 | 失败处理 |
|---|---|---|---|---|---|---|---|
| 1 | `parse` | `EmotionParser`（LLM） | `script_text` + 基调 | `emotion_script_json` | `task:{id}:parse:v{hash(script)}` | 2 | LLM 失败 → 规则兜底 |
| 2 | `precheck` | `SynthesisGate` | script + voice/avatar + consent | `{decision, rules, estimate}` | `task:{id}:precheck` | 1 | block → `precheck_failed`，不扣费 |
| 3 | `tts_seg:{segId}` | `TTSProvider.synthesize` | segment + params + voice_version | `{audio_key, duration_ms, word_timestamps, cost_fen}` | `task:{id}:tts:{segId}:{hash(text+params+voice_version)}` | 3 | 该段换备用 provider 重试；仍失败 → 任务失败（或 `skip` 生成静音占位 + 标记 partial，P1） |
| 4 | `audio_post` | ffmpeg 后处理 | 各段音频 | `full.wav` + 合并时间戳 | `task:{id}:audio_post` | 2 | ffmpeg 失败重跑；时间戳缺失则用 ASR 对齐 |
| 5 | `lipsync_seg:{segId}` | `AvatarDriver` | 分段音频（≤驱动上限，如即梦 <15s）+ 形象素材 | 段 mp4 | `task:{id}:lipsync:{segId}:{hash(audio_key+avatar_asset_id+driver)}` | 2 | 单段重试；全部失败 → **降级：静态形象 + 音频 + 字幕 + 轻微 Ken Burns 动效**，`partial_failed` / `succeeded(degraded=true)` |
| 6 | `compose` | ffmpeg | 段 mp4/图片 + 字幕 + BGM + 水印 + 画幅 | `final.mp4` / `.srt` / poster | `task:{id}:compose:v{hash(all inputs)}` | 2 | 失败重试；分段拼接用 concat demuxer 硬切 + 重编码关键帧 |
| 7 | `postcheck` | `PostGate` | final.mp4 + manifest | moderation decision + signature | `task:{id}:postcheck` | 1 | 审核不通过不发布；签名失败重试 |
| 8 | `finalize` | 入库 + 计费结算 | 上述产物 | `generated_assets` 行 | `task:{id}:finalize` | 1 | 幂等 upsert |

**切分规则**：见 §5 驱动约束。即梦快速模式音频建议 <15s、并发 1、RTF≈20 → 将 `EmotionScript.segments` 合并为 ≤12 秒的块（按 `est_ms` 累加，单段超过 12s 也需按句再切），块为驱动单元，块内保持时间戳偏移。

**幂等**：
- 创建：`Idempotency-Key` 请求头 + `synthesis_tasks.idempotency_key` 唯一约束；重复提交返回已有任务（不重复扣费）。
- 步骤：`synthesis_steps.idempotency_key` 唯一；执行器先 `SELECT` 已有 `succeeded` 步骤直接复用 `output_json`，不调外部。
- 供应商侧幂等：`TTSProvider.synthesize` / `AvatarDriver.submit` 传 `request_id`（用 step 幂等键），供应商不支持时本地记录 `provider_job_id` 防重复轮询；webhook 回调先按 `provider_job_id + step_key` 去重。
- 断点续跑：进程重启后 `TaskRunner.resumePending()` 扫 `synthesis_tasks.status IN ('queued','running')` 与 `synthesis_steps.status IN ('running','retrying')`（`started_at` 超 5 分钟视为卡死，重新入队，attempt+1）。

**费用预估（quote 示例）**：`POST /api/syntheses/quote`

```jsonc
// request
{ "workspace_id": "w1", "mode": "talking_head",
  "script_text": "……182 字……", "voice_id": "v1", "avatar_id": "a1",
  "emotion_script": { /* 可选：已带段标注 */ "segments": [ { "text": "...", "est_ms": 5200 } ] },
  "video_params": { "ratio": "9:16", "resolution": "1080p", "bgm": { "key": "bgm_001" } } }
// response
{
  "kind": "synthesis", "credits": 132,
  "breakdown": [
    { "label": "情感脚本解析（LLM）", "credits": 2 },
    { "label": "语音合成 182 字 × 0.25 积分/字", "credits": 46 },
    { "label": "数字人口播 47 秒 × 1.5 积分/秒", "credits": 71 },
    { "label": "字幕/BGM 合成", "credits": 13 }
  ],
  "estimated_duration_ms": 47000,
  "estimated_provider_cost_fen": 47,   // 仅运营可见（admin）或脱敏
  "quota": { "dh_seconds_remaining": 300, "tts_chars_remaining": 20000 }
}
```
> 积分单价为占位，按毛利模型调整（单位：积分；1 积分 ≈ 0.1 元）。免费/会员折扣：`quote(kind, params, member)` 沿用，会员合成 8 折。

**进度回报**：按权重加权：`parse 3%, precheck 2%, tts 30%(按段数均分), audio_post 5%, lipsync 40%(按块数均分), compose 15%, postcheck+finalize 5%`。写入 `synthesis_tasks.progress` 与 `synthesis_steps`；WS/SSE 推送 `GET /api/syntheses/:id/events`（Nest `@Sse`）为主，前端兜底 2s 轮询（沿用 `production.vue` 的 `setInterval` 模式，但接入 `useProgressCenter` 统一）。事件示例：`{type:'step', step:'lipsync_seg:seg_003', progress:52, message:'口型驱动 3/5'}`。

**失败降级**：
1. 驱动单块失败 → 重试 2 次（同 provider）→ 换备用驱动 → 仍失败：该块用静态形象 + 轻微缩放动效替代（`step.status='skipped'`, `output_json.degraded=true`）。
2. 降级比例 >50% 或 `compose` 明确失败 → 任务 `partial_failed`，提示用户可只下载音频无口型版或重试。
3. TTS 全失败 → 任务 `failed`，全额退分。
4. 视频总时长超过上限（如 10 分钟）→ 创建时直接 `precheck_failed`（`policy_rule`：`max_synth_seconds`）。

---

## 5. 合规闸门集成

### 5.1 三道闸门

| 阶段 | 触发点 | 检查项 | 失败动作 |
|---|---|---|---|
| **创建时** | 上传样本/照片/视频、提交克隆、提交合成前 | consent 是否存在且 `active`、未过期、scope 含用途、`subject_id` 与资产匹配；模板形象许可；黑名单（名人/政治人物/敏感人物） | 422 `consent_required` / `consent_expired` / `consent_scope_mismatch`；写 `audit_logs(result='denied')`；不扣费 |
| **合成前（precheck）** | 创建 `synthesis_tasks` 后、TTS 之前 | 文稿内容审核（本地敏感词 + LLM 分类 + 可选阿里绿网/火山内容安全）；音色/形象状态 `ready` 且未冻结；名人/黑名单（LLM 实体识别 + 词表）；额度/限流；规则版本快照 | `block` → `precheck_failed` 全额退分；`require_review` → `needs_review` 人工队列；`warn` → 继续并记录 |
| **合成后（postcheck）** | 成片生成后、入库前 | 对最终视频抽帧 + 字幕/音轨审核（防止 TTS/视频模型引入偏差）；显式水印校验；写入隐式标识（`manifest.json` + 视频 metadata + 内容签名）；审计日志 | 不通过 → 成片标记 `blocked` 不入库/不返回下载链接，任务 `failed`（退分） |

### 5.2 规则引擎

```ts
// apps/api/src/synthesis/policy.types.ts
export type PolicyStage = 'pre_create' | 'pre_synth' | 'post_synth';
export type PolicyAction = 'allow' | 'warn' | 'require_review' | 'block' | 'watermark' | 'freeze';

export interface PolicyContext {
  workspaceId: string;
  subjectType: 'voice' | 'avatar' | 'script' | 'synthesis' | 'asset';
  subjectId?: string;
  text?: string;                 // 文稿/字幕/ASR 文本
  avatarKind?: 'template'|'photo'|'video'|'3d';
  isPublicFigureCandidate?: boolean;
  consent?: ConsentSnapshot | null;
  durationSec?: number;
  chars?: number;
  actorId: string;
}

export interface PolicyRule {
  id: string; workspaceId: string; ruleKey: string;
  kind: 'keyword'|'regex'|'llm_classifier'|'blocklist'|'throttle'|'billing_guard';
  scope: 'script'|'voice'|'avatar'|'output'|'all';
  stage: PolicyStage; action: PolicyAction; severity: 1|2|3|4|5;
  enabled: boolean; config: Record<string, unknown>; version: number;
}

export interface PolicyDecision {
  decision: 'pass' | 'block' | 'review' | 'warn';
  matched: Array<{ ruleId: string; ruleKey: string; action: PolicyAction; evidence: string }>;
  rulesVersion: string;           // 本次评估所用规则快照 hash
}
```

**执行逻辑**（`PolicyEngine.evaluate(ctx): Promise<PolicyDecision>`）：
1. 按 `stage + scope ∈ {ctx.scope,'all'} + enabled=1` 取规则（缓存 60s，`policy_rules.version` 变更失效）。
2. 按 `severity DESC, id` 顺序执行；任一 `block` 立即短路返回 `block`；`require_review` 记录但不短路（除非同时 block）；`warn` 累积。
3. `keyword`：Aho-Corasick 或简单 `includes`（词表 ≤1 万条，按首字 hash 索引）；`regex`：校验正则合法性（长度 ≤200，防 ReDoS：预编译 + 超时）；`llm_classifier`：调用 `AiService` 结构化输出 `{category, score, reason}`，仅当 score ≥ config.threshold 触发；`blocklist`：比对 `config_json.entries`（`{name, aliases[], type:'celebrity'|'banned_person', evidence_url}`）；`throttle`：按 workspace+action 计数（滑动窗口）。
4. 写 `moderation_records`（stage, subject, decision, matched_rules_json, provider_raw_json 脱敏）。

**授权有效性校验** `SynthesisGate.checkConsent(asset)`：
- 模板形象：`asset.kind='template'` 且模板许可 `active`（`consent_records.subject_type='template_license'`）→ 通过。
- 真人形象/克隆音色：`active_consent_id` 存在 → `revocation_status='active'` → `now < valid_to` → `scope_json.purposes` 包含当前用途（`synthesize`）→ `scope_json.max_duration_months` 不超（按授权起始计算）→ 通过，否则 `block` 并置资产 `frozen`（`frozen_reason` 明确）。

**内容审核供应商适配**：`ModerationProvider` 接口 `check(input: {text?, imageKeys?, videoKey?}): Promise<{categories, score, raw}>`；本地实现（词表 + 正则 + LLM）+ 可选 `volc_content` / `aliyun_green`（P1）。外部审核与本地规则合并：任一 block 即 block。

### 5.3 输出标识

- **显式水印**：成片右上角或右下角固定位置叠加 `AI生成`（半透明、可配置位置/透明度/字号，`video_params.watermark`），ffmpeg `drawtext`（字体用系统 Noto Sans CJK；兼容 `production_render.py` 的 `find_font()` 思路）。水印在 `compose` 步骤烧录，不可通过 `watermark.enabled=false` 关闭（平台规则 `watermark` 强制，仅企业白名单可调样式）。
- **隐式标识**：写入两处：① `generated_assets.manifest_json`（JSON 凭证：生成器、模型、任务 id、时间、音色/形象 id、授权 id、规则版本、内容 hash）；② 视频容器 metadata `comment`/`description` 字段（ffmpeg `-metadata comment=<json>` 或 sidecar manifest 同目录）；P2 引入 C2PA 标准（`c2pa-node`）做可验证内容凭证。
- **内容签名**：`signature_json = {alg:'HMAC-SHA256', key_id, signature: hmac(sha256(video_sha256 + manifest_hash), key)}`，密钥用 `security/keys.ts` 的现有 key 轮换体系；提供 `GET /api/syntheses/:id/verify` 校验成片未被篡改。
- **审计日志**：`audit_logs` 记录每次闸门评估结果（`action='policy.evaluate'`）、授权签发/撤销、资产下载、策略变更。`audit_logs` 只允许 INSERT + SELECT，禁止应用层 UPDATE/DELETE。

---

## 6. 技术选型与适配层

### 6.1 接口定义

```ts
// apps/api/src/voice/providers/tts-provider.interface.ts
export interface TtsSynthesizeRequest {
  requestId: string;                 // 幂等键（step idempotency_key）
  text: string;                      // 已归一化（数字/多音字按 lexicon 处理）
  language: string;                  // zh-CN
  voiceRef: { providerVoiceId: string; versionFingerprint?: string };
  params: {
    emotion?: string;                // 规范标签，适配层负责映射
    emotionIntensity?: number;       // 0..1
    speed?: number;                  // 0.5..2.0
    pitch?: number;                  // -12..12
    volume?: number;                 // 0..2
    style?: 'narration'|'conversation'|'news'|'storytelling';
    instruct?: string;               // 仅 instruct 模型
    pauseBeforeMs?: number;
    pauseAfterMs?: number;
    sampleRate?: 16000|22050|24000|44100|48000;
    outputFormat?: 'wav'|'mp3'|'ogg';
  };
  emphasis?: Array<{ text: string; level: 'strong'|'medium' }>;
}
export interface TtsSynthesizeResponse {
  provider: string;
  audioUrl?: string;                 // 已上传对象存储后的 key/URL（优先）
  audioBase64?: string;              // 小音频时备用
  audioKey?: string;
  durationMs: number;
  wordTimestamps?: Array<{ text: string; startMs: number; endMs: number }>;
  appliedParams: Partial<TtsSynthesizeRequest['params']>; // 实际生效项
  raw?: unknown;                     // 脱敏后
  costFen?: number;
}

export interface TTSProvider {
  readonly id: string;               // 'volc_tts' | 'elevenlabs' | 'minimax' | 'cosyvoice' | 'indextts2'
  readonly capabilities: {
    languages: string[]; emotions: string[]; styles: string[];
    emotionIntensity: boolean; pitch: boolean; instruct: boolean;
    maxCharsPerRequest: number; maxConcurrent: number;
  };
  synthesize(req: TtsSynthesizeRequest): Promise<TtsSynthesizeResponse>;
  // 长文本异步型（部分供应商）可选实现：
  submitAsync?(req: TtsSynthesizeRequest): Promise<{ providerJobId: string }>;
  pollAsync?(providerJobId: string): Promise<{ status: 'queued'|'running'|'succeeded'|'failed'; result?: TtsSynthesizeResponse; error?: string }>;
  cancel?(providerJobId: string): Promise<void>;
  healthCheck(): Promise<{ ok: boolean; latencyMs?: number; detail?: string }>;
}

// apps/api/src/voice/providers/voice-clone-provider.interface.ts
export interface VoiceCloneRequest {
  requestId: string;
  name: string;
  language: string;
  samples: Array<{ audioKey: string; durationMs: number; mime: string; transcript?: string }>;
  verifySample?: { audioKey: string; phrase: string };
  params: { description?: string; style?: string; emotionTags?: string[]; denoise?: boolean; removeBackgroundNoise?: boolean };
  consent: { consentId: string; grantorUserId: string; policyVersion: string };
}
export interface VoiceCloneResult {
  provider: string;
  providerVoiceId: string;
  modelFingerprint: string;
  previewKey?: string;
  status: 'ready'|'training';
  raw?: unknown;
}
export interface VoiceCloneProvider {
  readonly id: string;
  readonly capabilities: { languages: string[]; minSampleSec: number; maxSampleSec: number; instantClone: boolean; maxSamples: number };
  submit(req: VoiceCloneRequest): Promise<{ providerJobId: string; status: 'queued'|'training'|'ready'; result?: VoiceCloneResult }>;
  poll(providerJobId: string): Promise<{ status: 'queued'|'training'|'ready'|'failed'; result?: VoiceCloneResult; error?: string; progress?: number }>;
  cancel(providerJobId: string): Promise<void>;
  deleteVoice(providerVoiceId: string): Promise<{ ok: boolean }>;
  healthCheck(): Promise<{ ok: boolean; detail?: string }>;
}

// apps/api/src/digital-human/drivers/avatar-driver.interface.ts
export interface AvatarDriverSubmitRequest {
  requestId: string;
  avatarAsset: { assetType: 'image'|'video'|'template_ref'; sourceKey: string; faceBbox?: [number,number,number,number]; posterKey?: string };
  audio: { audioKey: string; durationMs: number; sampleRate: number };
  output: { ratio: '9:16'|'16:9'|'1:1'; resolution: '480p'|'720p'|'1080p'; fps?: 25|30; format: 'mp4' };
  options?: { background?: { type: 'color'|'image'|'video'|'transparent'; value?: string }; faceEnhance?: boolean; headMotion?: boolean; maxDurationSec?: number };
}
export interface AvatarDriverJob {
  provider: string; providerJobId: string;
  status: 'queued'|'running'|'succeeded'|'failed';
  progress?: number; videoKey?: string; durationMs?: number; error?: string; costFen?: number;
}
export interface AvatarDriver {
  readonly id: string;               // 'jimeng_fast' | 'heygen' | 'musetalk' | 'did' | ...
  readonly capabilities: { modes: Array<'image'|'video'|'template'>; maxDurationSec: number; resolutions: string[]; ratios: string[]; maxConcurrent: number; supportsWebhook: boolean; estRtf: number; estCostFenPerSec: number };
  submit(req: AvatarDriverSubmitRequest): Promise<AvatarDriverJob>;
  poll(providerJobId: string): Promise<AvatarDriverJob>;
  cancel(providerJobId: string): Promise<void>;
  // 可选：webhook 解析（火山/ HeyGen 回调）
  handleWebhook?(headers: Record<string,string>, body: unknown): Promise<{ providerJobId: string; status: AvatarDriverJob['status']; videoKey?: string; error?: string } | null>;
  healthCheck(): Promise<{ ok: boolean; detail?: string }>;
}
```

### 6.2 供应商与路由

**TTS / 克隆首推**：火山引擎豆包 TTS（中文最稳、情绪枚举全、成本低、国内低延迟）；多语言/海外用 ElevenLabs；自托管走 CosyVoice（instruct 情感控制强）或 IndexTTS2（GPU）。

**驱动首推**：MVP 用火山即梦数字人快速模式（`jimeng_fast`，文档最全、1 元/秒、480p、单段短）；P1 自托管 MuseTalk（MIT，本地 GPU，成本低）；HeyGen/D-ID 作为 premium 高表现力备选（按用户套餐开放）。

**路由策略**（`ProviderRouter`，每次调用按 `route_policy` 选）：

```ts
interface RouteInput {
  kind: 'tts' | 'voice_clone' | 'avatar_driver';
  workspaceId: string; planCode: string;
  language: string; emotionNeeded?: boolean; instructNeeded?: boolean;
  durationSec?: number; mode?: 'talking_head'|'audio_only';
  preferLocal?: boolean; qualityTier?: 'standard'|'premium';
}
interface RouteResult { provider: string; reason: string; fallbacks: string[]; estimatedCostFen: number; }
```

规则（TTS）：
1. `language != 'zh-CN'` 或多语言混合 → `elevenlabs`（若配置）；否则 `volc_tts`。
2. 需要 `instruct` 且中文 → `cosyvoice`（自托管可用）或 `volc_tts` 软降级（忽略 instruct）。
3. 中文默认 `volc_tts`，超时/错误率 >5%（滚动 5 分钟）→ 切 `minimax` 或 `cosyvoice` / `indextts2`。
4. `qualityTier=premium`（高级会员/付费）可选 `elevenlabs` 多语言；`standard` 一律国内云。
规则（驱动）：
1. `mode=audio_only` 不走驱动。
2. 默认 `jimeng_fast`；分段 ≤12s；`resolution=1080p` 或时长 >5 分钟且 GPU 可用 → `musetalk`；自托管优先用 `musetalk`。
3. `jimeng_fast` 连续失败 2 次或队列等待 >10 分钟 → 备选 `musetalk`（若健康）→ `heygen`（premium）。
4. 成本路由：云单价（分/秒）✕ 估算秒数 vs 本地 GPU 折旧单价（可配 `LOCAL_GPU_COST_FEN_PER_SEC`）取低，但当用户选 premium 时不考虑成本。

**熔断/健康**：`providers.health`（内存态 + 每 60s 探测）→ `OPEN/HALF_OPEN/CLOSED`；`OPEN` 跳过该 provider 直接 fallback；每次调用记 `provider_call_logs`（provider、kind、latency_ms、ok、cost_fen、error_code）用于路由统计。

**配置**（`workspace_settings.provider_config_json` 可覆盖默认 + 服务端环境变量密钥）：
```jsonc
{
  "tts": { "default": "volc_tts", "fallbacks": ["minimax","cosyvoice"], "premium": "elevenlabs" },
  "voice_clone": { "default": "volc_voice_clone", "fallbacks": ["elevenlabs_ivc","cosyvoice"] },
  "avatar": { "default": "jimeng_fast", "fallbacks": ["musetalk","heygen"], "premium": "heygen" },
  "limits": { "maxSynthSeconds": 600, "maxScriptChars": 3000, "maxConcurrentPerWorkspace": 2 },
  "local": { "musetalkUrl": "http://127.0.0.1:9100", "gpuCostFenPerSec": 0.06 }
}
```
密钥只存服务端（环境变量或加密配置表），`api_key_set` 布尔回传前端（沿用 `PRIVACY_HARDENING.md` 第 4 条的模型配置做法）。

### 6.3 异步执行（队列/轮询/webhook）

- **队列**：MVP 不引入 Redis/BullMQ（当前栈是 SQLite 单进程）。实现 DB 驱动的 `SynthesisRunner`：`setImmediate` 启动 + 定时 `setInterval(30s)` 扫描 `queued` 任务和超时 `running` 任务；按 `workspace_id` 限并发（`maxConcurrentPerWorkspace=2`，全局 `MAX_CONCURRENCY` 环境变量）。**P1** 若多实例部署，切 BullMQ + Redis（接口不变：`TaskQueue.enqueue(taskId)`）。
- **调度单位**：`synthesis_steps`；一个 task 内没有依赖的段落步骤可并行（TTS 段间并行，驱动段间并行但受 provider 并发限制：即梦并发 1 → 队列串行）。
- **轮询**：对异步型供应商（火山异步任务、HeyGen、D-ID）用指数退避：2s → 4s → 8s → 15s（上限 15s），单步超时 30 分钟；`provider_job_id` 落库，重启可继续轮询。同步型（TTS 小段）直接 await，请求超时 60s。
- **Webhook**：`POST /api/webhooks/tts/:provider`、`POST /api/webhooks/avatar/:provider`：校验签名（供应商密钥 HMAC / 共享 secret，`security/keys.ts`），按 `providerJobId` 找 step；找不到或状态非终态 → 200 忽略；终态 → 更新 step 并唤醒 runner（`EventEmitter` 内存事件 + DB 轮询兜底）；同一 `(providerJobId, status)` 重复回调幂等跳过。Webhook 未配置时轮询兜底。
- **取消**：`POST /api/syntheses/:id/cancel` → task `cancelled`，正在 running 的 step 标记 `cancelled`，调用 provider `cancel(providerJobId)`（尽力），已产生费用按策略：未产生供应商费用全额退，已产生则扣成本（P0 简化：全退，记录 cost_fen 供运营）。

---

## 7. API 设计

### 7.1 鉴权与权限模型

- 身份：cookie `metadream_sid`（旧名 `sid` 仅 DB 有效时兼容）→ `AuthService.userIdForSid`（现有）。
- 工作台路由 `/api/workspaces/:id/voices/...` 由全局 `WorkspaceGuard` 校验 `members(workspace_id, user_id)`。
- 用户指定偏好路由 `/api/voices`、`/api/avatars`、`/api/syntheses` 等无 `/workspaces/:id` 前缀：新增全局 `ResourceOwnerGuard`（或模块级守卫）：
  - 写/读具体资源时从 DB 查资源的 `workspace_id`，校验 `members` 存在；请求体/query 必带 `workspace_id` 的列表/创建接口校验 `members`。
  - 角色：`members.role ∈ {owner, admin, editor, viewer}`：
    - `viewer`：只读（GET 列表/详情/预览）
    - `editor`：可创建、克隆、合成、编辑自己的资源、删除自己的资源
    - `admin`：可管理团队共享、策略（工作台级）、删除任意工作台资源、审核队列
    - `owner`：拥有工作台、成员管理、计费、策略
  - `share_grants` 额外授权：`permission=view/use` 允许非成员使用指定资源（仅 `use` 可合成，不可查看样本原文件/授权文件）。
  - 对象存储访问：不直接暴露 key；所有下载走 `GET /api/assets/:id/download` 签短时 URL（5 分钟，HMAC），校验权限后 302 或流式代理。
- 统一错误结构：`{ code: 'consent_expired' | 'policy_blocked' | 'quota_exceeded' | 'rate_limited' | 'not_found' | ..., message, details? }`。

### 7.2 端点清单

#### 音色 `/api/voices`

| 方法 | 路径 | 说明 | 请求要点 |
|---|---|---|---|
| GET | `/api/voices` | 列表 | `?workspace_id=&scope=all\|builtin\|mine&language=&gender=&style=&emotion=&source=&status=&q=&cursor=&limit=` → `{items:[VoiceSummary], next_cursor}` |
| GET | `/api/voices/:id` | 详情 | 含 `supported_params`, `versions`, `latest_clone_job` |
| POST | `/api/voices` | 新建（克隆草稿/文生音色 P2） | `{workspace_id, name, description?, language, gender?, style?, source:'cloned'\|'designed'}` |
| PATCH | `/api/voices/:id` | 改名/标签/可见性 | `{name?, description?, visibility?, tags?}` |
| DELETE | `/api/voices/:id` | 删除/软删（克隆=撤销+隐藏） | `?workspace_id=` |
| POST | `/api/voices/:id/preview` | 试听合成 | `{text?, emotion?, intensity?, speed?}` → `{audio_url, duration_ms, cached}` |
| GET | `/api/voices/:id/samples` | 样本列表 | |
| POST | `/api/voices/:id/samples` | 上传样本 | `multipart: file, kind=enroll\|verify, phrase_id?` 或 `{upload_id}`（先 `/api/uploads/presign`） |
| DELETE | `/api/voices/:id/samples/:sampleId` | 删除样本 | |
| POST | `/api/voices/:id/samples/verify-challenge` | 生成口令挑战 | → `{challenge_id, phrase, expires_at}` |
| POST | `/api/voices/:id/clone` | 提交克隆 | `{workspace_id, sample_ids?, verify_sample_id, challenge_id, provider?, params?}` `Idempotency-Key` → `{job_id, voice_id, credits, breakdown, status}` |
| GET | `/api/voices/:id/clone-jobs/:jobId` | 克隆任务状态 | → `{status, progress, stage, error_code?, result_version_id?}` |
| POST | `/api/voices/:id/clone-jobs/:jobId/cancel` | 取消 | |
| POST | `/api/voices/:id/reclone` | 重新克隆 | 同 clone，新建 job/version |
| GET | `/api/voices/:id/versions` | 版本列表 | |
| POST | `/api/voices/:id/versions/:versionId/activate` | 切版本 | |
| POST | `/api/voices/:id/revoke` | 撤销授权 | `{reason?}` → 删除供应商模型 + 待删样本 |
| POST | `/api/voices/:id/favorite` | 收藏/取消 | `{favorite: boolean}` |

#### 数字人 `/api/avatars`

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/avatars?workspace_id=&kind=&status=&visibility=&tag=&group=&q=` | 列表（含模板形象过滤 `include_templates=1`） |
| POST | `/api/avatars` | `{workspace_id, name, kind:'template'\|'photo'\|'video'\|'3d', template_id?, description?, tags?, visibility?}` |
| GET | `/api/avatars/:id` | 详情（当前 asset、consent 摘要、最近任务、使用次数） |
| PATCH | `/api/avatars/:id` | `{name?, description?, tags?, group_name?, visibility?, status?}` |
| DELETE | `/api/avatars/:id?purge=1` | 软删/硬删 |
| GET | `/api/avatars/:id/assets` | 版本列表 |
| POST | `/api/avatars/:id/assets` | 上传素材（multipart 或 `{upload_id}`）→ 质检结果 `{asset_id, qc, status}` |
| POST | `/api/avatars/:id/assets/:assetId/activate` | 切版本 |
| POST | `/api/avatars/:id/clone` | 提交照片/视频克隆 `{asset_id, mode, provider?}` → `{job_id, status}` |
| GET | `/api/avatars/:id/clone-jobs/:jobId` | 克隆任务 |
| POST | `/api/avatars/:id/test-drive` | 口型测试 `{voice_id, text?, ratio?}` → `{task_id}` |
| POST | `/api/avatars/:id/freeze` / `/unfreeze` | 手动冻结（仅 admin，撤销时自动） |

#### 合成 `/api/syntheses`

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/syntheses/parse` | 文稿 → 情感脚本预览（不落库）：`{text, voice_id?, global_tone?, max_segment_chars?}` → `{emotion_script, normalized_text}` |
| POST | `/api/syntheses/quote` | 费用预估（见 §4.3 示例） |
| POST | `/api/syntheses` | 创建并异步执行：`{workspace_id, title, script_text?\|emotion_script, voice_id, voice_version_id?, avatar_id?, mode, video_params, tts_params?, demo?}` + `Idempotency-Key` → `202 {task_id, status:'queued', credits, breakdown, estimated_duration_ms}` |
| GET | `/api/syntheses` | 列表 `?workspace_id=&status=&avatar_id=&voice_id=&cursor=` |
| GET | `/api/syntheses/:id` | 详情（task + steps + output） |
| GET | `/api/syntheses/:id/steps` | 步骤明细（调试/运维） |
| POST | `/api/syntheses/:id/retry` | 重试失败步骤 `{from_step?}`；`succeeded` 步骤不重跑、不重复计费（仅对 `failed/partial_failed` 有效；若已退分需重新预扣未完成部分，简化：`partial_failed` 重试免费续跑，`failed` 全额退分后重新创建新任务） |
| POST | `/api/syntheses/:id/cancel` | 取消 |
| GET | `/api/syntheses/:id/events` | SSE 进度流（`text/event-stream`） |
| GET | `/api/syntheses/:id/download` | 302 到签名 URL（视频/字幕/音频 `?kind=video\|srt\|audio`） |
| GET | `/api/syntheses/:id/verify` | 校验成片签名/完整性 → `{valid, manifest, signed_at}` |

#### 授权 `/api/consents`、策略 `/api/policies`、共享 `/api/share-grants`、审计 `/api/audit-logs`

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/consents?workspace_id=&subject_type=&subject_id=` | 列表 |
| POST | `/api/consents` | 签发：`{workspace_id, subject_type, subject_id, grantor_name, attestation:'self', scope, valid_from?, valid_to, proof_upload_id?, policy_version}` → `{id, signature_hash, valid_to}`；需勾选协议 + 输入姓名（电子签署） |
| GET | `/api/consents/:id` | 详情（含 scope/validity/proof 下载链接） |
| POST | `/api/consents/:id/revoke` | 撤销：级联置 `voices/avatars.status='frozen'`（或 revoked），写审计 |
| POST | `/api/consents/:id/renew` | 续签：生成新 consent 记录，旧记录 `expired`，资产 `frozen→ready`（需重新校验） |
| GET | `/api/policies?workspace_id=` | 规则列表（内置平台规则 + 工作台规则） |
| PUT | `/api/policies/:id` | admin 修改规则 `{enabled?, config?, action?, severity?}` → version+1，写审计 |
| POST | `/api/policies/preview` | 不落库试跑：`{workspace_id, context}` → `PolicyDecision`（运营/调试用） |
| GET | `/api/moderation-records?workspace_id=&subject_id=` | 审核记录（admin/owner） |
| POST | `/api/share-grants` | `{workspace_id, resource_type, resource_id, grantee_type, grantee_id, permission:'use'\|'view', expires_at?}` |
| DELETE | `/api/share-grants/:id` | 撤销 |
| GET | `/api/audit-logs?workspace_id=&actor_id=&action=&from=&to=&cursor=` | 审计查询（admin/owner） |

#### 额度 `/api/quotas`、webhooks、上传

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/quotas?workspace_id=` | 当前周期额度与用量 |
| GET | `/api/plans` | 套餐列表（扩展 `products`/`plans`） |
| POST | `/api/uploads/presign` | `{workspace_id, purpose:'voice_sample'\|'avatar_asset'\|'bgm', mime, size_bytes, filename}` → `{upload_id, put_url, headers, expires_at}`（P0 也可直接 multipart 到 API） |
| POST | `/api/webhooks/tts/:provider` | 供应商 TTS/克隆回调（签名校验，幂等） |
| POST | `/api/webhooks/avatar/:provider` | 驱动回调 |

### 7.3 请求/响应示例

**POST `/api/voices`**
```jsonc
// → 201
{
  "id": "v_01HJ...", "workspace_id": "w_01...", "source": "cloned",
  "name": "我的知性女声", "status": "draft", "language": "zh-CN",
  "gender": "female", "style": "storytelling", "visibility": "private",
  "supported_params": { "emotion": true, "intensity": true, "speed": [0.5,2.0], "instruct": false },
  "created_at": "2026-12-14T10:00:00.000Z"
}
```

**POST `/api/voices/:id/clone`**
```jsonc
// request
{
  "workspace_id": "w_01...",
  "sample_ids": ["s_1","s_2","s_3"],
  "verify_sample_id": "s_4",
  "challenge_id": "ch_...",
  "provider": "volc_voice_clone",
  "params": { "language": "zh-CN", "style": "storytelling", "denoise": true }
}
// → 202
{
  "job_id": "vcj_01...", "voice_id": "v_01...", "status": "queued",
  "credits": 30,
  "breakdown": [{ "label": "音色克隆（一次性）", "credits": 30 }]
}
```

**POST `/api/syntheses`**
```jsonc
// request
{
  "workspace_id": "w_01...",
  "title": "AI视频三步法口播",
  "script_text": "你有没有发现……",
  "emotion_script": { "version": 1, "segments": [ /* 可选；不传则服务端 parse */ ] },
  "voice_id": "v_01...", "avatar_id": "a_01...", "mode": "talking_head",
  "tts_params": { "emotion": "auto", "speed": 1.0, "style": "conversation" },
  "video_params": {
    "ratio": "9:16", "resolution": "720p",
    "bg": { "type": "color", "value": "#fffefc" },
    "subtitle": { "enabled": true, "style": "bold_bottom" },
    "bgm": { "key": "bgm_001", "volume": 0.15 },
    "watermark": { "enabled": true, "position": "top_right" }
  }
}
// → 202
{
  "task_id": "syn_01...", "status": "queued", "progress": 0,
  "credits": 132, "breakdown": [ /* 同 quote */ ],
  "estimated_duration_ms": 47000,
  "step_count": 9
}
```

**GET `/api/syntheses/:id`（完成）**
```jsonc
{
  "id": "syn_01...", "status": "succeeded", "stage": "done", "progress": 100,
  "degraded": false,
  "output": {
    "asset_id": "ga_01...", "video_url": "/api/syntheses/syn_01.../download?kind=video",
    "subtitle_url": "/api/syntheses/syn_01.../download?kind=srt",
    "poster_url": "/api/syntheses/syn_01.../download?kind=poster",
    "duration_ms": 46800, "width": 720, "height": 1280, "fps": 30,
    "watermark": { "visible": true, "position": "top_right", "text": "AI生成" }
  },
  "steps": [
    { "key": "parse", "status": "succeeded", "attempt": 1 },
    { "key": "tts_seg:seg_001", "status": "succeeded", "attempt": 1 },
    { "key": "lipsync_seg:blk_001", "status": "succeeded", "attempt": 1 },
    { "key": "compose", "status": "succeeded", "attempt": 1 }
  ],
  "error": null
}
```

---

## 8. 存储与成本

### 8.1 对象存储路径规范

统一根前缀 `media/`（本地开发用 `apps/api/data/media/`；生产接 S3/OSS/MinIO，接口 `ObjectStorage.putSignedUrl/getSignedUrl/delete/copy` 抽象，开发实现 `LocalObjectStorage`）：

```
media/
  {workspace_id}/
    voices/{voice_id}/
      samples/{sample_id}.{wav|mp3}              # 私有，加密，训练后到期删除
      versions/{version_id}/model.json            # 仅元数据（模型在供应商侧）
      preview/{version_id}/preview.mp3
      consent/{consent_id}.pdf                    # 授权文件（加密）
    avatars/{avatar_id}/
      assets/{asset_id}/source.{png|mp4}          # 私有原素材
      assets/{asset_id}/poster.jpg
      assets/{asset_id}/thumb.webp
      assets/{asset_id}/preview.mp4
    syntheses/{task_id}/
      script/emotion.v1.json
      audio/seg_001.wav ... full.wav
      lipsync/blk_001.mp4 ...
      final/video.mp4
      final/poster.jpg
      final/subtitle.srt
      final/audio.mp3
      manifest.json
      final/video.signed.mp4                      # 若需要前置签名容器
    temp/{upload_id}/raw.bin
  _shared/
    bgm/{key}.mp3                                   # 公共 BGM 库（授权素材）
    fonts/...
  _builtin/
    voices/{voice_id}/preview.mp3
```

- 命名：所有 key 由服务端生成（`{workspace_id}/.../{uuid}`），**不接受用户提供的 path**；`resolveOutput` 的安全路径校验沿用 `production.service.ts` 的 `path.resolve + startsWith` 模式。
- 私有读：桶 ACL 私有，禁止公开 list；所有访问通过 `GET /api/syntheses/:id/download` 生成短期签名 URL（`EXPIRE=300s`），或由 API 流式转发（本地存储直接 `StreamableFile`）。
- CDN：仅对 `final/` 和 `preview/` 的公开/团队资源走 CDN，签名 URL 带 `?expires=&sig=`（`security/backend-signer.ts` 的 HMAC 方式）；样本目录永不走 CDN。

### 8.2 加密与保留策略

| 数据 | 加密 | 保留 | 删除 |
|---|---|---|---|
| `voice_samples`（训练音频） | 静态加密（SSE-AES256 / 本地 `createCipheriv`）；对象 key 不透明 | 训练成功后默认保留 7 天（`stored_until`），之后定时任务删除原文件，仅留 `sha256` + `qc_json` + `transcript`（可配置 0 = 立即删） | 用户删除/撤销时立即删；供应商侧调用 `deleteVoice` |
| 历史成片 | 私有存储 + CDN 签名 | 跟随套餐存储额度（默认 12 个月，过期可续期/归档） | 用户删除或到期清理 |
| 授权证明 | 加密存储 + `signature_hash` | 长期（≥ 授权期 + 3 年审计） | 仅合规管理员申请删除 |
| 审计日志 | 数据库（明文）+ 元数据脱敏；ip/ua 哈希 | 3 年后归档 | append-only，不提供删除接口 |
| 临时上传 | 临时桶/目录 | 24h 未完成自动清理 | `temp/{upload_id}` 定时清理 |

### 8.3 计费模型

| 计费项 | 单位 | 建议价格（积分） | 免费额度 | 说明 |
|---|---|---|---|---|
| 克隆音色 | 每次 | 30 积分（或 1 次/月免费） | 免费用户 1 次体验 | 失败自动退分；重新克隆同价（或 20 折扣） |
| 数字人形象创建（照片/视频克隆） | 每次 | 10–20 积分（模板 0） | P0 只支持照片/模板 | 以供应商成本核算 |
| TTS 合成 | 每 100 字 | 4 积分（0.04 积分/字） | 月 1000 字 | 按归一化后字符数（不含标点）向上取整 |
| 数字人口播视频 | 每秒 | 2 积分/秒（720p），1 积分/秒（480p），1080p 3 积分/秒 | — | 按成片时长（秒，向上取整）；与 TTS 分开计费；音频不足 1 秒按 1 秒 |
| 字幕/BGM/合成 | 每次 | 4 积分 | — | 可选 |
| 订阅套餐（`plans`） | 月/年 | 例：月度 29 元 = 3000 积分 + 3 次克隆 + 120 分钟口播 + 10GB 存储；年度 299 元 | — | `quota_json` 控制；超出走积分 |
| 存储超限 | GB/月 | 5 积分/GB | 1GB | |

费用与成本：`provider_call_logs.cost_fen` 累计真实成本，`synthesis_tasks.estimated_cost_json.provider_cost_fen` 预估；后台报表 `GET /api/admin/cost-summary?from=&to=`（P2）。**计费闸门**：创建任务前先检查 `quotas`（会员额度）→ 不够则用积分（`BillingService.balance`）→ 都不够 402 `insufficient_credits`。扣费顺序：先 `quota.use`（若可用额度）再 `ledger.charge`；退款逆序。所有计费在事务中完成（`db.tx`），`ledger.reference` 存 task_id/job_id。

---

## 9. 前端信息架构

### 9.1 导航

`apps/web/app/components/AppSidebar.vue` 现有「创作流程（01 选题…06 复盘）」+ 工具区（素材库/技能管理/IP 风格）。新增一个一级分组 **「资产」**（放在创作流程之后、工具区之前）：

```
资产
  ├─ 数字人  /avatars    （图标 UserRound / Video）
  └─ 音色    /voices     （图标 AudioLines / Mic）
```
- 路由新增 `pages/avatars/index.vue`（列表）、`pages/avatars/[id].vue`（详情/管理）、`pages/voices/index.vue`、`pages/voices/[id].vue`、`pages/synthesis/[taskId].vue`（合成进度/结果，可从 `/production` 复用布局）；`pages/production.vue` 升级为「合成工作台」入口，并在其内或 `/synthesis` 提供「数字人口播」模式，旧 `production_jobs` 数据只读兼容。
- Topbar 的 command palette（`useCommands.ts`）增加 `/avatars`、`/voices` 跳转与「新建合成」命令；`useSession` 不变（工作台 id 从路由/状态取）。

### 9.2 页面结构

**音色库 `/voices`**（对标 ElevenLabs Voices 页面）：
```
┌ PageHeader「音色」[+ 克隆音色] [搜索框] ┐
├ Tabs: 全部 | 内置音色 | 我的音色 | 收藏 ┤
├ 筛选: 语言 / 性别 / 风格 / 情绪标签 (Chips) ┤
├ 左侧或顶部卡片网格：每卡 = 头像色块/波形图标、名称、标签（zh-CN · 女声 · 叙事）、
│   [▶ 试听 (hover播放)]、[使用] → 跳合成工作台并预选；克隆音色多「克隆中」状态徽标
├ 卡片点击 → 详情抽屉/页面: 参数面板（emotion/intensity/speed/instruct）、
│   样本管理、版本列表、重新克隆、撤销、授权信息、试听文本框
└ 空态: 「还没有自己的音色」+ 引导克隆
```

**克隆音色向导 `/voices/new`**（4 步 Stepper，复用 Dialog/Sheet 或独立页）：
1. 基础信息：名称、描述、语言、性别感、风格、情绪标签（可选）。
2. 上传样本：拖拽区（WAV/MP3/M4A，单条 5–60s，总 30s–5min，建议 3–5 条），每条显示实时质检徽标（时长/SNR/单人/格式通过情况），失败项指引重录；「降噪处理」开关仅对轻微噪声可用。
3. 授权与口令：勾选协议 + 输入本人姓名 → 生成随机口令 → 文本提示 + 录制/上传口令音频 → 提交验证（显示 ASR 比对结果）；授权信息填写有效期（默认 12 个月）。
4. 确认提交：显示预估积分、样本摘要、授权摘要 → 「开始克隆」→ 任务进度（链接到 progress center / 详情页），完成后跳转详情并自动播放试听。

**数字人库 `/avatars`**：
```
┌ PageHeader「数字人」[+ 创建数字人] [搜索] ┐
├ Tabs: 全部 | 模板形象 | 我的形象 | 团队共享 ┤
├ 筛选: 状态 / 可见性 / 标签 / 分组 (chips) ┤
├ 卡片网格（VideoPreview/MediaCard）：封面图 + 名称 + 状态徽标（ready/processing/frozen/failed）
│   + 标签；hover 播放 preview_url；操作：[使用]（去合成工作台）、[查看]、[⋯ 归档/删除]
└ 创建向导: 选择方式卡片（模板 / 照片驱动 / 视频克隆 / 3D 敬请期待）→ 上传素材 → 质检结果 →
   授权确认（照片/视频：本人声明 + 姓名 + 有效期）→ 预览生成中 → 完成；支持「口型测试」按钮
```

**数字人详情 `/avatars/:id`**：顶部信息 + 状态 + 「口型测试」小面板（选音色 + 固定试听文本 → 生成 5s 测试片并内嵌播放）；资产版本时间线（可切换当前版本）；授权卡片（有效期、撤销、续签）；历史合成列表；标签编辑。

**合成工作台 `/production`（或 `/synthesis/new`）**：
```
三栏（桌面）/ 单栏（移动）:
左：素材选择 — 数字人（下拉/卡片选择）+ 音色（下拉 + 试听）；模式（口播视频/纯音频）
中：文稿与情感编辑 — 大 Textarea 粘贴文稿；[✨ 自动标注情绪] → 段落卡片列表，
    每段可改 emotion（下拉）、强度滑块、语速、停顿、emphasis 高亮、instruct（若支持）；
    顶部全局：语速/情绪基调/风格；字数、预计时长实时显示
右：画面与输出 — 画幅（9:16/16:9/1:1）、分辨率、背景（色/图/视频）、字幕（开/样式预览）、
    BGM（试听/音量）、水印（固定开启，位置可选）；费用预估面板 breakdown；
    [生成] → 进任务页（进度条 + 步骤列表 + SSE/轮询）+ 完成后预览/下载/导入素材库/「再来一版」
```
- 语音/数字人参数控件封装为 `components/feature/VoicePicker.vue`、`EmotionScriptEditor.vue`、`AvatarPicker.vue`、`SynthesisSettings.vue`，页面只做组合。
- 详情页复用 `VideoPreview.vue` 预览成片；字幕预览用 SRT 渲染简单文本列表。
- 状态与 loading：用 `SkeletonCards/SkeletonRows`（已有 `useDeferredLoading`）；错误 toast 用 `useToast`；确认用 `useConfirm`。

### 9.3 对标要点（HeyGen / 闪剪 / ElevenLabs voices）

| 能力 | ElevenLabs Voices | HeyGen Avatars | 闪剪数字人 | 本方案 |
|---|---|---|---|---|
| 试听 | 卡片 hover 播放 | 预览视频 | 模板预览 | 卡片 hover 播 `preview_url` + 参数试听 |
| 筛选 | 语言/性别/用途/收藏 | 类别/风格/语言 | 场景/行业 | 语言/性别/风格/情绪/来源 |
| 克隆流程 | 上传样本 → 语音设计/IVC → 验证 | 上传视频 → 同意书 | 上传视频 | 4 步向导（含质检/口令/授权） |
| 情感 | 风格/稳定性/相似度、audio tags | 口播风格有限 | 有限 | EmotionScript 段落级情绪/强度/停顿/instruct |
| 使用 | 直接合成/下载 | 进视频编辑器 | 进编辑器 | 「使用」带参跳合成工作台预选 |

---

## 10. 分期规划

### P0 · MVP（2–3 周，预计 15 人日）

**交付物**
- 数据层：新表迁移（§1 全部表先建好，部分字段 P1 使用）；`pricing.ts` 新 key；`JobsService` 类型扩展或独立 `SynthesisRunner`（DB 队列）。
- 音色：内置音色种子（火山 TTS 约 8–10 个）+ 我的音色列表/详情/试听；克隆向导（上传样本 → 同步/异步质检脚本（时长/格式/SNR/单说话人，轻量降噪）→ 口令验证（ASR 复用现有 `/api/transcribe`）→ 单供应商克隆（火山声音复刻）→ 训练轮询 → 可用）；撤销/删除。
- 数字人：模板形象 + 照片驱动（单图）；列表/详情/口型测试；驱动供应商 `jimeng_fast`（火山即梦快速模式）；状态机；质检（人脸检测）用 Python。
- 合成：文稿 → 情感解析（LLM + 规则兜底，规范情绪集合）→ precheck（关键词/黑名单/consent/额度）→ TTS 分段 → 驱动分段（≤12s）→ ffmpeg 合成（字幕/BGM/画幅/水印）→ postcheck（水印/清单/签名）→ 入库 + 下载；SSE 进度 + 失败降级（静态形象无口型版）；`GET /api/syntheses/:id/retry`。
- 前端：导航「资产」组；`/voices`、`/voices/new`、`/avatars`、`/avatars/[id]`、合成工作台升级（含 EmotionScript 编辑器）；任务接入 `ProgressCenter`。
- 计费：`voice_clone`、`tts`、`dh_video` 三类 quote + 扣费/退分；`quotas` 表 + 简单套餐上限（先按用户余额，套餐额度 P1）。
- 治理：consent CRUD + 签署快照；policy_rules 种子（敏感词表、黑名单、最大时长、强制水印）；moderation_records 与 audit_logs 写入。

**依赖**：火山引擎账号（TTS + 数字人快速模式）+ 对象存储（本地先可） + ffmpeg（已有 `imageio_ffmpeg`/系统 ffmpeg）；LLM 走现有 `AiService` 模型配置。

**验收标准**
1. 用户上传 3 条样本 → 质检通过 → 口令验证通过 → 克隆成功 → 在合成工作台使用该音色生成带情绪的音频。
2. 选照片形象 → 质检通过 → 口型测试 5s 视频成功播放。
3. 182 字文稿（2 段情绪不同）→ 预估积分显示 → 提交 → 进度实时更新 → 输出 9:16 带字幕、带水印的 mp4，唇形与音频对齐（人工抽检）。
4. 授权过期/撤销 → 对应音色合成被 `precheck_failed` 拦截，422 错误码明确，不扣费。
5. 供应商驱动失败（mock 或真断网）→ 任务降级产出无口型视频（音频+静态形象+字幕+水印）。
6. 重复提交同一 `Idempotency-Key` 不重复扣费；任务重跑不重复调供应商（校验 `synthesis_steps` 复用）。
7. `npx tsc -p tsconfig.json --noEmit` 通过；`privacy` 守卫：跨工作台访问 `/api/voices/:id` 返回 404/403。

**风险**：火山即梦并发 1、RTF≈20（需排队，进度提示要清晰）；音频 <15s 限制导致分段拼接口型/画质衔接；macOS `say` 旧引擎与新 TTS 的输出格式差异（统一采样率 24k/48k）；LLM 情绪解析 JSON 不稳定（需 schema 校验 + 规则兜底）；人脸检测模型依赖（OpenCV/insightface 安装体积，放 Python 侧）。

### P1（约 4–6 周）

- 多供应商路由：TTS fallback（火山 → MiniMax → CosyVoice/IndexTTS2 自托管）；克隆多供应商（火山/ElevenLabs/CosyVoice）；驱动自托管 MuseTalk（`AvatarDriver.musetalk`，GPU 推理服务放 `apps/agent` 或独立 FastAPI，`/submit /poll /health`）+ 混合路由（§6.2）。
- 视频克隆形象（多帧稳定片段提取、训练 job）、3D 预留。
- 套餐额度（`plans/quotas` UI、额度可视化、超额积分策略）；管理后台成本报表。
- 团队共享（`share_grants` UI：音色/数字人共享到团队/链接）、角色权限（owner/admin/editor/viewer 扩展 Guard）。
- 音色版本管理、重新克隆；多版本切换；历史成片复现。
- 审核增强：外部内容安全 API、LLM 分类器、人工复审队列（`needs_review`）。
- 前端体验：情感脚本逐段编辑撤销/重做、字幕样式模板、BGM 库管理、批量片段合成/矩阵生成、素材库联动。

**验收**：主备供应商故障切换在 1 次重试内成功；MuseTalk 输出与云驱动在同一任务可切换对比；套餐额度耗尽后正确降级到积分或拦截；跨工作台共享后 `use` 权限可合成但看不到样本。

### P2（持续）

- 3D 数字人、实时/交互式数字人（直播/对话，Linly-Talker-Stream 等）；文生音色（voice design）；声音情感迁移（从参考音频提取情绪）；C2PA 内容凭证；企业私有化部署（全自托管 TTS+驱动）；数字人公开市场（授权模板/名人形象需商务签约）；批量矩阵（多音色多形象批量出片）；多语言配音/字幕翻译。

**风险与缓解总表**：见 §11（合规）/ §4（口型/降级） / §6（供应商锁定与成本）。所有供应商都能通过适配层隔离；任何新供应商接入必须实现对应接口 + 能力声明 + 健康探测，不得在业务代码里写 if provider。

---

## 11. 安全与滥用防护

| 维度 | 措施 |
|---|---|
| **文件上传校验** | ① MIME 白名单（音频 wav/mp3/m4a/ogg，图片 jpg/png/webp，视频 mp4/mov）+ 魔数检查（不用扩展名判断）；② 大小上限（样本 50MB、图片 10MB、视频 200MB）；③ 媒体探测用 ffprobe/图像库，拒绝异常（超长、零轨、畸形头）；④ 图片重编码去 EXIF；视频转码重封装；⑤ 文件名只用服务端 uuid，`path.basename` 校验（沿用 `production.service.ts` 的 `resolveOutput`）；⑥ 上传接口独立限流；⑦ 临时 upload_id 24h 过期。 |
| **访问控制** | 全局 `WorkspaceGuard` + 资源级 `ResourceOwnerGuard`；所有查询 `workspace_id = ?`；对象存储私有 + 短时签名 URL；`share_grants` 权限最小化（`use` 不可读样本）；样本/授权文件接口仅 owner/admin；`audit_logs` 仅 admin 可读；取消/删除校验归属（`WHERE id=? AND workspace_id=?`）。 |
| **防抓取/滥用** | ① 限流：创建合成按用户/工作台（如 5 次/分钟、2 并发）、克隆 3 次/天、预签名 30 次/小时、试听 20 次/分钟（内存滑动窗口或 SQLite token bucket，超限 429 + `Retry-After`）；② 水印不可关闭（防搬运/冒充）；③ 成片下载链接短时过期；④ 禁止未授权批量导出（列表分页上限 100）；⑤ 供应商 API key 只在服务端，前端只回 `configured`；⑥ 管理员白名单才可关闭水印/调高上限。 |
| **日志脱敏** | 文稿正文不入普通日志（`audit_logs.meta_json` 仅存前 64 字 + sha256）；音频/视频 URL 不日志；`transcript` 不进入错误响应；`provider_raw_json` 裁剪到 8KB 并去掉 PII；`ip_hash/ua_hash` 哈希存储；Error 过滤器统一包装（不泄露 stack 给前端，保留 `trace_id`）。 |
| **限流与配额** | 套餐额度（`quotas`）+ 积分余额双闸门；单任务上限（`maxSynthSeconds=600`, `maxScriptChars=3000`, 单条样本 60s）；全局队列并发按 provider `maxConcurrent` 与本地 `MAX_CONCURRENCY`；供应商错误率熔断；克隆/训练按供应商配额排队。 |
| **生成内容签名** | `compose` 后计算 `sha256(video)` + `manifest_hash` → HMAC（`security/keys.ts`，key 轮换 + `key_id`）→ 写 `generated_assets.signature_json`、`manifest.json` 存对象存储、视频 metadata comment；`GET /api/syntheses/:id/verify` 可验；P2 C2PA。显式水印 + 隐式 manifest 双保险；水印内容随平台版本变更（`watermark.text='AI生成'`），移除水印的成片 hash 变化 → 验签失败。 |
| **授权与撤销** | 授权签署快照（协议版本 + scope + 有效期 + HMAC 签名）防篡改；撤销级联冻结 + 供应商侧删除模型 + 样本对象删除；定时任务每日扫过期授权并冻结资产；`audit_logs` 记录全部动作（含 `result='denied'`）。 |
| **模型与供应商安全** | 密钥轮换（`keys.ts`）；webhook 验签；供应商响应按不可信输入校验（时长、URL 白名单、大小限制）；模型许可证台账（MuseTalk MIT 可自托管；LivePortrait/Wav2Lip/SadTalker 等 NOASSERTION 未核清前不接入）。 |

---

## 附：实现文件落点建议

```
apps/api/src/
  voices/           voices.module.ts  voices.controller.ts  voices.service.ts
                    voice-clone.service.ts  voice-qc.service.ts  voice.constants.ts
                    providers/{tts-provider.interface.ts, volc-tts.provider.ts, elevenlabs.provider.ts,
                               minimax.provider.ts, cosyvoice.provider.ts, indextts2.provider.ts,
                               voice-clone-provider.interface.ts, volc-voice-clone.provider.ts, registry.ts}
  digital-humans/   digital-humans.module.ts controller.ts service.ts avatar-qc.service.ts
                    drivers/{avatar-driver.interface.ts, jimeng-fast.driver.ts, musetalk.driver.ts, heygen.driver.ts, registry.ts}
  synthesis/        synthesis.module.ts controller.ts service.ts runner.ts steps/*.ts
                    emotion-parser.service.ts  policy.engine.ts  policy.types.ts  moderation.service.ts
                    synthesis.gate.ts  post.gate.ts  prompts/emotion-parse.ts
  consents/         consents.module.ts controller.ts service.ts
  policies/         policies.module.ts controller.ts service.ts seed.ts
  quotas/           quotas.module.ts controller.ts service.ts
  common/           resource-owner.guard.ts  object-storage.service.ts  rate-limit.guard.ts
  storage/          migrations/2026-12-14-voice-avatar-synthesis.sql（或 onModuleInit 建表）
apps/api/scripts/   voice_qc.py  avatar_qc.py  synthesis_render.py（ffmpeg 合成/水印/字幕/BGM/manifest）
apps/agent/         （P1）musetalk_service.py 或独立 apps/inference/ FastAPI /submit /poll /health
apps/web/app/pages/ avatars/index.vue avatars/[id].vue avatars/new.vue
                    voices/index.vue voices/[id].vue voices/new.vue
                    synthesis/[taskId].vue production.vue（升级为合成工作台）
apps/web/app/components/feature/ VoicePicker.vue VoiceCard.vue EmotionScriptEditor.vue
                    AvatarCard.vue AvatarPicker.vue CloneWizard.vue SynthesisProgress.vue
apps/web/app/composables/ useVoices.ts useAvatars.ts useSynthesis.ts useConsent.ts useQuota.ts
```

**现状兼容**：`production_jobs` / `production_render.py` 保留为 legacy 引擎；`CreateProductionDto` 可映射到新 `POST /api/syntheses`（`voice='Tingting'` → 匹配内置音色映射；`mode='audio_only'` 或旧静态帧 → `audio_only`）；旧任务列表只读展示。
