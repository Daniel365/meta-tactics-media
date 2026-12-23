import { Injectable, Logger } from '@nestjs/common';
import { spawnSync } from 'node:child_process';
import * as path from 'node:path';
import type { DigitalHumanDriver, DriverAvailability } from './driver.interface';
import { runtimeConfigString } from '../../config-center/runtime-config';

/**
 * 驱动注册表。
 *
 * 真正的渲染实现在 `scripts/digital_human_drivers.py`（Pillow + numpy + ffmpeg 都在那边），
 * 这里只负责两件事：**可用性探测** 和 **把驱动 key 讲清楚**。
 *
 * 为什么可用性要真去探而不是写死：
 *   「local 可用」取决于当前 PYTHON_BIN 解释器有没有 Pillow/numpy/ffmpeg；
 *   这台机器上 `python3` 是 homebrew 的、`/usr/bin/python3` 才有 Pillow——
 *   写死 true 的话用户选了 local，任务跑到一半才在 Python 里 FATAL。
 *   所以探测用和渲染完全相同的解释器跑一次 import，结果直接当依据。
 */
@Injectable()
export class DriverRegistry {
  private readonly logger = new Logger(DriverRegistry.name);

  /** 与 production.service.ts 取 PYTHON_BIN 的规则保持一致 */
  private pythonBin(): string {
    return runtimeConfigString('system.python_bin', '/usr/bin/python3');
  }

  private scriptPath(): string {
    return path.resolve(__dirname, '../../../scripts/digital_human_drivers.py');
  }

  /** local 驱动的可用性：解释器能 import Pillow/numpy，且 ffmpeg 能解析出路径 */
  private probeLocal(): DriverAvailability {
    const py = this.pythonBin();
    try {
      const r = spawnSync(
        py,
        ['-c', [
          'import sys',
          'missing=[]',
          'try:\n import PIL\nexcept Exception: missing.append("Pillow")',
          'try:\n import numpy\nexcept Exception: missing.append("numpy")',
          'try:\n import imageio_ffmpeg\n ff=imageio_ffmpeg.get_ffmpeg_exe()\nexcept Exception:\n import shutil\n ff=shutil.which("ffmpeg") or ""',
          'if missing: print("MISSING:"+",".join(missing)); sys.exit(0)',
          'if not ff: print("MISSING:ffmpeg"); sys.exit(0)',
          'print("OK")',
        ].join('\n')],
        { encoding: 'utf8', timeout: 15000 },
      );
      const out = `${r.stdout ?? ''}${r.stderr ?? ''}`.trim();
      if (out.includes('OK')) return { ok: true };
      const m = out.match(/MISSING:([^\s]+)/);
      const missing = m ? m[1] : '';
      return {
        ok: false,
        reason: missing
          ? `本机缺少 ${missing}（用 ${py} 检测）。装好后再选本地驱动。`
          : `无法用 ${py} 检测本地驱动环境：${out.slice(-200) || '无输出'}`,
      };
    } catch (e) {
      return { ok: false, reason: `检测本地驱动失败：${(e as Error).message}` };
    }
  }

  /** 三档驱动：key/label/summary 是静态的，available() 每次现算（env 可能刚改过） */
  list(): DigitalHumanDriver[] {
    return [
      {
        key: 'local',
        label: '本地形象合成驱动',
        summary: '形象图 + 呼吸缩放 + 按音量近似张嘴 + 字幕。零外部依赖，但不是真口型模型，产物会标注「形象合成 · 非真口型驱动」。',
        available: () => this.probeLocal(),
        render: async () => ({ ok: false, error: '驱动渲染在 Python 侧执行，请走成片任务' }),
      },
      {
        key: 'jimeng',
        label: '即梦 / 火山数字人（云）',
        summary: '单图 + 音频 → 口播视频，1 元/秒，480P，并发 1。需要火山账号并开通「数字人快速模式」。',
        available: () => {
          const ak = runtimeConfigString('digital_human.jimeng_access_key').trim();
          const sk = runtimeConfigString('digital_human.jimeng_secret_key').trim();
          if (!ak || !sk) {
            return {
              ok: false,
              reason: '缺少即梦密钥。在后台配置中心「数字人驱动」填入火山 OpenAPI 密钥并开通数字人能力后再选。',
            };
          }
          return { ok: false, reason: '凭据已配置，但签名与任务轮询尚未实现（当前阶段只落了接口）。' };
        },
        render: async () => ({ ok: false, error: '未实现' }),
      },
      {
        key: 'musetalk',
        label: 'MuseTalk 自托管（GPU）',
        summary: '腾讯 MIT 许可的唇形驱动，中文实测好，V100 上 30fps+。需要独立部署的 GPU 推理服务。',
        available: () => {
          const endpoint = runtimeConfigString('digital_human.musetalk_endpoint').trim();
          if (!endpoint) {
            return {
              ok: false,
              reason: '缺少 MuseTalk 服务地址（配置中心「数字人驱动」）。需要先部署带 NVIDIA GPU 的 MuseTalk 推理服务。',
            };
          }
          return { ok: false, reason: 'endpoint 已配置，但调用尚未实现（当前阶段只落了接口）。' };
        },
        render: async () => ({ ok: false, error: '未实现' }),
      },
    ];
  }

  /** 前端展示用：把 available() 的实时结果拍平 */
  describe() {
    return this.list().map((d) => {
      const a = d.available();
      return {
        key: d.key,
        label: d.label,
        summary: d.summary,
        available: a.ok,
        reason: a.reason ?? '',
      };
    });
  }

  /** 校验驱动 key 存在；不校验可用性（可用性是运行时状态，由调用方决定是否硬拦） */
  has(key: string): boolean {
    return this.list().some((d) => d.key === key);
  }

  available(key: string): DriverAvailability {
    const d = this.list().find((x) => x.key === key);
    if (!d) return { ok: false, reason: `未知驱动：${key}` };
    try {
      return d.available();
    } catch (e) {
      this.logger.warn(`驱动 ${key} 可用性探测异常: ${(e as Error).message}`);
      return { ok: false, reason: `探测异常：${(e as Error).message}` };
    }
  }
}
