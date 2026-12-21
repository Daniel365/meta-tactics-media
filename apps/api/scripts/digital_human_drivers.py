#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""元弈梦媒 · 数字人驱动层（Python 侧实现）

由 production_render.py 以子进程方式调用，每个驱动一段：

  输入: (形象图 png, 该段音轨 wav, 目标宽高, 该段时长, 该段文本)
  输出: 该段 mp4（**H.264 无音轨**）

为什么要无音轨：production_render.py 的总装是「视频列表 concat + 音频列表 concat
→ 最后 mux」。驱动段如果自带音轨，`concat -c copy` 出来的 video_only 就混进了
音轨，最后再和 audio_all 合成时会双音轨/时长对不上。驱动只负责画面，
音轨由上层那套既有逻辑统一处理——接口边界越窄，换驱动越不容易踩坑。

为什么驱动跑在 Python 而不是 NestJS：
  本地降级驱动要逐帧处理（读 wav 振幅 → 嘴部变形 → 编码），
  这些用 Pillow + numpy + ffmpeg 在 Python 里是几十行，
  在 Node 里要另外拉一堆原生依赖。云端驱动虽然只是 HTTP，
  也放在这里，保持「所有驱动同一个调用形态」，上层脚本不用分支。

用法:
  python3 digital_human_drivers.py <driver_key> <spec.json>

