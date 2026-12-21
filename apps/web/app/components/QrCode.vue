<template>
  <figure class="grid place-items-center gap-1.5">
    <canvas
      v-if="!error"
      ref="canvasRef"
      role="img"
      :aria-label="label || '付款二维码'"
      :style="{ width: `${size}px`, height: `${size}px` }"
      class="rounded-[8px] bg-white"
    />
    <p v-else class="rounded-[8px] bg-selected/60 px-3 py-2 text-center text-[12px] leading-relaxed text-muted">
      二维码生成失败，请使用下方付款链接。
    </p>
    <figcaption v-if="label && !error" class="text-[12px] font-semibold">{{ label }}</figcaption>
  </figure>
</template>

<script setup lang="ts">
// === QR encoder (pure TS, no deps) ===
// 自研 QR Code 编码器：字节模式（UTF-8）、纠错等级 M、版本 1~10 自动选择
// （V10-M 字节容量 213 字节，足够容纳微信 code_url / 支付宝二维码链接）。
// 实现要点：GF(256)（本原多项式 0x11D）Reed-Solomon 纠错、分块交织、
// 8 种掩码按惩罚分选优、格式信息 BCH(15,5) + 掩码 0x5412、V>=7 版本信息 BCH(18,6)。
// 本段为纯函数、无 Vue 依赖，可整段抽出做单元自检（见交付报告）。

interface QrEncoded {
  version: number;
  size: number;
  mask: number;
  modules: boolean[][]; // modules[y][x]，true = 深色模块（不含静区）
  dataCodewords: number[];
  finalCodewords: number[]; // 数据+纠错交织后的全部码字
}

// 纠错等级 M 各版本参数（下标 = 版本，0 占位）：每块纠错码字数、纠错块数
const QR_EC_PER_BLOCK_M = [-1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26];
const QR_NUM_BLOCKS_M = [-1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5];
const QR_MAX_VERSION = 10;

function qrTotalCodewords(version: number): number {
  // 总模块数扣除功能图形与格式/版本信息后的数据模块数 / 8
  let result = (16 * version + 128) * version + 64;
  if (version >= 2) {
    const numAlign = Math.floor(version / 7) + 2;
    result -= (25 * numAlign - 10) * numAlign - 55;
    if (version >= 7) result -= 36;
  }
  return Math.floor(result / 8);
}

function qrDataCapacityCodewords(version: number): number {
  return qrTotalCodewords(version) - QR_EC_PER_BLOCK_M[version] * QR_NUM_BLOCKS_M[version];
}

function qrGfMultiply(x: number, y: number): number {
  // GF(256)，本原多项式 x^8+x^4+x^3+x^2+1 (0x11D)
  let z = 0;
  for (let i = 7; i >= 0; i--) {
    z = (z << 1) ^ ((z >>> 7) * 0x11d);
    if (((y >>> i) & 1) !== 0) z ^= x;
  }
  return z & 0xff;
}

function qrRsDivisor(degree: number): number[] {
  // 生成多项式 ∏(x - α^i), i=0..degree-1，系数降幂排列（不含首项 1）
  const result = new Array<number>(degree).fill(0);
  result[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < result.length; j++) {
      result[j] = qrGfMultiply(result[j], root);
      if (j + 1 < result.length) result[j] ^= result[j + 1];
    }
    root = qrGfMultiply(root, 0x02);
  }
  return result;
}

function qrRsRemainder(data: number[], divisor: number[]): number[] {
  const result = new Array<number>(divisor.length).fill(0);
  for (const b of data) {
    const factor = b ^ (result.shift() as number);
    result.push(0);
    divisor.forEach((coef, i) => {
      result[i] ^= qrGfMultiply(coef, factor);
    });
  }
  return result;
}

function qrDataCodewords(bytes: number[], version: number): number[] {
  const capacityBits = qrDataCapacityCodewords(version) * 8;
  const bits: number[] = [];
  const append = (value: number, length: number) => {
    for (let i = length - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };
  append(0b0100, 4); // 字节模式
  append(bytes.length, version <= 9 ? 8 : 16); // 字符计数位数随版本组变化
  for (const b of bytes) append(b, 8);
  // 终止符 + 字节对齐 + 交替填充 0xEC / 0x11
  append(0, Math.min(4, capacityBits - bits.length));
  append(0, (8 - (bits.length % 8)) % 8);
  for (let pad = 0xec; bits.length < capacityBits; pad ^= 0xec ^ 0x11) append(pad, 8);
  const codewords: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j++) byte = (byte << 1) | bits[i + j];
    codewords.push(byte);
  }
  return codewords;
}

