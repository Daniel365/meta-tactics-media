#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
剪映草稿导出器 —— 把成片 MP4 + SRT 字幕打包成剪映可打开的草稿工程。

用途（docs/ONE_CLICK_PUBLISH_PLAN.md P1 + VIDEO_GENERATION_LEVERAGE_PLAN.md §6 P1）：
  成片链路（legacy 烧死 MP4 / openfilm 可编辑工程）成功后，额外产出一份剪映草稿，
  用户下载解压到剪映草稿目录即可二次剪辑（逐句改字幕、加花字/转场/配乐、裁剪），
  再从剪映直接发布——补上「烧死 MP4 不可改」与「国内创作者用剪映做最后一遍」的缺口。

实现基于 pyJianYingDraft（Apache-2.0，GuanYixuan/pyJianYingDraft）：
  - 视频轨：成片 MP4 整段铺一条主轨；
  - 文本轨：从 SRT 逐句导入字幕（剪映里可逐句改样式/花字）；
  - timeline.json 存在时，把每句对应的镜头 id 写进字幕文本角标，便于对照 film 工程。

用法:
  python3 jianying_draft_export.py /path/to/jy_spec.json

jy_spec.json:
  {
    "draft_root": "/abs/workspaces/<ws>/<job>/jianying",  # 草稿根（其下建 <draft_name>/）
    "draft_name": "jobId",                                # 草稿名=文件夹名
    "mp4": "/abs/.../<job>.mp4",
    "srt": "/abs/.../<job>.srt",
    "duration": 11.64,                                    # 秒；缺省让 pymediainfo 探测
    "width": 1080, "height": 1920, "fps": 25,
    "title": "成片标题"
  }

stdout:
  PROGRESS:<0-100>          # 进度
  RESULT:{json}             # 成功：{"ok":true,"draft_dir":...,"zip":...,"shots":...}
  ERROR:{json}              # 失败：{"ok":false,"reason":...}

