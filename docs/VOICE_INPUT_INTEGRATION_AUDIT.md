# 全站输入框「语音输入 + AI 文案优化」接入审计

> 调研日期：2026-12-14　范围：`apps/web/app/**/*.vue`、`apps/web/app/composables/*.ts`、`apps/api/src/**`、`apps/agent/app/**`
> 本文只做审计与方案设计，不含产品代码改动。行号基于当前工作树；`AppTopbar.vue` 等文件正在被并行修改，定位时以用途/`data-testid` 为准。

---

## 1. 需求与边界

| 能力 | 覆盖范围 | 说明 |
|---|---|---|
| 语音识别转文字 | **全站所有文本输入框**（搜索、配置、备注、长文、命令框） | 用户明确「全站输入框都要」；checkbox/radio/file/readonly/password 等无文本语义的控件不属于输入框 |
| AI 文案优化 / 语料增强 | **仅限文本输入框** | 用户明确「这个功能仅限输入框有」，不带到聊天消息、通知、只读展示、命令 ID 字段 |

免费语音识别选型结论：复用现有 `useVoiceAssistant.ts` 的 **Web Speech API（`SpeechRecognition` / `webkitSpeechRecognition`）**。浏览器内置、零调用费、中文识别可用；这是当前仓库唯一已落地、且已通过 `e2e/voice-ptt-spec.mjs` 验证的语音链路。不要另接收费 ASR。若要提升准确率，走「AI 后处理」而非换 ASR：转写文本再过 `POST /api/copilot/polish`（mode=`fix`），用语料/风格技能纠正同音字与口语断句，成本仍在既有模型额度内。

---

## 2. 已有基础设施（必须复用，不要重造）

| 文件 | 关键事实 |
|---|---|
| `apps/web/app/composables/useVoiceAssistant.ts` | 单例状态机 `idle→waking→listening→transcribing→submitted→speaking→idle`；暴露 `wake/stop/abort/confirm/retry/toggle/pressToTalk/releaseToTalk/setTapMode/finishTap`；`window.__mdVoiceEngineFactory` 测试钩子；`bridge.start(opts)/stop()/abort()` 是最干净的通用取文本入口（第 459-462 行 `await wake('bridge', opts); return stop();`）。**坑**：`confirm()` 第 372-375 行、`toggle()` 第 397-403 行、`finishTap()` 第 425-426 行、`onend` 第 237-238 行均硬编码 `setAgenticCopilotInput(text)` + `sendAgenticCopilot(text)`；要做通用回填必须增加目标注册表 |
| `apps/web/app/components/AppTopbar.vue` | 全局语音按钮（`data-testid=voice-toggle`）+ ⌘/Ctrl+Shift+K 按住说话；`isEditableTarget` 已在输入框内放行热键；搜索 Dialog 第 116 行 `<input v-model="keyword">`；`VoiceOverlay` 实际路径是 `~/components/voice/VoiceOverlay.vue` |
| `apps/web/app/components/voice/VoiceOverlay.vue` | `role=status` + `aria-live=polite`，指针 pressed 处理 PTT |
| `apps/web/app/components/copilot/CopilotComposer.vue` | 副驾 textarea，第 9 行 `id=copilot-composer-input`，是**唯一已有语音回填的输入框**（走全局 store 硬编码路径），无本地语音按钮 |
| `apps/web/app/composables/useAgenticCopilot.ts` | `setAgenticCopilotInput()` 第 1355-1360 行、`registerAgenticVoiceBridge()` 第 1372-1375 行、`startCopilotVoice/stopCopilotVoice()` 第 1376-1383 行 |
| `apps/web/app/components/ui/Input.vue` | 24 行基础封装：`modelValue?: string|number`、`size: sm|md|lg`、`v-bind=$attrs`、`emit('update:modelValue')` |
| `apps/web/app/components/ui/Textarea.vue` | 20 行基础封装：`modelValue?: string`、`v-bind=$attrs`、`emit('update:modelValue')` |
| 组件目录 | **无 Tooltip / Popover 封装**（glob 无匹配）；按钮提示用原生 `title` + `aria-label` 即可，不要为本项目新引 shadcn Tooltip |

结论：**共性封装条件已经具备**——`ui/Input.vue` / `ui/Textarea.vue` 是所有 `<Input>`/`<Textarea>` 使用点的单一入口，在这两个文件加开关即可覆盖 63 处使用点；剩余原生 `<input>` 只有 7 处文本类，用指令补齐。

