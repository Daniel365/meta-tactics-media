#!/usr/bin/env python3
"""常驻流式 ASR worker（sherpa-onnx zipformer）—— 给「边说边出字」提供毫秒级增量字幕。

参考 Trae 的实现（ai-modules-chat：getUserMedia → PCM 16k mono → WebSocket → 流式 ASR 实时
返回整段 currentText，松手发末帧结束）。本项目保持本地/离线：音频不离开本机，
前端 Web Audio 抽 PCM 16k → POST /api/ai/transcribe/stream → 本 worker 做增量识别。
定稿仍走 faster-whisper（更准、带标点），见 transcribe_worker.py。

为什么从 Vosk 换成 sherpa-onnx：
  - sherpa-onnx 的 OnlineRecognizer 是**真·流式**：每个分片只解码新增音频、保留解码状态，
    单分片实测 17ms 且**不随录音变长而增长**（4.6s 音频全程 16.9x 实时）。
  - 对比之下 faster-whisper / mlx-whisper 是「把整段音频重新转一遍」，1s 片段就要 0.28-0.65s，
    越说越慢，做不到逐字上屏。
  - 跨平台：sherpa-onnx 在 PyPI 上有 win_amd64 / win_arm64 / macosx / manylinux 预编译 wheel，
    不需要编译器或 C++ 工具链，Windows 直接 pip install 即可（mlx-whisper 只能 Apple Silicon）。

协议（stdin/stdout 均为逐行 JSON）：
  请求: {"id": 1, "op": "start", "sessionId": "s1"}
        {"id": 2, "op": "chunk", "sessionId": "s1", "pcm": "<base64 int16le 16k mono>"}
        {"id": 3, "op": "end",   "sessionId": "s1"}
        {"id": 4, "op": "cancel","sessionId": "s1"}
  响应: {"id": 1, "op": "start", "ok": true, "partial": ""}
        {"id": 2, "op": "chunk", "ok": true, "partial": "今天我们来"}
        {"id": 3, "op": "end",   "ok": true, "text": "今天我们来聊一下内容创作的工作流"}
        {"id": 4, "op": "cancel","ok": true}

模型：环境变量 STREAM_SHERPA_MODEL 指向模型目录（含 encoder/decoder/joiner .onnx 与 tokens.txt）；
否则依次尝试 apps/api/data/sherpa-streaming-zh-en 与本机 HF 缓存。
模型缺失时所有请求返回 ok=false + error，前端自动回退到累积式重转（见 useVoiceRecorder）。
下载见 apps/api/scripts/setup-sherpa.sh。
"""
import base64
import json
import os
import sys
import time

# ONNX Runtime / C++ 底层可能往 fd1 打日志：先把 fd1 重定向到 stderr，响应时再临时恢复。
_saved_stdout = None
try:
    _saved_stdout = os.dup(1)
    os.dup2(2, 1)
except OSError:
    _saved_stdout = None


def write_json(obj):
    global _saved_stdout
    line = json.dumps(obj, ensure_ascii=False) + "\n"
    if _saved_stdout is not None:
        try:
            os.write(_saved_stdout, line.encode("utf-8"))
            return
        except OSError:
            pass
    sys.stdout.write(line)
    sys.stdout.flush()


SAMPLE_RATE = 16000
# 模型文件名固定（sherpa-onnx 官方 zipformer bilingual zh-en 2023-02-20）。
ENC = "encoder-epoch-99-avg-1.onnx"
DEC = "decoder-epoch-99-avg-1.onnx"
JOI = "joiner-epoch-99-avg-1.onnx"
TOK = "tokens.txt"
MODEL_ID = "sherpa-onnx-streaming-zipformer-bilingual-zh-en-2023-02-20"


