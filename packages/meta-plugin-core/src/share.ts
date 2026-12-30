/**
* 分享包与作者身份规范（§6.3/§12.2/§12.3，P1 基础）。
*
* 包内只做纯规范：manifest 规范化序列化（宿主据此算 sha256 来源哈希）、
* 作者名/插件名归一化查重、内置名保留判定。哈希与签名本身由宿主用
* 平台 crypto 完成（包保持零依赖、浏览器可 import）。
*/

/** 稳定序列化：对象键排序、数组保序，同一 manifest 任何键序算出同一哈希。 */
export function canonicalizeManifest(value: unknown): string {
if (value === null || typeof value!== 'object') return JSON.stringify(value)?? 'null';
if (Array.isArray(value)) return `[${value.map(canonicalizeManifest).join(',')}]`;
const obj = value as Record<string, unknown>;
const keys = Object.keys(obj).filter((k) => obj[k]!== undefined).sort();
return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalizeManifest(obj[k])}`).join(',')}}`;
}

/** 名称归一化查重：去空格/标点/大小写，防「Obsidian 」「obsidian!」式冒名。 */
export function normalizePluginName(name: string): string {
return String(name?? '')
.toLowerCase()
.replace(/[\s\-_·・.。!！?？:：;；,，'"“”‘’()（）[\]]/g, '');
}

/** 内置插件显示名保留表：自制/分享插件不得同名或高度近似冒充官方。 */
export const BUILTIN_PLUGIN_NAMES: string[] = [
'ima 知识库',
'Obsidian',
'飞书资料',
'本地 Agent 桥',
'浏览器一键发布',
'MultiPost 一键发布',
'元弈梦媒内置',
'元弈官方',
];

/** 冒名判定：归一化后与内置名相等，或包含内置核心名且带官方字样。 */
export function isReservedPluginName(name: string, builtinNames: string[] = BUILTIN_PLUGIN_NAMES): boolean {
const n = normalizePluginName(name);
if (!n) return false;
for (const b of builtinNames) {
const bn = normalizePluginName(b);
if (n === bn) return true;
}
if (/(元弈|官方|official)/.test(String(name?? '')) && /(插件|连接器|知识库|发布|桥)/.test(String(name?? ''))) {
return true;
}
return false;
}

/** 作者身份标识形态（宿主生成 author_id，manifest 自报作者名只作展示）。 */
export interface PluginAuthorIdentity {
/** 宿主按账号派生的稳定标识（不含账号原文），查重与溯源用 */
author_id: string;
display_name: string;
/** 自制/分享恒为 false；市场审核通过后才 true（P2） */
verified: boolean;
source: 'builtin' | 'self' | 'share' | 'market';
}

/** 分享包形态：生成与导入共用，review_status 恒 unreviewed（§6.3）。 */
export interface PluginSharePackage {
share_code: string;
manifest: Record<string, any>;
/** manifest 规范化序列化 sha256（宿主计算，导入时复算比对，篡改拒绝） */
manifest_hash: string;
author: PluginAuthorIdentity;
review_status: 'unreviewed';
/** 水印溯源分发标记（§12.3）：每份分发唯一，泄露可溯源到分发对象 */
distribution_mark: string;
created_at: string;
}