---

## 3. 输入框全量清单

统计口径：`grep -E '<(input|textarea)\b'` → 原生 `<input>` 26 处、原生 `<textarea>` 4 处；`grep -E '<(Input|Textarea)\b'` → 封装使用点 63 处；`contenteditable` → **0 处**。合计约 93 处 DOM 输入框声明（含 2 个 `ui/` 基础组件自身），业务输入框约 91 处。

分级口径：
- **核心**：长文本创作 / 高频全局输入 / 副驾输入——语音与 AI 优化（长文本）都有明确收益，P0 接入。
- **次要**：搜索、过滤、配置词、短备注、行内编辑——语音可接，AI 优化多数场景收益低或不适用，P1/P2 批量覆盖。
- **不适用**：checkbox / radio / file / readonly / password / email / 纯 number / 代码格式字段（owner/repo、分支）——语音转写会破坏值语义，AI 优化无意义；用户所说「全站输入框」按文本输入框理解。

### 3.1 核心（30 处）

| 文件:行号 | 用途 | 已有语音 | 接入建议 |
|---|---|---|---|
| `apps/web/app/components/copilot/CopilotComposer.vue:9` | 副驾消息 textarea | ✅ 全局回填 | 保留；改为目标注册表路径，去掉硬编码 |
| `apps/web/app/components/AppTopbar.vue:116` | 全站搜索 Dialog 输入 | 间接（全局按钮走副驾） | 语音=插入；AI 优化不适用（搜索词） |
| `apps/web/app/components/CommandPalette.vue:28` | ⌘K 命令搜索 | 无 | 语音=插入；AI 优化不适用 |
| `apps/web/app/pages/writing.vue:39` | 改写模式·原稿全文（max 8000） | 无 | 语音+AI（mode=`rewrite`） |
| `apps/web/app/pages/writing.vue:43` | 原创模式·选题/主题 | 无 | 语音+AI（mode=`expand`） |
| `apps/web/app/pages/writing.vue:44` | 原创模式·补充要求 | 无 | 语音+AI（mode=`polish`） |
| `apps/web/app/pages/writing.vue:47` | 续写模式·开头 | 无 | 语音+AI（mode=`fix`） |
| `apps/web/app/pages/writing.vue:78` | 换案例要求 | 无 | 语音+AI（mode=`polish`） |
| `apps/web/app/pages/writing.vue:79` | 指定规避词 | 无 | 语音；AI 不适用（词表） |
| `apps/web/app/pages/writing.vue:82` | 补充修改要求（max 2000） | 无 | 语音+AI（mode=`polish`） |
| `apps/web/app/pages/writing.vue:117` | 生成结果·编辑态正文（max 20000） | 无 | 语音+AI（mode=`polish`） |
| `apps/web/app/pages/production.vue:23` | 成片标题 | 无 | 语音+AI（mode=`polish`） |
| `apps/web/app/pages/production.vue:26` | 定稿口播稿（max 16000） | 无 | 语音+AI（mode=`polish`） |
| `apps/web/app/pages/cover.vue:30` | 封面用文稿（max 16000） | 无 | 语音+AI（mode=`shorten`） |
| `apps/web/app/pages/cover.vue:45` | 封面主标题（max 40） | 无 | 语音+AI（mode=`shorten`） |
| `apps/web/app/pages/cover.vue:46` | 指定画面重点 | 无 | 语音+AI（mode=`polish`） |
| `apps/web/app/pages/repurpose.vue:45` | 一稿多吃·改写要求 | 无 | 语音+AI（mode=`polish`） |
| `apps/web/app/pages/styles.vue:11` | 风格参考稿 / 风格描述 | 无 | 语音+AI（mode=`polish`） |
| `apps/web/app/pages/publish.vue:120` | 复盘·继续做 | 无 | 语音+AI（mode=`polish`） |
| `apps/web/app/pages/publish.vue:121` | 复盘·少做 | 无 | 语音+AI（mode=`polish`） |
| `apps/web/app/pages/publish.vue:161` | CSV 数据粘贴 | 无 | 语音=插入；AI 不适用（结构化数据） |
| `apps/web/app/pages/settings.vue:64` | 内容赛道 | 无 | 语音+AI（mode=`polish`） |
| `apps/web/app/pages/settings.vue:76` | 工作台名称 | 无 | 语音+AI（mode=`shorten`） |
| `apps/web/app/pages/settings.vue:110` | 风格问卷动态题（v-for） | 无 | 语音+AI（mode=`polish`） |
| `apps/web/app/pages/settings.vue:114` | 账号情况（max 6000） | 无 | 语音+AI（mode=`polish`） |
| `apps/web/app/pages/settings.vue:118` | 编辑人设动态字段（v-for，max 1200） | 无 | 语音+AI（mode=`polish`） |
| `apps/web/app/pages/sources.vue:203` | 关键词跟踪（逗号分隔） | 无 | 语音=插入；AI 不适用（词表） |
| `apps/web/app/pages/sources.vue:205` | 粘贴作品链接 | 无 | 语音=插入；AI 不适用（URL） |
| `apps/web/app/components/LibraryImportDrawer.vue:18` | 批量导入链接 textarea | 无 | 语音=插入；AI 不适用（URL） |
| `apps/web/app/components/SkillMarketDrawer.vue:7` | GitHub 技能仓库搜索 | 无 | 语音=插入；AI 不适用 |

