#!/usr/bin/env python3
"""浏览器录音 → faster-whisper 中文转写（输入框/全局语音的后端 STT）。

用法：
  python3 transcribe_upload.py --file <webm|wav|mp3> [--model small]

stdout 只打印一行严格 JSON：{"ok":bool,"text":str,"error":str,"provider":"faster-whisper"}
ctranslate2 / MPS 等底层 warning 全部重定向到 stderr，绝不污染 stdout（否则 Node 侧 JSON.parse 整段失败）。
模型由 TRANSCRIBE_MODEL 环境变量覆盖，默认 small；本机已缓存 Systran/faster-whisper-small 可离线跑。
ffmpeg 用 imageio-ffmpeg 自带二进制，解码成 16kHz/mono PCM 数组后直接喂给 faster-whisper
（不经 WAV 文件，也不让 faster-whisper 用 PyAV 自己读，原因见 to_pcm 的注释）。
"""
import argparse
import json
import math
import os
import subprocess
import sys


def ffmpeg_bin():
    try:
        import imageio_ffmpeg
        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception:
        return "ffmpeg"


def to_pcm(src):
    """ffmpeg 解码成 16k 单声道 float32 数组，直接喂给 WhisperModel。

    为什么不写成 wav 文件、让 faster-whisper 自己读：
    faster-whisper 1.2.1 的 decode_audio 调 `av.open(..., metadata_errors="ignore")`，
    而 PyAV 15+ 移除了这个参数，装到 19.x 就会抛
    `TypeError: open() got an unexpected keyword argument 'metadata_errors'`。
    直接把 PCM 数组传进去可以完全绕开 PyAV，顺带省掉一次磁盘往返。
    （与 transcribe.py 的 extract_audio 同一修法，两处必须保持一致。）
    """
    import numpy as np

    ff = ffmpeg_bin()
    r = subprocess.run(
        [ff, "-hide_banner", "-loglevel", "error", "-i", src,
         "-vn", "-ac", "1", "-ar", "16000", "-f", "f32le", "-"],
        stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=120,
    )
    if r.returncode != 0:
        raise RuntimeError("ffmpeg 抽取音频失败: " + r.stderr.decode("utf-8", "ignore")[-300:])
    return np.frombuffer(r.stdout, dtype=np.dtype("<f4")).copy()


def pcm_rms_db(pcm):
    """算整段 PCM 的 RMS 电平（dBFS）。静音约 -100，正常说话约 -40~-15。"""
    try:
        import numpy as np

        if pcm is None or pcm.size == 0:
            return -100.0
        rms = float(np.sqrt(np.mean(np.square(pcm, dtype=np.float64))))
        if rms <= 1e-8:
            return -100.0
        return 20.0 * math.log10(rms)
    except Exception:
        return -100.0


def silence_stdout():
    """把 fd1 重定向到 fd2：底层 C++ warning 走 stderr，stdout 只留给最终 JSON。返回原 fd 供恢复。"""
    saved = None
    try:
        saved = os.dup(1)
        os.dup2(2, 1)
    except OSError:
        saved = None
    return saved


def restore_stdout(saved):
    if saved is None:
        return
    try:
        os.dup2(saved, 1)
        os.close(saved)
    except OSError:
        pass


def collect_valid_text(segments):
    """只收 no_speech_prob < 0.6 的段。

    实测：纯 440Hz 音调在关 VAD 重试时会被 whisper 强行解码成「请不吝点赞 订阅…」，
    但该段 no_speech_prob=0.848；真实中文语音 no_speech_prob≈0.01。用该阈值挡掉幻听。
    """
    parts = []
    for seg in segments:
        try:
            prob = float(getattr(seg, "no_speech_prob", 0.0) or 0.0)
        except (TypeError, ValueError):
            prob = 0.0
        if prob >= 0.6:
            continue  # 非语音 / 幻听段
        text = (getattr(seg, "text", "") or "").strip()
        if text:
            parts.append(text)
    return "".join(parts).strip()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--file", required=True)
    ap.add_argument("--model", default=os.environ.get("TRANSCRIBE_MODEL", "small"))
    args = ap.parse_args()

    result = {"ok": False, "text": "", "error": "", "provider": "faster-whisper"}
    exit_code = 0
    saved_stdout = silence_stdout()
    try:
        try:
            pcm = to_pcm(args.file)
            level = pcm_rms_db(pcm)

            # 真静音（<-55dB）：麦克风没抓到声音，直接给明确原因，不让 whisper 空跑。
            if level < -55.0:
                result["error"] = "没有采集到声音，请检查麦克风是否选中、音量是否打开后重试"
            else:
                from faster_whisper import WhisperModel
                model = WhisperModel(args.model, device="cpu", compute_type="int8")
                prompt = "以下是一段中文语音输入，内容可能涉及口播稿、标题、AI工具与自媒体创作。"
                segments, _ = model.transcribe(
                    pcm, language="zh", beam_size=1, vad_filter=True, initial_prompt=prompt,
                )
                text = collect_valid_text(segments)

                # VAD 可能把轻声/远场整段过滤掉：有声音却空文本时，关掉 VAD 再试一次，
                # 但同样要做幻听过滤（纯音调正是在这一步被误解码成中文）。
                if not text:
                    segments, _ = model.transcribe(
                        pcm, language="zh", beam_size=5, vad_filter=False, initial_prompt=prompt,
                    )
                    text = collect_valid_text(segments)

                if text:
                    result.update({"ok": True, "text": text})
                else:
                    result["error"] = "采集到了声音但没能识别成文字，请靠近麦克风、放慢语速再试一次"
        except Exception as exc:  # noqa: BLE001
            result["error"] = f"{type(exc).__name__}: {exc}"[:500]
            exit_code = 2
    finally:
        restore_stdout(saved_stdout)
    # stdout 已恢复，此处是唯一一行输出，Node 侧 JSON.parse 可直接解析。
    print(json.dumps(result, ensure_ascii=False))
    return exit_code


if __name__ == "__main__":
    sys.exit(main())
