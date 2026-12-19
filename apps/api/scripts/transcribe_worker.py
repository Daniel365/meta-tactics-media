#!/usr/bin/env python3
"""常驻 faster-whisper 转写 worker —— 消除「每次 partial 重载模型 2.86s」的根因。

与 transcribe_upload.py（一次性脚本）的区别：
  - transcribe_upload.py：每次请求 spawn 一个 python3 → WhisperModel(...) 重新加载模型
    （本机实测 small/int8 加载 2.86s），边说边转写根本来不及出第一个字。
  - 本 worker：进程启动时加载模型一次，之后常驻循环，stdin 每行一个请求 JSON，
    stdout 每行一个结果 JSON（严格单行，与 transcribe_upload.py 协议完全一致，
    NestJS TranscribeService 无需改动即可切换）。

协议：
  请求: {"id": 1, "file": "/path/to/audio.webm", "model": "small"}
  响应: {"id": 1, "ok": true, "text": "...", "error": "", "provider": "faster-whisper"}

底层 warning / ctranslate2 日志全部重定向到 stderr，绝不污染 stdout。
模型由 TRANSCRIBE_MODEL 环境变量覆盖，默认 small（本机已缓存，可离线）。
"""
import json
import os
import sys

# stderr 保留日志，stdout 只留给 JSON 行。redirect 必须在 import faster_whisper 之前，
# 因为底层 C++ 扩展可能在 import/加载时往 fd1 打 warning。
_saved_stdout = None
try:
    _saved_stdout = os.dup(1)
    os.dup2(2, 1)
except OSError:
    _saved_stdout = None


def restore_stdout():
    if _saved_stdout is None:
        return
    try:
        os.dup2(_saved_stdout, 1)
        os.close(_saved_stdout)
    except OSError:
        pass


# 复用一次性脚本里的音频处理函数（ffmpeg 转 wav / RMS / 幻听过滤 / stdout 抑制），
# 避免两份实现漂移。这些函数本身不会在 import 时执行转写。
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from transcribe_upload import (  # noqa: E402
    collect_valid_text,
    silence_stdout,
    restore_stdout as restore_script_stdout,
    to_pcm,
    pcm_rms_db,
)

# 模型缓存：同一 model 名称只加载一次。不同 model 按需加载并缓存。
_MODELS = {}


def get_model(name: str):
    if name not in _MODELS:
        from faster_whisper import WhisperModel
        print(f"[worker] loading model {name} ...", file=sys.stderr, flush=True)
        _MODELS[name] = WhisperModel(name, device="cpu", compute_type="int8")
        print(f"[worker] model {name} ready", file=sys.stderr, flush=True)
    return _MODELS[name]


def transcribe_file(path: str, model_name: str) -> dict:
    result = {"ok": False, "text": "", "error": "", "provider": "faster-whisper"}
    # 抑制底层 stdout warning，只保留最终 JSON
    saved = silence_stdout()
    try:
        # 直接拿 PCM 数组喂模型：绕开 faster-whisper 1.2.1 与 PyAV 15+ 的
        # `metadata_errors` 不兼容（详见 transcribe_upload.to_pcm 注释）。
        pcm = to_pcm(path)
        level = pcm_rms_db(pcm)
        if level < -55.0:
            result["error"] = "没有采集到声音，请检查麦克风是否选中、音量是否打开后重试"
        else:
            model = get_model(model_name)
            prompt = "以下是一段中文语音输入，内容可能涉及口播稿、标题、AI工具与自媒体创作。"
            segments, _ = model.transcribe(
                pcm, language="zh", beam_size=1, vad_filter=True, initial_prompt=prompt,
            )
            text = collect_valid_text(segments)
            if not text:
                # VAD 可能把轻声过滤掉：关 VAD 重试，仍做幻听过滤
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
    finally:
        restore_script_stdout(saved)
    return result


def handle(line: str):
    try:
        req = json.loads(line)
    except Exception:
        return {"id": -1, "ok": False, "text": "", "error": "invalid request json", "provider": "faster-whisper"}
    rid = req.get("id", -1)
    path = str(req.get("file") or "")
    model_name = str(req.get("model") or os.environ.get("TRANSCRIBE_MODEL", "small"))
    if not path or not os.path.exists(path):
        out = {"ok": False, "text": "", "error": "audio file missing", "provider": "faster-whisper"}
    else:
        out = transcribe_file(path, model_name)
    return {"id": rid, **out}


def main():
    # 预热默认模型：启动时加载一次，之后所有请求零加载开销
    try:
        get_model(os.environ.get("TRANSCRIBE_MODEL", "small"))
    except Exception as exc:  # noqa: BLE001
        print(f"[worker] warmup failed: {exc}", file=sys.stderr, flush=True)
    restore_stdout()  # stdout 恢复：后续每个响应都是干净的一行 JSON
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        resp = handle(line)
        sys.stdout.write(json.dumps(resp, ensure_ascii=False) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