### 3.2 次要（28 处）

| 文件:行号 | 用途 | 已有语音 | 接入建议 |
|---|---|---|---|
| `apps/web/app/components/copilot/CopilotPanel.vue:78` | 命令 Tab 搜索 | 无 | 语音=插入；AI 不适用 |
| `apps/web/app/components/copilot/CopilotEditComposer.vue:3` | 副驾消息行内编辑 | 无 | 语音+AI（mode=`polish`） |
| `apps/web/app/components/copilot/CopilotQueueDock.vue:33` | 排队消息行内编辑 | 无 | 语音+AI（mode=`polish`） |
| `apps/web/app/pages/help.vue:9` | 帮助搜索 | 无 | 语音=插入；AI 不适用 |
| `apps/web/app/pages/skills/index.vue:50` | 技能列表过滤 | 无 | 语音=插入；AI 不适用 |
| `apps/web/app/pages/today.vue:17` | 今日选题搜索 | 无 | 语音=插入；AI 不适用 |
| `apps/web/app/pages/referral.vue:108` | 邀请人推广码 | 无 | 语音=插入；AI 不适用 |
| `apps/web/app/pages/publish.vue:154` | 账号主页链接 | 无 | 语音=插入；AI 不适用 |
| `apps/web/app/pages/settings.vue:167` | 成员邮箱 | 无 | 语音=插入；AI 不适用（邮箱格式） |
| `apps/web/app/components/WorkspaceCreateDialog.vue:76` | 新工作台名称 | 无 | 语音+AI（mode=`shorten`） |
| `apps/web/app/components/WorkspaceCreateDialog.vue:80` | 新工作台赛道 | 无 | 语音+AI（mode=`polish`） |
| `apps/web/app/components/sources/FilterDrawer.vue:25` | 标题/作者/关键词过滤 | 无 | 语音=插入；AI 不适用 |
| `apps/web/app/components/sources/FilterDrawer.vue:147` | 过滤数值/词项（动态） | 无 | 语音=插入；AI 不适用 |
| `apps/web/app/components/sources/FilterDrawer.vue:157` | 过滤数值/词项（动态） | 无 | 语音=插入；AI 不适用 |
| `apps/web/app/components/library/LibraryFilterPanel.vue:23` | 素材库关键词过滤 | 无 | 语音=插入；AI 不适用 |
| `apps/web/app/components/WorkspaceRulesPanel.vue:102` | 采集关键词 | 无 | 语音=插入；AI 不适用（词表） |
| `apps/web/app/components/WorkspaceRulesPanel.vue:113` | 排除词 | 无 | 语音=插入；AI 不适用 |
| `apps/web/app/components/WorkspaceRulesPanel.vue:142` | 默认 Skill 列表 | 无 | 语音=插入；AI 不适用 |
| `apps/web/app/components/WorkspaceRulesPanel.vue:145` | 规避词 | 无 | 语音=插入；AI 不适用 |
| `apps/web/app/components/WorkspaceRulesPanel.vue:188` | 封面风格描述 | 无 | 语音+AI（mode=`polish`） |
| `apps/web/app/components/WorkspaceRulesPanel.vue:217` | 文章类型 | 无 | 语音+AI（mode=`shorten`） |
| `apps/web/app/components/WorkspaceRulesPanel.vue:243` | 复盘指标词表 | 无 | 语音=插入；AI 不适用 |
| `apps/web/app/components/plugin/PluginSettingsForm.vue:184` | 插件配置长文本 | 无 | 语音+AI（mode=`polish`） |
| `apps/web/app/components/plugin/PluginSettingsForm.vue:195` | 插件配置项 | 无 | 语音+AI（mode=`polish`） |
| `apps/web/app/components/plugin/PluginSettingsForm.vue:210` | 插件配置项 | 无 | 语音+AI（mode=`polish`） |
| `apps/web/app/components/plugin/PluginSettingsForm.vue:234` | 插件配置项 | 无 | 语音+AI（mode=`polish`） |
| `apps/web/app/components/plugin/PluginSettingsForm.vue:247` | 插件配置项 | 无 | 语音+AI（mode=`polish`） |
| `apps/web/app/components/plugin/PluginSettingsForm.vue:272` | 插件配置项 | 无 | 语音+AI（mode=`polish`） |

