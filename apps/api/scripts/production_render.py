#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""元弈梦媒 · 成片合成流水线（本地 fixture）

由 NestJS ProductionService spawn 调用，全部逻辑只依赖本机：
  - macOS say / afconvert 做中文 TTS
  - Pillow + 系统中文字体画分段画面（字幕烧录进画面，中文必定可见）
  - ffmpeg（imageio-ffmpeg 自带）做 zoompan 推近、分段拼接、音画总装
  - 同时产出 .srt 字幕文件供二次复用

用法: python3 production_render.py /path/to/job.json
job.json: { job_id, workspace_id, script, title, ratio, voice, output, srt, workdir,
            avatar?: { id, name, driver, image } }
stdout 逐行输出 PROGRESS:<0-100> 供上层刷新进度；最终写 result.json 到 workdir。

画面来源有两个分支：
  - 无 avatar        → 渐变背景 + 标题 + 烧录字幕 + zoompan 推近（原行为）
  - 有 avatar.image  → 调 digital_human_drivers.py 驱动形象图出该段 mp4
                       驱动失败时**降级回文稿画面**并追加 warning，不整条任务失败
                       （形象图坏了不该让用户的稿子白等一轮）
"""
import json
import math
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

try:
    from PIL import Image, ImageDraw, ImageFont
except Exception as exc:  # pragma: no cover
    print("FATAL: Pillow 不可用: %s" % exc, flush=True)
    sys.exit(2)

FONT_CANDIDATES = [
    "/System/Library/Fonts/Hiragino Sans GB.ttc",
    "/System/Library/Fonts/STHeiti Medium.ttc",
    "/System/Library/Fonts/PingFang.ttc",
    "/System/Library/Fonts/Supplemental/Arial Unicode.ttf",
]

TOP_COLOR = (16, 24, 40)
BOTTOM_COLOR = (52, 30, 62)
ACCENT = (214, 122, 138)
WHITE = (245, 242, 236)
MUTED = (176, 170, 182)


def progress(n):
    print("PROGRESS:%d" % int(n), flush=True)


def find_ffmpeg():
    try:
        import imageio_ffmpeg
        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception:
        return shutil.which("ffmpeg") or "ffmpeg"


def find_font():
    for p in FONT_CANDIDATES:
        if os.path.isfile(p):
            return p
    return None


def run(cmd, timeout=180):
    return subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=timeout)


def split_script(script):
    """按空行 / 换行分段，单段过长时按 ~80 字折行，最多 30 段。"""
    raw = [re.sub(r"\s+", " ", line).strip() for line in script.splitlines()]
    segs = []
    buf = ""
    for line in raw:
        if not line:
            if buf:
                segs.append(buf)
                buf = ""
            continue
        if buf and len(buf) + len(line) > 80:
            segs.append(buf)
            buf = line
        else:
            buf = (buf + line) if buf else line
    if buf:
        segs.append(buf)
    return segs[:30] or ["（口播稿为空，已生成占位画面）"]


def probe_duration(path, ffmpeg):
    r = run([ffmpeg, "-hide_banner", "-i", str(path)], timeout=30)
    m = re.search(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)", r.stderr.decode("utf-8", "ignore"))
    if not m:
        return None
    h, mi, s = int(m.group(1)), int(m.group(2)), float(m.group(3))
    return h * 3600 + mi * 60 + s


def tts(voice, text, out_wav, workdir, index, ffmpeg):
    """say 生成 aiff → afconvert 转 wav；声音不可用时降级默认中文声，再失败返回 False。"""
    aiff = workdir / ("tts_%d.aiff" % index)
    if aiff.exists():
        aiff.unlink()
    attempts = [voice] if voice else []
    if "Tingting" not in attempts:
        attempts.append("Tingting")
    attempts.append(None)  # 最后兜底：系统默认声音
    for v in attempts:
        cmd = ["say"]
        if v:
            cmd += ["-v", v]
        cmd += ["-o", str(aiff), text]
        try:
            r = run(cmd, timeout=90)
        except Exception:
            continue
        if r.returncode == 0 and aiff.exists() and aiff.stat().st_size > 800:
            c = run(
                ["afconvert", "-f", "WAVE", "-d", "LEI16@22050", "-c", "1", str(aiff), str(out_wav)],
                timeout=60,
            )
            if c.returncode == 0 and out_wav.exists() and out_wav.stat().st_size > 100:
                return True
    # TTS 全失败：用静音 wav 顶上，保证总装仍可完成
    run(
        [ffmpeg, "-y", "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i",
         "anullsrc=r=22050:cl=mono", "-t", "3", "-c:a", "pcm_s16le", str(out_wav)],
        timeout=60,
    )
    return False


def wrap_text(draw, text, font, max_width):
    lines, cur = [], ""
    for ch in text:
        if ch == "\n":
            if cur:
                lines.append(cur)
                cur = ""
            continue
        test = cur + ch
        try:
            width = draw.textlength(test, font=font)
        except Exception:
            width = len(test) * font.size * 0.9
        if width > max_width and cur:
            lines.append(cur)
            cur = ch
        else:
            cur = test
    if cur:
        lines.append(cur)
    return lines


def draw_gradient(size, top, bottom):
    w, h = size
    img = Image.new("RGB", (w, h))
    d = ImageDraw.Draw(img)
    for y in range(h):
        t = y / max(1, h - 1)
        c = tuple(int(top[i] * (1 - t) + bottom[i] * t) for i in range(3))
        d.line([(0, y), (w, y)], fill=c)
    return img, d


def make_frame(index, total, title, text, ratio, out_png, font_path, subtitles=True):
    if ratio == "16:9":
        w, h = 1920, 1080
    else:
        w, h = 1080, 1920
    img, d = draw_gradient((w, h), TOP_COLOR, BOTTOM_COLOR)

    # 柔光装饰块（纯色半透明感，用实心色近似，避免 alpha_composite 开销）
    pad = int(w * 0.075)
    d.rounded_rectangle(
        [pad, int(h * 0.10), w - pad, int(h * 0.90)],
        radius=int(w * 0.035),
        outline=(74, 58, 82),
        width=max(2, int(w * 0.0018)),
    )
    d.rectangle([pad, int(h * 0.235), w - pad, int(h * 0.238)], fill=ACCENT)

    font_path = font_path or ""
    try:
        title_font = ImageFont.truetype(font_path, int(w * 0.042))
        body_font = ImageFont.truetype(font_path, int(w * (0.036 if ratio == "16:9" else 0.034)))
        small_font = ImageFont.truetype(font_path, int(w * 0.020))
    except Exception:
        title_font = ImageFont.load_default()
        body_font = ImageFont.load_default()
        small_font = ImageFont.load_default()

    title = (title or "元弈梦媒 · 成片").strip()
    title_lines = wrap_text(d, title, title_font, w - pad * 2)[:2]
    y = int(h * 0.12)
    for line in title_lines:
        d.text((pad + int(w * 0.012), y), line, font=title_font, fill=WHITE)
        y += int(w * 0.055)

    d.text((pad + int(w * 0.012), int(h * 0.255)), "口播稿 · 第 %d / %d 段" % (index + 1, total),
           font=small_font, fill=ACCENT)

    # subtitles=False：不烧录口播正文（标题/段号保留），与后端字幕开关契约一致
    body_lines = wrap_text(d, text, body_font, w - pad * 2 - int(w * 0.02)) if subtitles else []
    max_lines = 9 if ratio == "16:9" else 14
    if len(body_lines) > max_lines:
        body_lines = body_lines[: max_lines - 1] + ["…"]
    line_h = int(w * (0.058 if ratio == "16:9" else 0.055))
    by = int(h * 0.31)
    for line in body_lines:
        d.text((pad + int(w * 0.012), by), line, font=body_font, fill=WHITE)
        by += line_h

    # 底部进度条
    bar_w = w - pad * 2
    d.rounded_rectangle([pad, int(h * 0.845), pad + bar_w, int(h * 0.853)], radius=4, fill=(70, 62, 80))
    filled = int(bar_w * (index + 1) / total)
    if filled > 0:
        d.rounded_rectangle([pad, int(h * 0.845), pad + filled, int(h * 0.853)], radius=4, fill=ACCENT)
    d.text((pad, int(h * 0.875)), "ME T A D R E A M  ·  自动成片", font=small_font, fill=MUTED)

    img.save(out_png)
    return w, h


def srt_time(t):
    h = int(t // 3600)
    m = int((t % 3600) // 60)
    s = int(t % 60)
    ms = int(round((t - int(t)) * 1000))
    return "%02d:%02d:%02d,%03d" % (h, m, s, ms)


def write_srt(segments, srt_path):
    with open(srt_path, "w", encoding="utf-8") as f:
        cursor = 0.0
        for i, seg in enumerate(segments):
            start = cursor
            end = cursor + seg["duration"]
            f.write("%d\n%s --> %s\n%s\n\n" % (i + 1, srt_time(start), srt_time(end), seg["text"]))
            cursor = end
    return cursor


def concat_list(path, files):
    with open(path, "w", encoding="utf-8") as f:
        for p in files:
            f.write("file '%s'\n" % str(p).replace("'", "'\\''"))


def call_driver(driver_key, spec, workdir, index):
    """调数字人驱动，返回 {ok, degraded, detail, error}。

    驱动是独立脚本（digital_human_drivers.py），用同一个解释器跑：
    渲染链路和驱动层必须共享 Pillow/numpy/ffmpeg 那套依赖，
    换成别的解释器会在驱动里 FATAL，而这里看不出原因。
    """
    drivers_script = Path(__file__).resolve().parent / "digital_human_drivers.py"
    if not drivers_script.is_file():
        return {"ok": False, "error": "驱动脚本缺失：%s" % drivers_script}
    spec_path = workdir / ("driver_%d.json" % index)
    try:
        with open(spec_path, "w", encoding="utf-8") as f:
            json.dump(spec, f, ensure_ascii=False)
    except Exception as exc:
        return {"ok": False, "error": "写驱动 spec 失败：%s" % exc
                }
    try:
        r = run([sys.executable, str(drivers_script), driver_key, str(spec_path)], timeout=600)
    except Exception as exc:
        return {"ok": False, "error": "调用驱动失败：%s" % exc}
    out = r.stdout.decode("utf-8", "ignore")
    for line in reversed(out.strip().splitlines()):
        if line.startswith("RESULT:"):
            try:
                return json.loads(line[len("RESULT:"):])
            except Exception:
                break
    err = r.stderr.decode("utf-8", "ignore")[-400:]
    return {"ok": False, "error": "驱动无有效返回（退出码 %s）：%s" % (r.returncode, err)}


def main():
    if len(sys.argv) < 2:
        print("FATAL: 缺少 job.json 参数", flush=True)
        sys.exit(2)
    job_path = Path(sys.argv[1]).resolve()
    with open(job_path, "r", encoding="utf-8") as f:
        job = json.load(f)

    workdir = Path(job["workdir"]).resolve()
    workdir.mkdir(parents=True, exist_ok=True)
    output = Path(job["output"]).resolve()
    output.parent.mkdir(parents=True, exist_ok=True)
    srt_path = Path(job["srt"]).resolve()

    ffmpeg = find_ffmpeg()
    font = find_font()
    ratio = job.get("ratio") if job.get("ratio") in ("9:16", "16:9") else "9:16"
    voice = job.get("voice") or "Tingting"
    subtitles = job.get("subtitles") is not False
    title = job.get("title") or "未命名成片"
    raw_segments = job.get("segments")
    if isinstance(raw_segments, list) and raw_segments:
        # 成片选的文本模型（本地引擎 / BYOK）断好的字幕短句；缺失/为空则回落本地 split_script
        segs = [{"text": str(s)} for s in raw_segments if str(s).strip()]
    else:
        segs = []
    if not segs:
        segs = [{"text": s} for s in split_script(job.get("script") or "")]
    warnings = []

    progress(6)
    frames, audios, videos = [], [], []
    total = len(segs)

    # 数字人：avatar.image 存在才走驱动分支；驱动失败逐段降级回文稿画面
    avatar = job.get("avatar") or {}
    avatar_image = str(avatar.get("image") or "")
    avatar_driver = str(avatar.get("driver") or "local")
    use_avatar = bool(avatar_image and os.path.isfile(avatar_image))
    if avatar_image and not use_avatar:
        warnings.append("数字人形象图不存在，已整条降级为文稿画面")
    if use_avatar:
        out_w, out_h = (1920, 1080) if ratio == "16:9" else (1080, 1920)

    for i, seg in enumerate(segs):
        seg_text = seg["text"]
        wav = workdir / ("audio_%d.wav" % i)
        ok = tts(voice, seg_text, wav, workdir, i, ffmpeg)
        if not ok:
            warnings.append("第 %d 段 TTS 失败，已用静音替代" % (i + 1))
        dur = probe_duration(wav, ffmpeg) or 3.0
        dur = max(1.0, min(dur, 120.0))

        seg_mp4 = workdir / ("segment_%d.mp4" % i)

        # ---- 分支 A：数字人驱动 ----
        drv = None
        if use_avatar:
            drv = call_driver(avatar_driver, {
                "image": avatar_image,
                "audio": str(wav),
                "output": str(seg_mp4),
                "width": out_w, "height": out_h,
                "duration": round(dur, 3),
                "text": seg_text,
                "workdir": str(workdir),
                "index": i,
            }, workdir, i)
            if drv.get("ok") and seg_mp4.exists():
                if drv.get("degraded"):
                    warnings.append("第 %d 段：%s" % (i + 1, drv.get("detail") or "驱动降级"))
                videos.append(seg_mp4)
                audios.append(wav)
                segs[i]["duration"] = dur
                progress(6 + int(66 * (i + 1) / total))
                continue
            # 驱动失败：这一段落回文稿画面，不整条任务失败
            warnings.append("第 %d 段数字人驱动失败，已降级为文稿画面：%s"
                            % (i + 1, str(drv.get("error") or "")[:200]))

        # ---- 分支 B：文稿画面（原行为；也是数字人驱动失败时的兜底）----
        png = workdir / ("frame_%d.png" % i)
        fw, fh = make_frame(i, total, title, seg_text, ratio, png, font, subtitles)
        frames.append(png)

        vf = (
            "zoompan=z='min(zoom+0.0007,1.08)':x='iw/2-(iw/zoom/2)':"
            "y='ih/2-(ih/zoom/2)':d=1:s=%dx%d:fps=25,format=yuv420p" % (fw, fh)
        )
        cmd = [
            ffmpeg, "-y", "-hide_banner", "-loglevel", "error",
            "-loop", "1", "-framerate", "25", "-i", str(png),
            "-t", "%.3f" % dur, "-vf", vf,
            "-c:v", "libx264", "-preset", "veryfast", "-crf", "23",
            "-pix_fmt", "yuv420p", "-r", "25", str(seg_mp4),
        ]
        r = run(cmd, timeout=180)
        if r.returncode != 0 or not seg_mp4.exists():
            # zoompan 兜底：静态图直接定时长，无需运镜
            warnings.append("第 %d 段 zoompan 失败，已降级为静态画面" % (i + 1))
            cmd = [
                ffmpeg, "-y", "-hide_banner", "-loglevel", "error",
                "-loop", "1", "-framerate", "25", "-i", str(png),
                "-t", "%.3f" % dur, "-vf", "scale=%d:%d,format=yuv420p" % (fw, fh),
                "-c:v", "libx264", "-preset", "veryfast", "-crf", "23",
                "-pix_fmt", "yuv420p", str(seg_mp4),
            ]
            r = run(cmd, timeout=180)
            if r.returncode != 0:
                raise RuntimeError("第 %d 段视频生成失败: %s" % (i + 1, r.stderr.decode("utf-8", "ignore")[-400:]))
        videos.append(seg_mp4)
        audios.append(wav)
        segs[i]["duration"] = dur
        progress(6 + int(66 * (i + 1) / total))

    progress(76)
    total_duration = write_srt(segs, srt_path) if subtitles else sum(s.get("duration", 0) for s in segs)

    video_list = workdir / "video_list.txt"
    audio_list = workdir / "audio_list.txt"
    concat_list(video_list, videos)
    concat_list(audio_list, audios)

    video_only = workdir / "video_only.mp4"
    audio_all = workdir / "audio_all.wav"
    r = run([ffmpeg, "-y", "-hide_banner", "-loglevel", "error", "-f", "concat", "-safe", "0",
             "-i", str(video_list), "-c", "copy", str(video_only)], timeout=300)
    if r.returncode != 0:
        raise RuntimeError("视频拼接失败: %s" % r.stderr.decode("utf-8", "ignore")[-400:])
    r = run([ffmpeg, "-y", "-hide_banner", "-loglevel", "error", "-f", "concat", "-safe", "0",
             "-i", str(audio_list), "-c", "copy", str(audio_all)], timeout=300)
    if r.returncode != 0:
        raise RuntimeError("音频拼接失败: %s" % r.stderr.decode("utf-8", "ignore")[-400:])

    progress(88)
    r = run([
        ffmpeg, "-y", "-hide_banner", "-loglevel", "error",
        "-i", str(video_only), "-i", str(audio_all),
        "-c:v", "copy", "-c:a", "aac", "-b:a", "128k",
        "-shortest", "-movflags", "+faststart", str(output),
    ], timeout=300)
    if r.returncode != 0 or not output.exists():
        raise RuntimeError("总装失败: %s" % r.stderr.decode("utf-8", "ignore")[-400:])

    progress(100)
    result = {
        "status": "success",
        "output": str(output),
        "srt": str(srt_path) if subtitles else "",
        "ratio": ratio,
        "voice": voice,
        "avatar": {
            "id": avatar.get("id") or "",
            "name": avatar.get("name") or "",
            "driver": avatar_driver if use_avatar else "",
        } if avatar_image else None,
        "segments": total,
        "duration": round(total_duration, 2),
        "size": output.stat().st_size,
        "warnings": warnings,
        "font": font,
    }
    with open(workdir / "result.json", "w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=False)
    print("RESULT:" + json.dumps(result, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        msg = str(exc)
        try:
            with open(Path(sys.argv[1]).resolve().parent / "result.json", "w", encoding="utf-8") as f:
                json.dump({"status": "failed", "error": msg}, f, ensure_ascii=False)
        except Exception:
            pass
        print("FATAL:" + msg, flush=True)
        sys.exit(1)
