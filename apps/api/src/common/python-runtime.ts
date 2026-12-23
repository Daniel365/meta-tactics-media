import { existsSync } from 'node:fs';
import { runtimeConfigString } from '../config-center/runtime-config';
import { resolve } from 'node:path';

/**
 * 跑 faster-whisper 的 Python 解释器。
 *
 * 为什么需要这一层：系统自带的 `python3` 往往没装 faster-whisper
 * （本机是 Python 3.15，一个依赖都没有），而模型脚本又必须用它。
 * 之前四份调用点各写一遍 env 直读，
 * 结果默认值永远指向那个空环境，转写 100% 落到「文案兜底」分支——
 * 表现是「提取全文永远只拿到简介」，很难从错误信息看出是解释器选错了。
 *
 * 优先级：
 *   1. 配置中心 transcribe.python（env TRANSCRIBE_PYTHON 回落）—— 显式配置优先
 *   2. 项目内的 .venv-asr —— 开发机的隔离环境（见 scripts/setup-asr.sh）
 *   3. python3 —— 系统解释器，依赖齐全时也能用
 */
let cached: string | null = null;

export function transcribePython(): string {
  if (cached) return cached;
  const explicit = runtimeConfigString('transcribe.python').trim();
  if (explicit) {
    cached = explicit;
    return cached;
  }
  // __dirname 编译后是 dist/common，项目根（含 scripts/）在上一级
  const venv = resolve(__dirname, '../../.venv-asr/bin/python');
  if (existsSync(venv)) {
    cached = venv;
    return cached;
  }
  cached = 'python3';
  return cached;
}