### 3.3 不适用（约 30 处，明确排除）

| 文件:行号 | 类型 | 排除理由 |
|---|---|---|
| `apps/web/app/pages/writing.vue:77` | checkbox | 布尔值 |
| `apps/web/app/components/LibraryImportDrawer.vue:42,72` | checkbox | 布尔值 |
| `apps/web/app/components/library/LibraryListItem.vue:4` | checkbox | 布尔值 |
| `apps/web/app/components/library/LibraryTimeline.vue:18` | checkbox | 布尔值 |
| `apps/web/app/components/sources/SourceBoardCard.vue:51` | checkbox | 布尔值 |
| `apps/web/app/components/WorkspaceCreateDialog.vue:122` | checkbox | 布尔值 |
| `apps/web/app/pages/cover.vue:15,57` | file | 文件选择 |
| `apps/web/app/pages/cover.vue:41` | radio | 单选 |
| `apps/web/app/pages/login.vue:33,37` | email / password | 凭据字段，语音会引入错误且破坏 autofill |
| `apps/web/app/pages/referral.vue:12` | readonly Input | 只读展示 |
| `apps/web/app/pages/settings.vue:63,200` | readonly / 删除确认 | 只读展示 / 危险确认需精确输入 |
| `apps/web/app/pages/sources.vue:202` | number Input | 数值语义 |
| `apps/web/app/components/WorkspaceRulesPanel.vue:70,106,107,108,109,134,135,187,216,234` | number Input | 数值语义 |
| `apps/web/app/components/SkillMarketDrawer.vue:120,121,122` | owner/repo、分支、子目录 | 代码/路径格式，语音识别会破坏字面量 |
| `apps/web/app/components/ui/Input.vue:2`、`apps/web/app/components/ui/Textarea.vue:2` | 基础封装自身 | 不计业务输入框，改造入口而非接入点 |

> 说明：`login.vue` 的邮箱字段严格说是文本输入框，但属于凭据场景，语音+AI 均无正向价值；如产品坚持「一个不漏」，可在 P3 给邮箱框只开语音按钮、不开 AI 按钮。

---

## 4. 共性封装机会

1. **唯一收口点已存在**：`ui/Input.vue` + `ui/Textarea.vue` 承载 63 处业务使用点。给它们加 `smart?: boolean | SmartOptions` prop，内部挂统一工具条，即可零改动覆盖绝大多数输入框；不需要逐个改几十个文件。
2. **原生输入框只剩 7 处文本类**：AppTopbar:116、CommandPalette:28、SkillMarketDrawer:7/120、skills/index:50、help:9、CopilotPanel:78。用全局指令 `v-smart-input` 包装，避免改模板结构。
3. **全局语音状态已是单例**：`useVoiceAssistant()` 本身就全局共享，本地按钮直接复用 `pressToTalk/releaseToTalk` 或 `bridge`，不再创建第二套识别器（多实例会抢麦克风）。
4. **无 Tooltip 组件**：不要为两个小按钮引入 shadcn Tooltip 依赖；用 `title` + `aria-label` + `aria-describedby`。

---

## 5. 统一组件设计

### 5.1 目标注册表（新增 composable）

新建 `apps/web/app/composables/useSmartInputTargets.ts`：

