# 成片模块（Production Module）

把定稿口播稿交给本机流水线，自动完成 TTS 配音、字幕打轴、按段落拼画面与音画总装，输出 9:16 竖版或 16:9 横版 mp4。

## 接口

所有接口挂在 `/api/workspaces/:id/production/`，受 WorkspaceGuard 隔离（工作台成员才能访问）。

| 方法 | 路径 | Body | 说明 |
|---|---|---|---|
| POST | `/jobs` | `{ script: string, title?: string, ratio?: '9:16'\|'16:9', voice?: string, source_id?: string }` | 创建成片任务，立即返回 `queued` 状态记录 |
| GET | `/jobs` | — | 任务列表（最多 100 条，按创建时间倒序） |
| GET | `/jobs/:jobId` | — | 任务详情 |
| DELETE | `/jobs/:jobId` | — | 删除任务及其 mp4/srt 产物 |
| GET | `/output/:name` | — | 流式返回产物，支持 Range（浏览器可拖动进度），content-type 为 `video/mp4` 或 `application/x-subrip` |

创建返回示例：

```json
{
  "id": "9f7b2c...",
  "title": "我的成片",
  "status": "queued",
  "progress": 0,
  "ratio": "9:16",
  "voice": "Tingting",
  "output_name": "9f7b2c....mp4",
  "srt_name": "9f7b2c....srt",
  "output_url": null,
  "result": null,
  "created_at": "...",
  "updated_at": "..."
}
```

任务状态：`queued → running → success | failed`；`result.warnings` 记录降级项（如 TTS 失败用静音替代、zoompan 降级为静态画面）。前端每 3 秒轮询任务列表，状态变化自动刷新。

## 流水线

后端 `ProductionService.create()` 落库后用 `setImmediate` 调起 Python 脚本 `apps/api/scripts/production_render.py`：

1. `say -v <voice> -o audio.aiff` 逐段合成中文口播，`afconvert` 转 22050Hz 单声道 WAV。声音不可用时依次降级 Tingting → 系统默认声 → 3 秒静音（结果标注 warning）。
2. Pillow + 系统中文字体（Hiragino Sans GB / STHeiti Medium）逐段画渐变背景 + 标题 + 序号 + 自动折行字幕 PNG。
3. ffmpeg `zoompan` 对 PNG 做缓慢推近生成分段 mp4；失败时降级为静态画面。
4. 按段落时长写出 `.srt` 字幕文件；字幕同时已烧录进画面，中文必定可见。
5. ffmpeg concat 拼接各段视频与音频，总装为 H.264 + AAC + faststart 的 mp4，输出到 `apps/api/data/production/<workspace_id>/<job_id>.mp4`。
6. 成片成功后附加产出一份**剪映草稿**：`apps/api/scripts/jianying_draft_export.py` 用 pyJianYingDraft 把成片 MP4 铺一条视频主轨、SRT 逐句导入为文本轨，连同素材与导入说明打包成 `<jobId>-jianying.zip`。前端成片卡出现「剪映草稿（可剪辑）」下载按钮，用户解压到剪映草稿目录即可逐句改字幕/花字/转场/配乐后二次导出。此步是**附加增强**：依赖未装或导出异常只记 `result.warnings`，不阻断成片主链路。

脚本 stdout 输出 `PROGRESS:<0-100>`，后端解析后更新任务进度；`workdir/result.json` 写最终状态。剪映导出脚本额外输出 `RESULT:{json}` / `ERROR:{json}`。

## 限制

- TTS 依赖 macOS `say`；ffmpeg 来自 python 包 `imageio-ffmpeg`（无需系统 ffmpeg）。
- 剪映草稿导出依赖 `pyJianYingDraft==0.3.1`（含 `pymediainfo`）；未安装时自动跳过，成片照常成功（结果里带 warning）。用 `PYTHON_BIN` 指定装了依赖的 python 环境。
- 画面为渐变背景 + 文字的静态图加推近动效，不接入素材库或 AI 生图。
- 单段语音最长截断为 120 秒，最多 30 段；口播稿上限由前端 maxlength 16000 控制。
- 产物仅在本地磁盘，不上传云端；删除任务时一并清理。output 接口仅允许工作台输出目录内的普通文件名（basename + 白名单字符），防目录穿越。
- voices 可选 Tingting / Eddy / Flo（zh_CN），也可传其他 `say -v '?'` 中的声音名。

## 验证步骤

```bash
# 后端编译
pnpm --filter @metadream/api exec tsc -p tsconfig.json

# 前端编译
pnpm --filter @metadream/web build

# 直接跑合成流水线（不经过 API）
python3 apps/api/scripts/production_render.py /path/to/job.json

# 经 API 端到端（API 在 3101 运行时）
curl -s -X POST http://127.0.0.1:3101/api/workspaces/<ws>/production/jobs \
  -H 'content-type: application/json' \
  -d '{"script":"第一段口播。\n\n第二段口播。","ratio":"9:16","voice":"Tingting"}'
# 轮询详情直到 success，然后：
curl -i http://127.0.0.1:3101/api/workspaces/<ws>/production/output/<job_id>.mp4 | head -12
```

`job.json` 字段：`{ job_id, workspace_id, script, title, ratio, voice, output, srt, workdir }`。