def find_model_dir():
    """返回含完整模型文件的目录；找不到返回空串。"""
    env = os.environ.get("STREAM_SHERPA_MODEL") or os.environ.get("SHERPA_MODEL") or ""
    here = os.path.dirname(os.path.abspath(__file__))
    candidates = [
        env,
        os.path.join(here, "..", "data", "sherpa-streaming-zh-en"),
        os.path.join(here, "..", "data", MODEL_ID),
        os.path.expanduser(f"~/.cache/sherpa-onnx/{MODEL_ID}"),
        os.path.expanduser(f"~/Library/Caches/sherpa-onnx/{MODEL_ID}"),
    ]
    for c in candidates:
        if not c or not os.path.isdir(c):
            continue
        if all(os.path.isfile(os.path.join(c, f)) for f in (ENC, DEC, JOI, TOK)):
            return os.path.abspath(c)
    return ""


RECOGNIZER = None
MODEL_ERROR = ""
try:
    _model_dir = find_model_dir()
    if _model_dir:
        import sherpa_onnx  # noqa: E402

        _t0 = time.time()
        RECOGNIZER = sherpa_onnx.OnlineRecognizer.from_transducer(
            tokens=os.path.join(_model_dir, TOK),
            encoder=os.path.join(_model_dir, ENC),
            decoder=os.path.join(_model_dir, DEC),
            joiner=os.path.join(_model_dir, JOI),
            num_threads=2,
            sample_rate=SAMPLE_RATE,
            feature_dim=80,
            decoding_method="greedy_search",
            # 端点检测：说话停顿 >1.2s 自动切句，避免整段越说越长拖慢感知。
            enable_endpoint_detection=True,
            rule1_min_trailing_silence=2.4,
            rule2_min_trailing_silence=1.2,
            rule3_min_utterance_length=20.0,
        )
        print(
            f"[stream-worker] sherpa-onnx ready in {time.time() - _t0:.2f}s: {_model_dir}",
            file=sys.stderr,
            flush=True,
        )
    else:
        MODEL_ERROR = (
            "未找到 sherpa-onnx 流式模型。运行 bash apps/api/scripts/setup-sherpa.sh 下载，"
            "或设 STREAM_SHERPA_MODEL 指向模型目录"
        )
except Exception as exc:  # noqa: BLE001
    RECOGNIZER = None
    MODEL_ERROR = f"sherpa-onnx 初始化失败: {type(exc).__name__}: {exc}"

# sessionId -> {"stream": OnlineStream, "committed": str, "bytes": int, "touched": float}
SESSIONS = {}

MAX_SESSION_BYTES = 16 * 1024 * 1024  # 16k mono s16le ≈ 8 分钟
SESSION_TTL_SEC = 300


def clean_text(s):
    return str(s or "").strip()


def gc_sessions(now):
    stale = [k for k, v in SESSIONS.items() if now - v["touched"] > SESSION_TTL_SEC]
    for k in stale:
        SESSIONS.pop(k, None)


def decode_all(rec, stream):
    """把当前已就绪的帧全部解掉，返回是否解过。"""
    did = False
    while rec.is_ready(stream):
        rec.decode_stream(stream)
        did = True
    return did


def drain_result(rec, sess):
    """解完当前帧后取文本；遇到端点把该句并入 committed 并 reset。

    reset 语义已实测：reset 后 get_result 返回空串，流内状态干净。所以 committed 只做
    「一句一拼」，不会重复。不要在这里额外去重——否则真实重复说话时反而吞字。
    """
    text = clean_text(rec.get_result(sess["stream"]))
    if rec.is_endpoint(sess["stream"]):
        if text:
            sess["committed"] = (sess["committed"] + text).strip()
        rec.reset(sess["stream"])
        return sess["committed"]
    return (sess["committed"] + text).strip()