```ts
export interface SmartInputTarget {
  id: string;                       // 稳定 id，如 'writing.draftText'
  el: HTMLElement;                  // input / textarea / contenteditable
  getValue(): string;
  insert(text: string, mode?: 'at-cursor' | 'replace' | 'append' | 'replace-selection'): void;
  supportsAI: boolean;              // 搜索/URL/数值字段为 false
  aiMode?: 'polish' | 'shorten' | 'expand' | 'rewrite' | 'fix';
  fieldHint?: string;               // '口播稿正文' / '封面主标题'，注入 prompt
}

const targets = new Map<string, SmartInputTarget>();
let activeId: string | null = null;

export function registerSmartInput(t: SmartInputTarget): () => void {
  targets.set(t.id, t);
  return () => {
    targets.delete(t.id);
    if (activeId === t.id) activeId = null;
  };
}
export function setActiveSmartInput(id: string | null) { activeId = id; }
export function getActiveSmartInput() { return activeId ? targets.get(activeId) ?? null : null; }
export function listSmartInputs() { return [...targets.values()]; }
```

全局 `focusin` 监听（在 `useVoiceAssistant.ts` 或插件入口注册一次）：元素带 `data-smart-input-id` 时 `setActiveSmartInput(id)`；`focusout` 不立即清空（留给顶栏按钮点击后的 blur 竞态），改用 100ms 延时 + 检查 `document.activeElement`。

### 5.2 改造 `useVoiceAssistant.ts`（最小侵入）

在 `confirm()` / `toggle()` / `finishTap()` / `onend` 四个硬编码点前面统一走一个分发函数：

```ts
function deliverTranscript(text: string) {
  const target = getActiveSmartInput();
  if (target) { target.insert(text, 'at-cursor'); return; }   // 新路径
  setAgenticCopilotInput(text);                               // 原路径，保持兼容
  void sendAgenticCopilot(text);
}
```

- 这样顶栏按钮、⌘/Ctrl+Shift+K 热键、VoiceOverlay 的所有现有交互自动变成「回填到最近聚焦的输入框」，副驾仍保持原行为（CopilotComposer 也是注册 target，但其 `insert` 走 `setAgenticCopilotInput`，不自动发送——若需保持原「说完即发送」，在 target 上加 `autoSubmit?: boolean`）。
- `bridge.start/stop()` 保持不动，供本地按钮直接取文本：

```ts
async function dictate() {
  const bridge = getVoiceBridge();          // 已有 registerAgenticVoiceBridge 注入的 bridge
  const text = await bridge.start({ lang: 'zh-CN', continuous: false });
  if (text) target.insert(text, 'at-cursor');
}
```

### 5.3 `InputActions.vue`（工具条）

新建 `apps/web/app/components/ui/InputActions.vue`：

```ts
interface Props {
  targetId: string;
  supportsAI?: boolean;        // default true
  aiMode?: 'polish' | 'shorten' | 'expand' | 'rewrite' | 'fix';
  fieldHint?: string;
  compact?: boolean;           // 搜索框用 sm 图标
}
```

模板：两个 `type="button"` 图标按钮（Mic / Sparkles），`aria-label` 分别为「语音输入」「AI 优化文案」，`title` 同文案；AI 按钮在 `supportsAI=false` 时不渲染；加载态显示 `Loader2` 旋转 + `aria-busy`；状态文案用 `<span role="status" aria-live="polite" class="sr-only">`。

交互：
- **语音按钮**：`pointerdown` → `voice.pressToTalk('smart-input:' + targetId)`，`pointerup/pointerleave` → `voice.releaseToTalk()`；键盘 `Enter/Space` 短按走 `voice.toggle('smart-input:' + targetId)`（与顶栏一致，`<280ms` 视为点按，不自动发送）。复用全局引擎，不新开识别器。
- **AI 按钮**：点击 → 取当前值（若用户有选区则只优化选区）→ 调 `POST /api/copilot/polish` → 回填（见 §6.3）→ toast「已优化 · 撤销」。
- **本地快捷键**：`Alt+Shift+V` 语音、`Alt+Shift+A` AI（避开 ⌘/Ctrl+Shift+K 全局热键与浏览器粘贴）。

### 5.4 `SmartInput.vue` / `SmartTextarea.vue`

包裹现有 `ui/Input.vue` / `ui/Textarea.vue`，用 `useTemplateRef` 拿到 DOM，注册 target：

```vue
<SmartTextarea v-model="draftText" target-id="writing.draftText"
               field-hint="口播稿正文" ai-mode="polish" rows="10" maxlength="8000" />
```