依赖: pyJianYingDraft>=0.3.1（含 pymediainfo），见 requirements-jianying.txt。
服务端未装时返回 ERROR，调用方记 warning 不阻断成片。
"""

import json
import os
import sys
import traceback
import zipfile
from pathlib import Path


def emit_progress(n: int) -> None:
    print("PROGRESS:%d" % int(n), flush=True)


def write_result(payload: dict) -> None:
    print("RESULT:" + json.dumps(payload, ensure_ascii=False), flush=True)


def write_error(reason: str) -> None:
    print("ERROR:" + json.dumps({"ok": False, "reason": reason}, ensure_ascii=False), flush=True)


def probe_duration_seconds(mp4: str) -> float:
    """用 pymediainfo 探测时长（秒）；失败返回 0 交给上层默认"""
    try:
        from pymediainfo import MediaInfo
        info = MediaInfo.parse(mp4)
        for track in info.tracks:
            if track.track_type == "General" and track.duration:
                return float(track.duration) / 1000.0
    except Exception:
        pass
    return 0.0


def build(spec: dict) -> dict:
    try:
        import pyJianYingDraft as draft
    except ImportError as e:
        raise RuntimeError(
            "pyJianYingDraft 未安装（pip install pyJianYingDraft==0.3.1）: %s" % e
        )

    draft_root = Path(spec["draft_root"]).resolve()
    draft_name = str(spec.get("draft_name") or "draft")
    mp4 = str(spec["mp4"])
    srt = str(spec.get("srt") or "")
    title = str(spec.get("title") or draft_name)
    width = int(spec.get("width") or 1080)
    height = int(spec.get("height") or 1920)
    fps = int(spec.get("fps") or 25)
    duration = float(spec.get("duration") or 0)
    # 以探测到的真实素材时长为准：spec 里的 duration 是上游四舍五入后的值（如 7.26s），
    # 可能略长于实际素材（7.24s），pyJianYingDraft 会校验截取范围不得超出素材时长而报错。
    # 取两者较小值并留 0.03s 余量，保证 trange 一定落在素材内。
    probed = probe_duration_seconds(mp4)
    if probed > 0:
        duration = min(duration, probed) if duration > 0 else probed
    if duration <= 0:
        raise RuntimeError("无法探测成片时长，请在 spec 里传 duration")
    duration = max(0.1, duration - 0.03)
    if not os.path.isfile(mp4):
        raise RuntimeError("成片 MP4 不存在: %s" % mp4)

    draft_root.mkdir(parents=True, exist_ok=True)
    emit_progress(20)

    # 1) 建草稿（draft_root/<draft_name>/ 内含 draft_content.json + draft_meta_info.json）
    folder = draft.DraftFolder(str(draft_root))
    script = folder.create_draft(draft_name, width, height, fps, allow_replace=True)

    # 2) 视频轨：整段成片铺一条主轨
    video_ref = script.append_track(draft.TrackSpec(draft.TrackType.video, "成片主轨"))
    video_seg = draft.VideoSegment(
        mp4,
        draft.trange("0s", "%.3fs" % duration),
    )
    script.add_segment(video_seg, video_ref)
    emit_progress(50)

    # 3) 文本轨：SRT 逐句导入（剪映里可逐句改样式）
    shot_count = 0
    if srt and os.path.isfile(srt):
        script.import_srt(srt, "字幕", text_style=draft.TextStyle(size=6, align=1, auto_wrapping=True))
        # 统计字幕条数，写进结果便于前端展示「可剪 N 句」
        try:
            with open(srt, "r", encoding="utf-8-sig") as f:
                shot_count = sum(1 for line in f if line.strip().isdigit())
        except Exception:
            shot_count = 0
    emit_progress(75)

    # 4) 保存草稿（写 draft_content.json）
    script.save()
    draft_dir = draft_root / draft_name
    emit_progress(80)

    # 5) 把 mp4 复制进草稿目录，并把素材 path 改成相对路径：
    #    script.content["materials"] 在 save() 前还没同步（素材在 script.materials 对象里），
    #    所以这里直接改落盘的 draft_content.json——改成相对路径后，zip 解压到任意机器的
    #    剪映草稿目录都能找到素材（绝对路径只在生成机有效）。
    import shutil
    media_dir = draft_dir / "media"
    media_dir.mkdir(parents=True, exist_ok=True)
    local_mp4 = media_dir / ("%s.mp4" % draft_name)
    shutil.copy2(mp4, str(local_mp4))
    content_path = draft_dir / "draft_content.json"
    with open(str(content_path), "r", encoding="utf-8") as f:
        content = json.load(f)
    rel_path = "media/%s.mp4" % draft_name
    for v in content.get("materials", {}).get("videos", []):
        v["path"] = rel_path
    with open(str(content_path), "w", encoding="utf-8") as f:
        json.dump(content, f, ensure_ascii=False, indent=4)

    # draft_meta_info 补上草稿名与时长，避免剪映草稿列表里显示空白
    meta_path = draft_dir / "draft_meta_info.json"
    try:
        with open(str(meta_path), "r", encoding="utf-8") as f:
            meta = json.load(f)
        meta["draft_name"] = title
        meta["tm_duration"] = int(duration * 1000 * 1000)
        with open(str(meta_path), "w", encoding="utf-8") as f:
            json.dump(meta, f, ensure_ascii=False, indent=4)
    except Exception:
        pass
    emit_progress(90)

    # 6) 写导入说明：万一某版剪映不认相对路径，告诉用户怎么重新链接素材
    readme = draft_dir / "导入说明.txt"
    readme.write_text(
        "剪映草稿导入说明\n"
        "================\n\n"
        "1. 剪映 → 全局设置 → 草稿位置，记下草稿目录（如 .../JianyingPro Drafts）。\n"
        "2. 把本压缩包解压，将「%s」整个文件夹放进该草稿目录。\n"
        "3. 重开剪映，草稿列表里应出现「%s」。\n"
        "4. 成片素材已放在 media/ 目录。若提示素材丢失，右键素材 → 重新链接，\n"
        "   选择 media/%s.mp4 即可。\n"
        "5. 字幕是独立文本轨，可逐句改文字/花字/转场/配乐，剪完直接导出或发布。\n\n"
        "时长 %.2fs · %dx%d · %dfps\n" % (draft_name, title, draft_name, duration, width, height, fps),
        encoding="utf-8",
    )

    # 7) 打包 zip（草稿文件夹 + 成片素材 + 说明）
    zip_path = draft_root / ("%s.zip" % draft_name)
    if zip_path.exists():
        zip_path.unlink()
    with zipfile.ZipFile(str(zip_path), "w", zipfile.ZIP_DEFLATED) as zf:
        for file in sorted(draft_dir.rglob("*")):
            if file.is_file():
                zf.write(str(file), str(file.relative_to(draft_root)))
    emit_progress(95)

    return {
        "ok": True,
        "draft_dir": str(draft_dir),
        "zip": str(zip_path),
        "subtitle_count": shot_count,
        "duration": round(duration, 2),
        "width": width,
        "height": height,
        "fps": fps,
    }


def main() -> None:
    if len(sys.argv) < 2:
        write_error("用法: jianying_draft_export.py <spec.json>")
        sys.exit(2)
    try:
        with open(sys.argv[1], "r", encoding="utf-8") as f:
            spec = json.load(f)
        result = build(spec)
        emit_progress(100)
        write_result(result)
    except Exception as e:
        write_error("%s: %s" % (type(e).__name__, e))
        if os.environ.get("JY_EXPORT_DEBUG"):
            traceback.print_exc(file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