function qrFinalCodewords(dataCodewords: number[], version: number): number[] {
  const numBlocks = QR_NUM_BLOCKS_M[version];
  const ecPerBlock = QR_EC_PER_BLOCK_M[version];
  const total = qrTotalCodewords(version);
  const numShortBlocks = numBlocks - (total % numBlocks);
  const shortBlockTotalLen = Math.floor(total / numBlocks);
  const divisor = qrRsDivisor(ecPerBlock);
  const dataBlocks: number[][] = [];
  const ecBlocks: number[][] = [];
  let k = 0;
  for (let i = 0; i < numBlocks; i++) {
    const dataLen = shortBlockTotalLen - ecPerBlock + (i >= numShortBlocks ? 1 : 0);
    const blockData = dataCodewords.slice(k, k + dataLen);
    k += dataLen;
    dataBlocks.push(blockData);
    ecBlocks.push(qrRsRemainder(blockData, divisor));
  }
  // 交织：先逐列取各块数据码字（短块少一位，跳过），再逐列取纠错码字
  const result: number[] = [];
  const maxDataLen = Math.max(...dataBlocks.map((b) => b.length));
  for (let i = 0; i < maxDataLen; i++) {
    for (const block of dataBlocks) if (i < block.length) result.push(block[i]);
  }
  for (let i = 0; i < ecPerBlock; i++) {
    for (const block of ecBlocks) result.push(block[i]);
  }
  return result;
}

function qrFormatBits(mask: number): number {
  // 纠错等级 M 的指示位为 00；5 位数据 + 10 位 BCH 纠错，再异或掩码 0x5412
  const data = (0b00 << 3) | mask;
  let rem = data;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  return ((data << 10) | (rem & 0x3ff)) ^ 0x5412;
}

function qrVersionBits(version: number): number {
  // V>=7：6 位版本 + 12 位 BCH 纠错，生成多项式 0x1F25
  let rem = version;
  for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
  return (version << 12) | (rem & 0xfff);
}

function qrAlignmentPositions(version: number): number[] {
  if (version === 1) return [];
  const num = Math.floor(version / 7) + 2;
  const size = version * 4 + 17;
  // 步长按规范取偶数（V32 例外，本实现最高 V10 不涉及）
  const step = version === 32 ? 26 : Math.ceil((version * 4 + 4) / (num * 2 - 2)) * 2;
  const result = [6];
  for (let pos = size - 7; result.length < num; pos -= step) result.splice(1, 0, pos);
  return result;
}

function qrMaskApplies(mask: number, x: number, y: number): boolean {
  const r = y;
  const c = x;
  switch (mask) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: throw new Error(`invalid mask ${mask}`);
  }
}

function qrPenaltyScore(modules: boolean[][]): number {
  const size = modules.length;
  let score = 0;
  const lines: boolean[][] = [];
  for (let y = 0; y < size; y++) lines.push(modules[y]);
  for (let x = 0; x < size; x++) lines.push(modules.map((row) => row[x]));
  // 规则 1：同色连续 >=5；规则 3：类定位图案 1011101 且一侧 4 模块浅色
  for (const line of lines) {
    let runColor = line[0];
    let runLen = 1;
    for (let i = 1; i <= size; i++) {
      if (i < size && line[i] === runColor) {
        runLen++;
      } else {
        if (runLen >= 5) score += runLen - 2; // 3 + (len - 5)
        if (i < size) { runColor = line[i]; runLen = 1; }
      }
    }
    for (let i = 0; i + 11 <= size; i++) {
      let bits = 0;
      for (let j = 0; j < 11; j++) bits = (bits << 1) | (line[i + j] ? 1 : 0);
      if (bits === 0b10111010000 || bits === 0b00001011101) score += 40;
    }
  }
  // 规则 2：2x2 同色块
  for (let y = 0; y < size - 1; y++) {
    for (let x = 0; x < size - 1; x++) {
      const c = modules[y][x];
      if (c === modules[y][x + 1] && c === modules[y + 1][x] && c === modules[y + 1][x + 1]) score += 3;
    }
  }
  // 规则 4：深色模块占比偏离 50%
  let dark = 0;
  for (const row of modules) for (const m of row) if (m) dark++;
  const total = size * size;
  const k = Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1;
  if (k > 0) score += k * 10;
  return score;
}