`insert(text, mode)` 实现：
- `at-cursor`：`el.setRangeText(text, start, end, 'end')` 后 `el.dispatchEvent(new Event('input', { bubbles: true }))`，触发 `ui/Textarea.vue` 的 `update:modelValue`；光标处若已有字符且非空白，前置一个空格。
- `replace` / `replace-selection`：保存 `selectionStart/End` 与旧值，用 `setRangeText` 替换，`input` 事件后记录 undo 快照。
- contenteditable（本项目当前 0 处，为将来预留）：`document.execCommand('insertText', false, text)` 或 `Range.deleteContents() + insertNode(TextNode)`。
- `append`：末尾补 `\n`（textarea）或空格（input）再拼接。

**不破坏已有内容**：所有写回都基于 `selection` 局部替换；AI 优化默认「有选区替换选区、无选区替换全文」，替换前把 `{ value, start, end }` 压入 undo 栈（每输入框最多 10 条），toast 提供「撤销」。

### 5.5 原生输入框指令 `v-smart-input`

```ts
// apps/web/app/directives/smartInput.ts
export const vSmartInput = {
  mounted(el: HTMLInputElement, binding: DirectiveBinding) {
    // 用 wrapper span 插入 InputActions，或动态 import 后 mount
    const stop = registerSmartInput({ id: binding.value.id, el, getValue: () => el.value,
      insert: (text, mode) => { /* 同上 setRangeText */ },
      supportsAI: binding.value.supportsAI ?? false, aiMode: binding.value.aiMode });
    el.dataset.smartInputId = binding.value.id;
    (el as any).__smartInputStop = stop;
  },
  unmounted(el: HTMLInputElement) { (el as any).__smartInputStop?.(); },
};
```

> 若不想引入运行时挂载复杂度，P0 阶段可只对 7 处原生输入框手工放 `<InputActions :target-id="..." />`，结构更简单。

---

## 6. AI 文案优化接口设计

### 6.1 探查结论

- `apps/api/src/common/ai.controller.ts`：`POST /api/copilot/chat`，`CopilotChatDto { message?, history?, system?, route?, title?, workspace_id? }`，默认 system 是「元弈梦媒系统副驾」，prompt 尾句固定要求输出「建议操作/建议导航」——**不适合直接做文案优化**（会污染输出）。
- `apps/api/src/common/ai.service.ts`：`chat(prompt, system?, surface?)` 是通用模型通道（支持 `OPENAI_*` 与 `AI_LOCAL_AGENT=codex`）；`write(opts: GenerateOptions)` 输出 `{title, body, changelog}`，prompt 强制「第一行标题、空行分段」——**也不适合**任意输入框短文本优化。
- `apps/agent/app/api/routes.py`：只有 `/ai/chat`（完整 AgentLoop + HMAC 双鉴权）、`/ai/confirm`、`/ai/harness/decide`、`/retrieval/*`，**无轻量 polish 接口**。
- 现有技能 `builtin-script-polish`（口播稿润色）已在 `SkillService.context()` 注入链路中，可被新接口复用。

**建议新增专用轻量接口**，不复用 `/copilot/chat`（避免副驾指令污染与路由误判）。

### 6.2 新接口：`POST /api/copilot/polish`

路径：NestJS `AiController`（`@Controller('copilot')`）新增方法 `@Post('polish')`。

Request：

```ts
interface PolishDto {
  text: string;                    // 必填，1..20000 字符
  mode: 'polish' | 'shorten' | 'expand' | 'rewrite' | 'fix';
  fieldHint?: string;              // '封面主标题' / '口播稿正文'，≤40
  tone?: string;                   // '口语化' | '专业'，可选
  targetLength?: number;           // shorten/expand 的目标字数，可选
  workspace_id?: string;           // 用于取工作区风格/人设
}
```

Response：

```ts
{ text: string; source: 'model' | 'fallback'; mode: string }
```

实现骨架（`apps/api/src/common/ai.controller.ts`）：