spec.json: { image, audio, output, width, height, text, workdir, index }
stdout 最后一行输出 RESULT:<json>，字段 { ok, detail, error, degraded }
"""
import json
import os
import shutil
import subprocess
import sys
import wave
from pathlib import Path

try:
    import numpy as np
    from PIL import Image, ImageDraw, ImageFilter, ImageFont
except Exception as exc:  # pragma: no cover
    print("FATAL: Pillow/numpy 不可用: %s" % exc, flush=True)
    sys.exit(2)

FONT_CANDIDATES = [
    "/System/Library/Fonts/Hiragino Sans GB.ttc",
    "/System/Library/Fonts/STHeiti Medium.ttc",
    "/System/Library/Fonts/PingFang.ttc",
    "/System/Library/Fonts/Supplemental/Arial Unicode.ttf",
]

# 与 production_render.py 保持一致的配色，保证数字人段落和纯文稿段落视觉统一
WHITE = (245, 242, 236)
MUTED = (176, 170, 182)
ACCENT = (214, 122, 138)


def emit(payload):
    print("RESULT:" + json.dumps(payload, ensure_ascii=False), flush=True)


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


# --------------------------------------------------------------------------
# 音轨振幅：本地驱动用它近似「张嘴幅度」
# --------------------------------------------------------------------------

def mouth_envelope(wav_path, fps=25):
    """读 wav，按视频帧率切成每帧的归一化振幅包络（0..1）。

    16-bit PCM 单声道（production_render.py 的 afconvert 产出就是这个规格）。
    读不出来就返回空列表，调用方据此退回「不张嘴」的静态推近。
    """
    try:
        with wave.open(str(wav_path), "rb") as w:
            n_channels = w.getnchannels()
            sampwidth = w.getsampwidth()
            rate = w.getframerate()
            n_frames = w.getnframes()
            raw = w.readframes(n_frames)
        if sampwidth != 2:
            return []
        samples = np.frombuffer(raw, dtype=np.int16).astype(np.float32)
        if n_channels > 1:
            samples = samples.reshape(-1, n_channels).mean(axis=1)
        if samples.size == 0 or rate <= 0:
            return []
        samples /= 32768.0
        # 每帧覆盖的采样数
        hop = max(1, int(rate / fps))
        n_out = int(len(samples) / hop)
        if n_out <= 0:
            return []
        env = np.array([
            float(np.sqrt(np.mean(samples[i * hop:(i + 1) * hop] ** 2)))
            for i in range(n_out)
        ], dtype=np.float32)
        peak = float(env.max())
        if peak <= 1e-6:
            return []
        # 归一化 + 轻微压缩：避免小音量完全不动、大音量爆掉
        env = np.clip(env / peak, 0.0, 1.0) ** 0.6
        return env.tolist()
    except Exception:
        return []


def detect_face_region(frame):
    """在已经裁好的画幅里找脸区，返回 (cx, mouth_cy, half_w, half_h) 或 None。

    为什么不用写死的比例：竖版口播形象的构图差异很大——半身、胸像、全身，
    脸在画面里的位置从 0.25 到 0.55 都有。写死「脸中心 = 0.42H」在真实素材上
    会把嘴部变形贴到脖子或背景上，看起来像画面在抽动。

    做法：中央带（22%~78% 宽）内逐行取最长连续肤色段宽，平滑后以宽度剖面定脸：
    宽行起点 ≈ 发际线，峰值后宽度持续收窄处 ≈ 下颌；脸高再以 1.28×脸宽封顶，
    避免脖颈/胸口肤色把下颌拖到胸口。暖色背景（货架/灯光）靠中央带 + 较严的
    肤色阈值排除。拿不到（黑白图、极端打光、无人像）返回 None，调用方退回比例估计。
    """
    try:
        a = np.asarray(frame.convert("RGB")).astype(np.int16)
        r, g, b = a[:, :, 0], a[:, :, 1], a[:, :, 2]
        skin = (r > 110) & (g > 55) & (b > 25) & (r > g) & (g >= b) & (r - g > 28) & (r - b > 45)
        h, w = skin.shape
        skin[int(h * 0.72):, :] = False
        skin[:, :int(w * 0.22)] = False
        skin[:, int(w * 0.78):] = False
        if int(skin.sum()) < w * h * 0.005:
            return None
        widths = np.zeros(h)
        centers = np.zeros(h)
        for y in range(h):
            row = skin[y]
            if not row.any():
                continue
            d = np.diff(np.concatenate(([0], row.view(np.int8), [0])))
            starts = np.where(d == 1)[0]
            ends = np.where(d == -1)[0]
            i = int(np.argmax(ends - starts))
            widths[y] = ends[i] - starts[i]
            centers[y] = (starts[i] + ends[i]) / 2
        # 61 行滑动均值平滑：眼睛/刘海造成的宽度凹陷不该被当成下颌
        sm = np.convolve(widths, np.ones(61) / 61, mode="same")
        maxw = float(sm.max())
        if maxw < w * 0.08:
            return None
        peak = int(np.argmax(sm))
        top = int(np.where(sm > maxw * 0.45)[0][0])
        bottom, gap = peak, 0
        for y in range(peak, int(h * 0.72)):
            if sm[y] > maxw * 0.62:
                bottom, gap = y, 0
            else:
                gap += 1
                if gap > 80:
                    break
        # 脸高封顶：脖颈/胸口肤色连成一片时 bottom 会一路拖到胸口
        bottom = min(bottom, int(top + 1.28 * maxw))
        if bottom - top < h * 0.06:
            return None
        sel = sm[top:bottom + 1] > maxw * 0.6
        cx = int(np.median(centers[top:bottom + 1][sel])) if sel.any() else w // 2
        mouth_cy = int(top + 0.78 * (bottom - top))
        half_w = max(8, int(maxw * 0.24))
        half_h = max(4, int((bottom - top) * 0.09))
        return cx, mouth_cy, half_w, half_h
    except Exception:
        return None


# --------------------------------------------------------------------------
# 本地降级驱动：形象图 + 振幅近似张嘴 + 缓慢推近 + 字幕
# --------------------------------------------------------------------------

def render_local(spec):
    """本机零外部依赖的降级驱动。

    它不是真正的口型模型——没有音素对齐、没有唇形预测。
    做法是：把形象图按画幅裁切铺满 → 逐帧对嘴部区域做轻微纵向拉伸（幅度跟音量走）
    → 缓慢推近 → 底部烧字幕。产物是一段「有人的口播视频」，
    效果远不如 MuseTalk/即梦，但链路完整、可离线、可当天跑通。

    degraded=True 会一路传到 result.json 的 warnings，用户看得到这是降级近似，
    不会被当成真口型模型的效果。
    """
    ffmpeg = find_ffmpeg()
    image_path = spec["image"]
    audio_path = spec["audio"]
    output = spec["output"]
    width = int(spec["width"])
    height = int(spec["height"])
    workdir = Path(spec["workdir"])
    index = int(spec.get("index", 0))
    text = (spec.get("text") or "").strip()

    if not os.path.isfile(image_path):
        return {"ok": False, "error": "形象图不存在：%s" % image_path}
    if not os.path.isfile(audio_path):
        return {"ok": False, "error": "音轨不存在：%s" % audio_path}

    # 1) 形象图铺满画幅（cover 裁切，不拉伸变形）
    try:
        src = Image.open(image_path).convert("RGB")
    except Exception as exc:
        return {"ok": False, "error": "形象图无法解码：%s" % exc}

    scale = max(width / src.width, height / src.height)
    new_w, new_h = int(src.width * scale + 0.5), int(src.height * scale + 0.5)
    src = src.resize((new_w, new_h), Image.LANCZOS)
    left = (new_w - width) // 2
    # 竖版时人脸通常在画面上部，纵向裁切往上偏一点，别把脸切掉
    top = 0 if new_h <= height else int((new_h - height) * 0.28)
    base = src.crop((left, top, left + width, top + height))

    # 2) 音轨包络 → 每帧嘴部开合
    # 时长以调用方给的为准（它已经 probe 过音轨并 clamp 到 1..120s），
    # 保证这一段画面的帧数与 audio_i.wav 的长度严格对齐——
    # 总装是视频流和音频流各自 concat，错一帧都会让后续段整体偏移。
    fps = 25
    dur = float(spec.get("duration") or 0) or 3.0
    dur = max(1.0, min(dur, 120.0))
    n_frames = max(1, int(round(dur * fps)))
    env = mouth_envelope(audio_path, fps)

    # 嘴部区域：优先按检测到的肤色区域定位，检测不到才退回按比例估计
    region = detect_face_region(base)
    if region:
        face_cx, face_cy, half_w, half_h = region
        mouth_w, mouth_h = half_w * 2, half_h * 2
    else:
        face_cx = int(width * 0.5)
        face_cy = int(height * 0.42)
        mouth_w = int(width * 0.16)
        mouth_h = int(height * 0.045)

    font_path = find_font()
    try:
        sub_font = ImageFont.truetype(font_path, int(width * 0.030)) if font_path else ImageFont.load_default()
    except Exception:
        sub_font = ImageFont.load_default()

    def wrap(text_value, font, max_width, draw_probe):
        lines, cur = [], ""
        for ch in text_value:
            test = cur + ch
            try:
                w = draw_probe.textlength(test, font=font)
            except Exception:
                w = len(test) * getattr(font, "size", 20) * 0.9
            if w > max_width and cur:
                lines.append(cur)
                cur = ch
            else:
                cur = test
        if cur:
            lines.append(cur)
        return lines

    probe_draw = ImageDraw.Draw(base)
    sub_lines = wrap(text, sub_font, width * 0.88, probe_draw)[:2] if text else []

    try:
        proc = subprocess.Popen(
            [ffmpeg, "-y", "-hide_banner", "-loglevel", "error",
             "-f", "rawvideo", "-pix_fmt", "rgb24",
             "-s", "%dx%d" % (width, height), "-r", str(fps), "-i", "-",
             "-c:v", "libx264", "-preset", "veryfast", "-crf", "23",
             "-pix_fmt", "yuv420p", "-r", str(fps), "-an", str(output)],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        )
    except Exception as exc:
        return {"ok": False, "error": "无法启动 ffmpeg：%s" % exc}

    # 呼吸缩放：预放大一圈，每帧按正弦在 1.00~1.05 间裁切回画幅，
    # 静态形象也有轻微生命感（不是真口型/真动作，产物角标如实标注）。
    import math
    big = base.resize((int(width * 1.08), int(height * 1.08)), Image.BILINEAR)
    try:
        for f in range(n_frames):
            zoom = 1.0 + 0.025 + 0.025 * math.sin(2 * math.pi * f / (fps * 4.0))
            cw = int(big.width / zoom)
            ch = int(big.height / zoom)
            left = (big.width - cw) // 2
            top = (big.height - ch) // 2
            frame = big.crop((left, top, left + cw, top + ch)).resize((width, height), Image.BILINEAR)
            # 嘴部坐标从 base 坐标系换算到本帧（裁切偏移 + 缩放）
            fx = width / cw
            fy = height / ch
            m_cx = int((face_cx * 1.08 - left) * fx)
            m_cy = int((face_cy * 1.08 - top) * fy)
            m_w = max(8, int(mouth_w * 1.08 * fx))
            m_h = max(4, int(mouth_h * 1.08 * fy))
            amp = env[f] if f < len(env) else 0.0

            # 嘴部近似：从脸区下半部取一条横向切片，按音量纵向缩放后贴回。
            # 音量小的时候缩放≈1（几乎不动），避免静音段嘴一直在抖。
            if amp > 0.02:
                cy = m_cy
                box = (max(0, m_cx - m_w // 2), max(0, cy - m_h // 2),
                       min(width, m_cx + m_w // 2), min(height, cy + m_h // 2))
                if box[2] > box[0] and box[3] > box[1]:
                    patch = frame.crop(box)
                    stretch = 1.0 + 0.28 * amp
                    ph = max(1, int(patch.height * stretch))
                    patch = patch.resize((patch.width, ph), Image.BILINEAR)
                    # 以原区域中线为基准对齐，避免下巴整体上移；
                    # 椭圆羽化遮罩贴回，避免写实人像上出现矩形贴片边
                    oy = box[1] + (patch.height - ph) // 2
                    mask = Image.new("L", patch.size, 0)
                    md = ImageDraw.Draw(mask)
                    inset = max(4, patch.width // 10)
                    md.ellipse([inset, 2, patch.width - inset, patch.height - 2], fill=255)
                    mask = mask.filter(ImageFilter.GaussianBlur(radius=max(3, patch.width // 24)))
                    frame.paste(patch, (box[0], oy), mask)

            draw = ImageDraw.Draw(frame)
            # 字幕：底部安全区，和纯文稿段落的烧录字幕位置接近
            if sub_lines:
                y = int(height * 0.86) - len(sub_lines) * int(width * 0.038)
                for line in sub_lines:
                    try:
                        lw = draw.textlength(line, font=sub_font)
                    except Exception:
                        lw = len(line) * getattr(sub_font, "size", 20)
                    draw.text(((width - lw) / 2, y), line, font=sub_font, fill=WHITE)
                    y += int(width * 0.042)

            # 右下角驱动角标：让降级产物在任何截图里都看得出不是真口型模型
            draw.text((width * 0.04, height * 0.955), "形象合成 · 非真口型驱动", font=sub_font, fill=MUTED)

            proc.stdin.write(frame.tobytes())
    finally:
        try:
            proc.stdin.close()
        except Exception:
            pass

    stderr = proc.stderr.read().decode("utf-8", "ignore")
    code = proc.wait()
    if code != 0 or not os.path.isfile(output):
        return {"ok": False, "error": "ffmpeg 编码失败：%s" % stderr[-400:]}

    return {
        "ok": True,
        "degraded": True,
        "detail": "本地形象合成：形象图 + 呼吸缩放 + 振幅近似张嘴 + 字幕烧录（非真口型驱动；无音轨，音轨由上层统一总装）",
    }


# --------------------------------------------------------------------------
# 云端 / GPU 驱动：骨架
# --------------------------------------------------------------------------

def render_jimeng(spec):
    """即梦/火山数字人快速模式（A 档）。

    接口已经在这里落位，缺的只有真实凭据与开通的能力：
      - 需要 JIMENG_ACCESS_KEY / JIMENG_SECRET_KEY（火山 OpenAPI 签名）
      - 需要控制台开通「即梦数字人快速模式」
      - 单次音频建议 <15 秒、并发 1、输出 480P、1 元/秒

    上层是逐段驱动的，天然满足 <15 秒约束；段太长时应在这里切片，
    而不是把整条稿子丢给云端一次成片。
    """
    access_key = os.environ.get("JIMENG_ACCESS_KEY", "").strip()
    secret_key = os.environ.get("JIMENG_SECRET_KEY", "").strip()
    if not access_key or not secret_key:
        return {
            "ok": False,
            "error": "即梦驱动未配置：缺少 JIMENG_ACCESS_KEY / JIMENG_SECRET_KEY",
        }
    # 真实实现落点：签名 → 上传形象图与音频 → 提交任务 → 轮询 → 取回 mp4。
    # 在凭据与开通状态确认前不写死请求体，避免用假参数跑出一堆 4xx。
    return {"ok": False, "error": "即梦驱动已接接口但未实现签名与轮询（凭据已配置）"}


def render_musetalk(spec):
    """本地 MuseTalk 推理服务（C 档）。

    接口落点：NestJS 侧把 (形象图, 音轨) POST 给独立部署的 Python 推理服务，
    该服务返回驱动后的 mp4。MuseTalk 是 MIT、中文实测好、V100 上 30fps+，
    是自托管首选；它需要 NVIDIA GPU，所以这里只做可用性探测。
    """
    endpoint = os.environ.get("MUSETALK_ENDPOINT", "").strip()
    if not endpoint:
        return {
            "ok": False,
            "error": "MuseTalk 驱动未配置：缺少 MUSETALK_ENDPOINT（需 GPU 推理服务）",
        }
    return {"ok": False, "error": "MuseTalk 驱动已接接口但未实现调用（endpoint 已配置）"}


DRIVERS = {
    "local": render_local,
    "jimeng": render_jimeng,
    "musetalk": render_musetalk,
}


def main():
    if len(sys.argv) < 3:
        emit({"ok": False, "error": "用法: digital_human_drivers.py <driver> <spec.json>"})
        return
    key = sys.argv[1]
    spec_path = Path(sys.argv[2]).resolve()
    with open(spec_path, "r", encoding="utf-8") as f:
        spec = json.load(f)
    fn = DRIVERS.get(key)
    if not fn:
        emit({"ok": False, "error": "未知驱动：%s。可选：%s" % (key, " / ".join(DRIVERS))})
        return
    try:
        emit(fn(spec))
    except Exception as exc:
        emit({"ok": False, "error": "%s: %s" % (type(exc).__name__, exc)})


if __name__ == "__main__":
    main()