function qrEncode(text: string): QrEncoded {
  const bytes = Array.from(new TextEncoder().encode(text));
  let version = 0;
  for (let v = 1; v <= QR_MAX_VERSION; v++) {
    const headerBits = 4 + (v <= 9 ? 8 : 16);
    if (headerBits + bytes.length * 8 <= qrDataCapacityCodewords(v) * 8) { version = v; break; }
  }
  if (!version) throw new Error(`文本过长：${bytes.length} 字节，超过 V${QR_MAX_VERSION}-M 容量`);

  const dataCodewords = qrDataCodewords(bytes, version);
  const finalCodewords = qrFinalCodewords(dataCodewords, version);
  const size = version * 4 + 17;
  const modules: boolean[][] = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const isFunction: boolean[][] = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const setFunction = (x: number, y: number, dark: boolean) => {
    if (x >= 0 && x < size && y >= 0 && y < size) {
      modules[y][x] = dark;
      isFunction[y][x] = true;
    }
  };

  // 时序图案
  for (let i = 0; i < size; i++) {
    setFunction(6, i, i % 2 === 0);
    setFunction(i, 6, i % 2 === 0);
  }
  // 定位图案（含分隔带）
  const drawFinder = (cx: number, cy: number) => {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const dist = Math.max(Math.abs(dx), Math.abs(dy));
        setFunction(cx + dx, cy + dy, dist !== 2 && dist !== 4);
      }
    }
  };
  drawFinder(3, 3);
  drawFinder(size - 4, 3);
  drawFinder(3, size - 4);
  // 校正图案（跳过与定位图案重叠的三个角）
  const align = qrAlignmentPositions(version);
  align.forEach((ay, i) => {
    align.forEach((ax, j) => {
      if ((i === 0 && j === 0) || (i === 0 && j === align.length - 1) || (i === align.length - 1 && j === 0)) return;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          setFunction(ax + dx, ay + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
        }
      }
    });
  });
  // 版本信息（V>=7，两处）
  if (version >= 7) {
    const bits = qrVersionBits(version);
    for (let i = 0; i < 18; i++) {
      const dark = ((bits >>> i) & 1) !== 0;
      setFunction(size - 11 + (i % 3), Math.floor(i / 3), dark);
      setFunction(Math.floor(i / 3), size - 11 + (i % 3), dark);
    }
  }
  const drawFormat = (target: boolean[][], mask: number, markFunction = false) => {
    const bits = qrFormatBits(mask);
    const bit = (i: number) => ((bits >>> i) & 1) !== 0;
    const set = (x: number, y: number, dark: boolean) => {
      target[y][x] = dark;
      if (markFunction) isFunction[y][x] = true;
    };
    for (let i = 0; i <= 5; i++) set(8, i, bit(i));
    set(8, 7, bit(6));
    set(8, 8, bit(7));
    set(7, 8, bit(8));
    for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i++) set(size - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i++) set(8, size - 15 + i, bit(i));
    set(8, size - 8, true); // 深色模块（dark module）
  };
  drawFormat(modules, 0, true); // 先占位标记功能模块，选定掩码后重绘

  // 数据位放置：右下角起双列之字形向上，跳过时序列 x=6，余位补 0
  let bitIndex = 0;
  const totalBits = finalCodewords.length * 8;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        const upward = ((right + 1) & 2) === 0;
        const y = upward ? size - 1 - vert : vert;
        if (!isFunction[y][x]) {
          modules[y][x] = bitIndex < totalBits
            ? ((finalCodewords[bitIndex >>> 3] >>> (7 - (bitIndex & 7))) & 1) !== 0
            : false;
          bitIndex++;
        }
      }
    }
  }

  // 掩码选择：逐一试 8 种掩码（含对应格式信息）取惩罚分最低
  let bestMask = 0;
  let bestScore = Infinity;
  let bestModules: boolean[][] | null = null;
  for (let mask = 0; mask < 8; mask++) {
    const candidate = modules.map((row) => [...row]);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        if (!isFunction[y][x] && qrMaskApplies(mask, x, y)) candidate[y][x] = !candidate[y][x];
      }
    }
    drawFormat(candidate, mask); // 格式信息随掩码变化，评分须包含它
    const score = qrPenaltyScore(candidate);
    if (score < bestScore) {
      bestScore = score;
      bestMask = mask;
      bestModules = candidate;
    }
  }
  return { version, size, mask: bestMask, modules: bestModules as boolean[][], dataCodewords, finalCodewords };
}
// === end QR encoder ===

const props = withDefaults(defineProps<{ text: string; size?: number; label?: string }>(), {
  size: 200,
  label: '',
});

const canvasRef = ref<HTMLCanvasElement | null>(null);
const error = ref(false);

const draw = () => {
  error.value = false;
  if (!props.text) { error.value = true; return; }
  let encoded: QrEncoded;
  try {
    encoded = qrEncode(props.text);
  } catch {
    error.value = true;
    return;
  }
  const canvas = canvasRef.value;
  if (!canvas) return;
  const quietZone = 4; // 规范要求四周 4 模块静区，保证扫码识别
  const moduleCount = encoded.size + quietZone * 2;
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  const pixelSize = Math.round(props.size * dpr);
  canvas.width = pixelSize;
  canvas.height = pixelSize;
  const ctx = canvas.getContext('2d');
  if (!ctx) { error.value = true; return; }
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, pixelSize, pixelSize);
  ctx.fillStyle = '#000000';
  const cell = pixelSize / moduleCount;
  for (let y = 0; y < encoded.size; y++) {
    for (let x = 0; x < encoded.size; x++) {
      if (!encoded.modules[y][x]) continue;
      // 相邻模块取整对齐，避免缩放时出现发丝白缝
      const x0 = Math.round((x + quietZone) * cell);
      const x1 = Math.round((x + quietZone + 1) * cell);
      const y0 = Math.round((y + quietZone) * cell);
      const y1 = Math.round((y + quietZone + 1) * cell);
      ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
    }
  }
};

onMounted(draw);
watch(() => [props.text, props.size], () => nextTick(draw));
</script>