```ts
@Post('polish')
async polish(@Body() body: PolishDto) {
  const text = String(body?.text ?? '').trim();
  if (!text) return { text: '', source: 'fallback' as const, mode: body?.mode ?? 'polish' };
  const LABEL: Record<string, string> = {
    polish: '润色表达，使语句更顺、更有节奏，不改变原意',
    shorten: '精简到更短，保留全部关键信息',
    expand: '在原有基础上补足解释和细节，不要凭空编造事实',
    rewrite: '换一种表达方式重写，保留事实、数字和结论',
    fix: '纠正语音识别常见的同音字、断句与标点错误，保持口语原意',
  };
  const system = [
    '你是「元弈梦媒」的文案编辑器。只输出处理后的文本本身。',
    '禁止输出解释、标题、编号、Markdown 代码块、建议操作或建议导航。',
    '保持原语言、事实、数字、专有名词和原有分段结构不变。',
    body.fieldHint ? `当前字段：${String(body.fieldHint).slice(0, 40)}。` : '',
    body.tone ? `语气：${String(body.tone).slice(0, 20)}。` : '',
    body.targetLength ? `目标字数约 ${Number(body.targetLength) || 0}。` : '',
  ].filter(Boolean).join('\n');
  const prompt = `${LABEL[body?.mode] ?? LABEL.polish}：\n\n${text}`;
  try {
    const out = (await this.ai.chat(prompt, system, body?.workspace_id ? 'writing' : 'global')).trim();
    if (out) return { text: out, source: 'model' as const, mode: body.mode };
  } catch { /* 落到 fallback */ }
  return { text, source: 'fallback' as const, mode: body?.mode ?? 'polish' };
}
```

要点：
- 复用 `AiService.chat()` 即自动获得 codex 本地通道 / 云端 provider / 模板兜底三层能力，无需改 service。
- `surface` 传 `'writing'` 可注入工作区写作技能与 `builtin-script-polish`；非写作字段传 `'global'` 只吃全局技能。
- **fallback 返回原文**，前端据此提示「AI 暂不可用，已保留原文」，绝不返回空串或副驾话术。
- 若希望复用 FastAPI agent 的语料检索（SAG2），后续可在 `apps/agent` 加 `/ai/polish` 走同一 prompt，但 P0 不必——NestJS 侧已能直连模型，链路更短。

### 6.3 前端调用（`useSmartInput.ts`）

```ts
const { post } = useApi();
async function optimize(target: SmartInputTarget, mode?: string) {
  const el = target.el as HTMLTextAreaElement | HTMLInputElement;
  const hasSelection = typeof el.selectionStart === 'number' && el.selectionStart !== el.selectionEnd;
  const start = hasSelection ? el.selectionStart! : 0;
  const end = hasSelection ? el.selectionEnd! : el.value.length;
  const original = el.value.slice(start, end);
  if (!original.trim()) return;
  busy.value = true;
  try {
    const res = await post<{ text: string; source: string }>('/copilot/polish', {
      text: original,
      mode: mode ?? target.aiMode ?? 'polish',
      fieldHint: target.fieldHint,
      workspace_id: workspaceId.value,
    });
    if (res.text && res.text !== original) {
      pushUndo(target.id, { value: el.value, start, end });
      el.setSelectionRange(start, end);
      el.setRangeText(res.text, start, end, 'end');
      el.dispatchEvent(new Event('input', { bubbles: true }));
      toast(res.source === 'fallback' ? 'AI 暂不可用，已保留原文' : '已优化文案', { undo: () => applyUndo(target.id) });
    }
  } catch {
    toast('AI 优化失败，原文已保留');
  } finally { busy.value = false; }
}
```

`useApi()` 已自动拼 `apiBase` + `credentials:'include'`，非 2xx 抛带 `status/code/data` 的 Error（见 `apps/web/app/composables/useApi.ts`），直接复用。

---

## 7. 无障碍 / 失败降级 / 加载态

| 场景 | 处理 |
|---|---|
| 语音不支持 | `voiceSupported()` 为 false 时按钮 `disabled` + `title="当前浏览器不支持语音识别，请使用 Chrome/Edge 或 HTTPS"`；输入框照常可用 |
| 麦克风权限拒绝 | `preflight` 捕获，`aria-live` 播报「未获得麦克风权限」，按钮保留可重试（`voice.retry()`） |
| 识别中 | 按钮切 `Mic` → `Loader2` + `aria-busy=true`；`VoiceOverlay` 显示 interim 文本；再次点击 = `stop()` 回填 |
| 识别失败 / 空结果 | 不插入任何内容，播报「没听清，再说一次」；不弹阻塞 Dialog |
| AI 请求中 | AI 按钮 `disabled` + spinner，输入框本身**不锁**（用户可继续打字；请求返回时按记录的 selection 范围回填，若范围已失效则改为追加到末尾，不覆盖新输入） |
| AI 失败 | fallback 原文 + toast；保留 undo 栈；绝不清空输入框 |
| 长度上限 | 插入前按 `maxlength` 截断，toast 提示「已按上限截断」 |
| 键盘可达 | 两个按钮均可 Tab 聚焦、Enter/Space 触发；`aria-label` 明确目标字段；焦点环沿用 `focus:ring-ring/20` |
| 屏幕阅读器 | 状态文案放 `role="status" aria-live="polite"` 的 sr-only 节点；转写完成后播报「已插入 N 字」 |
| 与全局热键共存 | 本地 Alt+Shift+V/A；保留 ⌘/Ctrl+Shift+K 全局 PTT；两者都走同一单例引擎，靠 `activeSmartInput` 决定回填目标 |
| 多目标并发 | 注册表保证同一时刻只有一个 active target；识别期间切换焦点时锁定触发时的 target，结果回填给原目标 |

