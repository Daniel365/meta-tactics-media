/**
 * 顺序跑全部 e2e suite，汇总结果。新增 suite 放进 SUITES 即可。
 *
 * 两类 runner：
 *   ego  —— 必须经过真实浏览器（DOM / 剪贴板 / 点击确认 / 产物验证），用 `ego-browser nodejs` 跑
 *   node —— 纯 API 契约断言，用宿主机 node 跑
 *
 * 为什么必须分开：ego 的 nodejs 运行时对 127.0.0.1 的 fetch / http 请求会被挂住
 * （无响应、不报错、也没有超时），所以任何直连 API 的断言放进 ego 都会整片红。
 */
import { spawnSync } from 'node:child_process';
const SUITES = [
  ['api-contract.mjs', 'node'],
  ['pipeline-contract.mjs', 'node'],
  ['model-hub-spec.mjs', 'node'],
  ['local-engine-group-spec.mjs', 'node'],
  ['skill-import-spec.mjs', 'node'],
  ['resources-shared-item-spec.mjs', 'ego'],
  ['resolve-mgmt-spec.mjs', 'ego'],
  ['bugfix-three-spec.mjs', 'ego'],
  ['smoke.mjs', 'ego'],
  ['pipeline-context-responsive.mjs', 'ego'],
  ['skill-ui-spec.mjs', 'ego'],
  ['hmr-spec.mjs', 'ego'],
  ['dock-interaction.mjs', 'ego'],
  ['filter-sidebar.mjs', 'ego'],
  ['one-shot-pipeline.mjs', 'ego'],
  ['voice-siri.mjs', 'ego'],
  ['voice-ptt-spec.mjs', 'ego'],
  ['voice-live-transcript-spec.mjs', 'ego'],
  ['voice-input-component-spec.mjs', 'ego'],
  ['offline-asr-spec.mjs', 'ego'],
  ['writing-three-fixes-spec.mjs', 'ego'],
];
let fail = 0;
for (const [s, runner] of SUITES) {
  console.log(`\n===== ${s} (${runner}) =====`);
  const cwd = new URL('..', import.meta.url).pathname;
  // 全部走 ego lite，不起 Chrome（用户硬要求）
  const fs = await import('node:fs');
  // ego-browser nodejs 不在 shell cwd 里跑，脚本内的相对路径会失效 → 这里按 cwd 拼绝对路径
  const r = runner === 'node'
    ? spawnSync('node', [`${cwd}e2e/${s}`], { stdio: 'inherit', cwd })
    : spawnSync('ego-browser', ['nodejs'], { input: fs.readFileSync(`${cwd}e2e/${s}`), stdio: ['pipe', 'inherit', 'inherit'], cwd });
  if (r.status !== 0) fail++;
}
console.log(`\n===== e2e suites failed: ${fail}/${SUITES.length} =====`);
process.exit(fail ? 1 : 0);