def handle(req):
    rid = req.get("id", -1)
    op = str(req.get("op") or "")
    sid = str(req.get("sessionId") or "")
    if op not in ("start", "chunk", "end", "cancel"):
        return {"id": rid, "op": op, "ok": False, "error": "unknown op"}
    if not sid:
        return {"id": rid, "op": op, "ok": False, "error": "sessionId missing"}

    now = time.time()
    gc_sessions(now)

    if op == "start":
        if RECOGNIZER is None:
            return {"id": rid, "op": op, "ok": False, "error": MODEL_ERROR or "sherpa-onnx 不可用"}
        try:
            stream = RECOGNIZER.create_stream()
        except Exception as exc:  # noqa: BLE001
            return {"id": rid, "op": op, "ok": False, "error": f"{type(exc).__name__}: {exc}"}
        SESSIONS[sid] = {"stream": stream, "committed": "", "bytes": 0, "touched": now}
        return {"id": rid, "op": op, "ok": True, "partial": ""}

    sess = SESSIONS.get(sid)
    if sess is None:
        return {"id": rid, "op": op, "ok": False, "error": "session not found"}

    if op == "cancel":
        SESSIONS.pop(sid, None)
        return {"id": rid, "op": op, "ok": True, "partial": ""}

    if op == "chunk":
        try:
            raw = base64.b64decode(str(req.get("pcm") or ""))
        except Exception:  # noqa: BLE001
            return {"id": rid, "op": op, "ok": False, "error": "bad pcm base64"}
        sess["touched"] = now
        if not raw:
            return {"id": rid, "op": op, "ok": True, "partial": sess["committed"]}
        if sess["bytes"] + len(raw) > MAX_SESSION_BYTES:
            return {"id": rid, "op": op, "ok": False, "error": "录音过长，请分段说"}
        sess["bytes"] += len(raw)
        # 16k s16le 单声道：2 字节 = 1 帧。奇数长度补零，避免底层断言。
        if len(raw) % 2:
            raw = raw + b"\x00"
        try:
            # 关键：sherpa-onnx 2.x 的 accept_waveform 要 **float32 且归一化到 [-1,1]**。
            # 直接传 int16 不会报错，但会静默返回空串——这是最容易踩的坑。
            import array  # noqa: E402

            samples = array.array("h")
            samples.frombytes(raw)
            if sys.byteorder == "big":
                samples.byteswap()
            pcm = [s / 32768.0 for s in samples]
            rec = RECOGNIZER
            # accept_waveform 属于 stream，不属于 recognizer（放错位置会 AttributeError）。
            sess["stream"].accept_waveform(SAMPLE_RATE, pcm)
            decode_all(rec, sess["stream"])
            partial = drain_result(rec, sess)
        except Exception as exc:  # noqa: BLE001
            return {"id": rid, "op": op, "ok": False, "error": f"{type(exc).__name__}: {exc}"}
        return {"id": rid, "op": op, "ok": True, "partial": partial}

    if op == "end":
        sess = SESSIONS.pop(sid, None)
        if sess is None:
            return {"id": rid, "op": op, "ok": False, "error": "session not found"}
        try:
            rec = RECOGNIZER
            # 补一小段静音把尾音推出来，否则最后一个字常被截掉。
            sess["stream"].accept_waveform(SAMPLE_RATE, [0.0] * int(SAMPLE_RATE * 0.3))
            decode_all(rec, sess["stream"])
            tail = clean_text(rec.get_result(sess["stream"]))
        except Exception:  # noqa: BLE001
            tail = ""
        text = (sess["committed"] + tail).strip()
        return {"id": rid, "op": op, "ok": True, "text": text, "partial": text}

    return {"id": rid, "op": op, "ok": False, "error": "unknown op"}


def main():
    if RECOGNIZER is None:
        print(f"[stream-worker] sherpa unavailable: {MODEL_ERROR}", file=sys.stderr, flush=True)
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except Exception:  # noqa: BLE001
            write_json({"id": -1, "op": "", "ok": False, "error": "invalid json"})
            continue
        try:
            resp = handle(req)
        except Exception as exc:  # noqa: BLE001
            resp = {
                "id": req.get("id", -1),
                "op": req.get("op", ""),
                "ok": False,
                "error": f"{type(exc).__name__}: {exc}",
            }
        write_json(resp)


if __name__ == "__main__":
    main()