---

## 8. 最小改动落地顺序

### P0（核心 3–5 步，建议一次交付）
1. **基础设施**：新增 `useSmartInputTargets.ts`；改 `useVoiceAssistant.ts` 四个硬编码点为 `deliverTranscript()` 分发；全局注册 `focusin` 监听。兼容副驾原行为。
2. **`ui/InputActions.vue` + `SmartInput.vue`/`SmartTextarea.vue`**：完成语音按钮、AI 按钮、undo 栈、无障碍、降级；给 `ui/Input.vue`/`ui/Textarea.vue` 加 `smart` prop 透传。
3. **后端 `POST /api/copilot/polish`**：按 §6.2 新增，验证 `source:'model'|'fallback'` 两条路径。
4. **写作页 `writing.vue`**：8 个输入框加 `smart` + `fieldHint`（`writing.draftText` 等），这是 AI 优化收益最高的场景；`CopilotComposer.vue` 切到注册表路径。
5. **全局搜索 + 命令面板**：`AppTopbar.vue:116`、`CommandPalette.vue:28` 只开语音（`supportsAI=false`），验证「顶栏语音按钮回填到搜索框」链路。

### P1（长文本推广）
`production.vue:23/26` → `cover.vue:30/45/46` → `repurpose.vue:45` → `styles.vue:11` → `publish.vue:120/121` → `settings.vue:64/76/110/114/118`。这一步全部只加 props，不改逻辑。

### P2（批量覆盖）
`WorkspaceRulesPanel.vue`、`PluginSettingsForm.vue`、`FilterDrawer.vue`、`LibraryFilterPanel.vue`、`SkillMarketDrawer.vue`、`help.vue`、`skills/index.vue`、`today.vue`、`LibraryImportDrawer.vue`、`CopilotEditComposer.vue`、`CopilotQueueDock.vue`。对原生 `<input>` 用 `v-smart-input` 指令；搜索/词表类一律 `supportsAI=false`。

### P3（补齐）
`login.vue:33` 邮箱框（仅语音）；`referral.vue:108`、`publish.vue:154` 等短码/URL 框（仅语音）。checkbox/radio/file/readonly/password/number 永久排除。

### 验证建议
- 单测：`useSmartInputTargets` 注册/切换/注销；`insert` 四种 mode 的 selection 与 `input` 事件触发。
- E2E：扩展现有 `e2e/voice-ptt-spec.mjs`，用 `window.__mdVoiceEngineFactory.__testFeed(text, true)` 喂文本，断言回填到 `writing.vue` 草稿框且未发送到副驾。
- 接口：`POST /api/copilot/polish` 用 mode 五档各跑一条，检查输出无「建议操作」、无 Markdown 围栏、数字保持。

---

## 9. 关键代码索引（供主代理直接定位）

- `apps/web/app/composables/useVoiceAssistant.ts:237,372-375,397-403,425-426,459-462` — 需改的四个硬编码点与通用 bridge
- `apps/web/app/components/AppTopbar.vue:116,165-184` — 搜索框 + 全局语音/热键
- `apps/web/app/components/copilot/CopilotComposer.vue:9` — 副驾 textarea
- `apps/web/app/composables/useAgenticCopilot.ts:1355-1383` — 输入 set / 语音 bridge 注册
- `apps/web/app/components/ui/Input.vue:1-24`、`apps/web/app/components/ui/Textarea.vue:1-20` — 统一改造入口
- `apps/api/src/common/ai.controller.ts:13-49` — 新增 `polish` 的位置
- `apps/api/src/common/ai.service.ts:93-120` — 复用的 `chat()` 通道
- `apps/agent/app/api/routes.py` — 确认无 polish 接口，P0 不动
- `apps/web/app/composables/useApi.ts` — 前端 `post()` 封装
