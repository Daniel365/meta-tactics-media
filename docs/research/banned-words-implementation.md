# 违禁词检测 · 实现说明与扩展指南

> 面向：接手 `apps/api/src/compliance` 的开发者 / 运营。
> 配套阅读：[平台规则调研](banned-words-platform-rules.md)（规则从哪来）、[开源方案调研](banned-words-oss-survey.md)（为什么自研）。
> 最后更新：2026-12-15（按[复核报告](banned-words-implementation-review.md)修完 4 条 P0 + 6 条 P1），对应词库 37 条规则（21 条形态正则 + 16 条分类词表）/ 547 词条 / 7 平台。

---

## 一、这套东西现在是什么

成稿页（`/writing`）、历史稿件编辑定稿、未来的复盘页，都会挂同一个 `<CompliancePanel>`。它调后端做一次纯本地扫描，**不消耗积分、不联网、不调大模型**，把命中的词按「必拦 / 建议改 / 仅标注」三档列出来，并给一句人话建议。

判定结果会反过来卡流程：`verdict === 'blocked'` 时「保存定稿」按钮直接禁用，旁边给出「有必拦项，先按建议改完再定稿」。这是这套功能唯一的强制力——不做平台级提交前拦截，只做「发之前提醒你一下」。

### 文件地图

| 文件 | 职责 |
|---|---|
| `apps/api/src/compliance/compliance.rules.ts` | 规则定义：15 个分类词表 + 20 条形态正则 + 7 平台等级覆盖表 + `dedupeRules` / `rulesForPlatform` |
| `apps/api/src/compliance/compliance.normalize.ts` | 归一化：NFKC + 剔除零宽/空白/分隔符，并维护「归一化坐标 → 原文坐标」映射 |
| `apps/api/src/compliance/compliance.service.ts` | 引擎：Aho-Corasick + 抗干扰二次匹配 + 正则，实例级 Trie 缓存，命中落库，自定义规则增删 |
| `apps/api/src/compliance/compliance.controller.ts` | 7 个 HTTP 入口 |
| `apps/api/src/compliance/compliance.module.ts` | `@Global()`，`StorageService` 注入 |
| `apps/web/app/components/CompliancePanel.vue` | 面板：平台多选、600ms 防抖、命中列表、按平台差异、`update:verdict` 事件 |
| `apps/web/app/composables/useCompliance.ts` | `meta` / `rules` / `check` / `checkContent` / `stats` |

### 接口

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | `/api/compliance/meta` | 平台清单 + 规则数 + 词条数（面板头部那句「37 条规则 / 547 个词条」就来自这） |
| GET | `/api/compliance/rules?category=` | 规则清单（含每条的词数、等级、建议、适用平台），给运营看 |
| POST | `/api/workspaces/:id/compliance/check` | 传 `{ text, platforms: "douyin,xiaohongshu", content_id? }` |
| POST | `/api/workspaces/:id/compliance/check-content/:cid` | 正文从 `contents.body` 读，不用前端传 |
| GET | `/api/workspaces/:id/compliance/stats` | 最近 200 次检测的分类命中分布，判断词库该补哪块 |
| POST | `/api/workspaces/:id/compliance/rules` | 运营追加自定义规则（`pattern` 逗号分隔词，或 `is_regex:true` 当正则） |
| DELETE | `/api/workspaces/:id/compliance/rules/:ruleId` | 删除自定义规则 |

---

## 二、检测是怎么跑的

一次 `check()` 的流水线，**顺序不能换**：

```
原文
 ├─ L0 归一化（一次）        NFKC → 剔除零宽/空白/·•*-_~^|/\ → 保留 map[]
 ├─ L0 normalize               NFKC + 去干扰符 + 繁→简（337 字表）
 ├─ L1 Aho-Corasick          547 词一次扫完，O(文本长度 + 命中数)
 ├─ L1.5 抗干扰二次匹配      只对「没命中的含中文词条」跑 gapPattern(word, 2)
 ├─ L2 形态正则              20 条规则，覆盖「N天瘦N斤」「1[3-9]\d{9}」这类
 └─ 去重（同位置同长度留高等级）→ 坐标映射回原文 → 排序输出
```

### 三个设计决定，以及为什么

**1. 归一化必须前置，且只做一次。**
`最好` / `最 好` / `最*好` / `最·好` / `最　好` / `最-好` / `最\u200b好` 是同一个违规意图的七种写法。不归一化，词表再大也只会命中第一种。但归一化本身是 CPU 热点，而 `check()` 要跑 1 次全平台 + 7 次分平台共 8 次匹配——所以 `const norm = normalize(body)` 只算一次，8 次 `match()` 共用。

**2. Trie 必须缓存，否则扩词等于自杀。**
`buildTrie()` 原来在 `match()` 函数体里，等于每请求建树 8 次。561 词时是 4.8ms，还能忍；如果照搬 `houbb/sensitive-word-data` 的 6.4 万词，单请求 2.7 秒，功能直接废掉。现在 `trieCache: Map<string, TrieBundle>`，key 是规则指纹。

> **这里踩过一个坑**：指纹原来只拼 `id:level:词数:正则长度`。把「苹果」改成「菠萝」词数不变 → 命中旧 Trie，一直拦苹果、放过菠萝，直到进程重启。改词在运营后台是日常操作，不能靠重启。现在指纹对 `[words, regex, context]` 做 sha1 取前 12 位，改一个字就换 key。超过 32 条清空那一句是兜底，实测 200 次调用触发 0 次，真正起作用的是内容哈希。

**3. 抗干扰层只兜少数变体，不能拖慢主路径。**
归一化能抹掉空白和分隔符，但抹不掉「最**1**好」这种词内插字母数字的。L1.5 因此加三道闸：只跑含中文的词条、只跑和 L1 精确命中**区间不重叠**的、首字不在正文里直接跳过。guard 20 次防止空匹配死循环。

> **间隔字符类不能用「非汉字」**。原实现是 `[^\u4e00-\u9fa5\n]{0,2}`，把句号逗号感叹号都算成合法间隔 —— `这病根，治不好` 被拼成「根,治」命中「根治」，用户一断句就误报。现在只接受归一化后仍会残留的干扰符：空白、零宽、常见分隔符、ASCII 字母数字（`[\s\u200b-\u200f\u2060\ufeff·•*\-_~^|/\\0-9A-Za-z]`）。标点一律不算。

**4. 繁体必须归一，否则港澳台创作者全漏。**
NFKC 只做兼容字符归一（全角→半角），**不做繁简转换**。词表全是简体，繁体稿逐字不匹配 —— `最優` `頂級` `國家級` `微信號` `賭博` `冠軍` `絕對安全` `保證有效` 全部 pass。现在 `compliance.trad.ts` 有一张 337 条单字繁→简表，在 NFKC 之后逐字转。

不用 opencc：几百 KB 依赖只为转 500 多个词涉及的字。这张表是从词表反推的 —— 只收「简体形式出现在词表字集里」的繁体字（554 词 → 793 去重字 → 337 条），其余繁体字转了也没用（转出来的简体词不在词表里，照样不命中）。数据源 OpenCC `TSCharacters.txt`（Apache-2.0）。

> 全部单字→单字，**不改变长度**，所以 `normalize()` 的坐标映射不受影响 —— 这是能这么做的关键前提。

### 为什么单字和多义词不进词表

这是这套词库最重要的一条取舍。`最`、`第一`、`微信`、`电话`、`减肥`、`美白`、`纯天然` 这些词，**单独出现必然是正常表达**——「我们最近上线了」「最终效果因人而异」「电话联系我」。把它们塞进词表，功能就会变成天天误报的噪音源，用户第一件事就是关掉它。

所以：

- `最` → 交给 `pattern-superlative-scope` 正则，只在「全网最 / 史上最 / 同类最」这种带范围限定的语境里报
- `微信` / `电话` → 交给 `pattern-wechat-id`（微信号格式）和 `pattern-phone`（手机号正则）和 `pattern-contact-cta`（加我 / 私我 / 扣1）
- `减肥` / `美白` → 交给 `pattern-health-claim`（量化功效：`N天瘦N斤`）

**加词之前先问一句：这个词单独出现时，会不会出现在正常口播稿里？** 会，就别加进 `words[]`，写正则。

### 语境限定：多义词的第二道关

有些词删不掉也写不成正则 —— 它们在新闻、科普、日常里是正常词，只有出现在推销语境里才违规。`冠军`（奥运冠军）、`天花板`（天花板漏水）、`抗生素`（抗生素对病毒无效）、`挖矿`（显卡挖矿耗电）、`晒娃`（晒娃也要注意隐私）都是。

这类词放在 `AMBIGUOUS` 规则里，带一个 `context` 正则：

```ts
{
  id: 'ambiguous-commercial',
  level: 'block',
  context: '(这款|本品|本店|小店|产品|商品|品牌|官方|旗舰店|配方|下单|购买|入手|链接|优惠|折扣|领券|咨询|客服|效果|见效|实测|测评|推荐|亲测|回购|销量|卖爆|库存|发货|包邮|价格|原价|现价)',
  words: ['冠军', '天花板', '抗生素', '挖矿', '晒娃', ...],
}
```

命中词表后，在命中位置前后 **30 字**内找 `context`：找到 → 保持 block；找不到 → 降 `info`（面板里仍列出来，但不进「必拦」、不卡定稿）。

> `context` 里**不能放「我家/我们家」**。第一版放了，「我家天花板漏水」被当成推销语境，照样 block。商业信号必须是商品词或交易动作词。

### 引用语境降级：防误报的第二道闸

口播稿里有一类高频合法句式：**引用别人的违规表述来批评它**。

> 有商家宣传「保证有效」，这种说法其实违反广告法。

不做处理时这句会被 `pattern-guarantee` 判 block —— 用户明明在打假，系统却拦他定稿。`isQuotedCitation()` 判两件事同时成立才降级：

1. 命中整段**落在引号内**（`「」『』""` 包裹）；
2. 引号外 40 字内有**批评/报道提示词**：`宣传|声称|所谓|号称|宣称|吹|广告法|违规|违法|不信|别信|别学|辟谣|打假|套路|话术`。

满足则 block → warn：仍然提示「这句有风险」，但不卡定稿。**只有这两个条件同时成立才降级**——自己写「我们这款保证有效」加不加引号都还是 block，降级不是后门。

> **配套坑**：正则的字符类必须排除引号/括号/逗号。`pattern-guarantee` 原来是 `[^。！？\n]{0,8}`，`我们这款「保证有效」，七天见效。` 会被一条正则整段吃成 `保证有效」,七天见效`，命中区间跨出引号 → 降级判不出「在引号内」。现在字符类是 `[^。！？，,；;\n「」『』“”()（）]{0,6}`。

---

## 三、平台差异化怎么加

`PLATFORM_OVERRIDES` 只做一件事：**改等级，不新增规则**。理由是一条规则如果只在某个平台违规，它本身就是平台规则，应该进 `words[]` 时用 `platforms: ['xxx']` 限定，而不是靠覆盖表硬套。

```ts
// compliance.rules.ts
const PLATFORM_OVERRIDES: Record<string, Record<string, ComplianceLevel>> = {
  wechat_channels: { 'ad-absolute': 'block', 'pattern-contact-cta': 'block', /* … */ },
  zhihu:           { 'ad-absolute': 'info',  'pattern-ai-undeclared': 'block', /* … */ },
};
```

当前矩阵的设计依据（来自平台规则调研文档）：

| 平台 | 特点 | 覆盖策略 |
|---|---|---|
| 视频号 | 词表最硬，直接对齐广告法 | 极限词、排名、紧迫感、迷信、导流 CTA 全提到 `block` |
| 小红书 | 类目最严（美妆/医疗/竞品） | 功效宣称、量化健康、竞品对比、金融承诺提到 `block` |
| 抖音 / 快手 | 行为最严（导流、赌博） | 导流联系方式、赌博邀请提到 `block` |
| B站 | 文字宽松，版权最严 | 极限词降 `warn`，排名/竞品对比降 `info` |
| 微博 | 中等 | 医疗功效、金融承诺降 `warn` |
| 知乎 | 最宽松，但 AI 标识最严 | 广告法类全降 `info`，`pattern-ai-undeclared` 提 `block` |

实测验证（e2e W5 断言）：同一句「这是全网最好的选择」，视频号 `blocked`、抖音 `blocked`、B站 `review`、知乎 `pass`。

**新增平台**：在 `COMPLIANCE_PLATFORMS` 加 key、`PLATFORM_LABEL` 加中文名、需要差异化就在 `PLATFORM_OVERRIDES` 加一行，前端自动多一个胶囊。

---

## 四、加词的完整流程

```bash
# 1. 先跑一遍看现在报什么、报不报
curl -s -X POST localhost:3101/api/workspaces/$WS/compliance/check \
  -H "cookie: metadream_sid=$SID" -H 'content-type: application/json' \
  -d '{"text":"待测文本","platforms":"douyin"}' | jq '.verdict, .hits[].word'

# 2. 改 compliance.rules.ts 的对应分类数组（注意别加单字/多义词）

# 3. 等 tsc watch 重建。改完 API 源码不要立刻 curl：
#    tsc 重建会让旧进程退出，新进程可能撞 EADDRINUSE，约 6s 后自己恢复
sleep 6

# 4. 验证词条数变了
curl -s localhost:3101/api/compliance/meta | jq '.words'

# 5. 跑回归（W5 里有变体/误报/性能/平台分级四组断言）
ego-browser nodejs < e2e/writing-three-fixes-spec.mjs
```

### 加词的自检清单

- [ ] 这个词单独出现时，会不会出现在正常口播稿里？会 → 别加，写正则
- [ ] 等级对吗？`block` 只给「确定违规且无法靠改写挽救」的（涉赌、涉毒、极限词、手机号）；能靠加限定词规避的给 `warn`
- [ ] `suggestion` 是不是「能直接照做」的话？「改为『同类产品中表现较好』」好过「避免使用极限词」
- [ ] 会不会被更长的词覆盖？「保证有效」和「有效」同时存在时，长的先命中，短的会被去重压掉——这是对的
- [ ] 加完跑 e2e，W5 第 6 条专测误报

---

## 五、已知边界

**做不到的**：
- **语义级违规**。「我们的产品比某大牌更温和」不带任何极限词，但属于贬低竞品。当前只能靠 `pattern-competitor-named`（比XX / 吊打XX）抓到显式对比，隐含表达抓不到。真要做得上 L3 语义复核（调研文档 3.2 给了 Qwen3Guard-Gen-0.6B 的方案，0.6B 量化后约 400MB，能跑端侧）。
- **图片 / 视频里的文字**。这套只扫纯文本。
- **平台规则的真实更新**。词库是 2026-12 的快照，平台改规则不会通知。

**故意不做的**：
- 不接云厂商内容安全 API（阿里云 / 腾讯天御 / 网易易盾）。理由是这套功能的定位是「发之前自查」，延迟敏感、量大、不要求司法级判定；而且稿件在本地创作阶段就要提示，走网络往返反而破坏体验。真要上线前终审，应该在「提交到平台」那一步单独做，不是这里。
- 不引第三方词库（`houbb/sensitive-word-data` 6.4 万词）。实测混入后 `微信` 反而漏检——它的分词粒度与本仓库的判定语义不兼容。只适合进「仅记录不判定」通道。

**一个坑**：`CompliancePanel.vue` 里 `notify` / `ensureWorkspace` / `useWorkspace` 都是 `app/composables/useSession.ts` 的普通导出，靠 Nuxt 自动导入。**没有 `useNotify` 这个 composable**，写 `const notify = useNotify()` 会直接运行时报错。

---

## 六、验收状态

`e2e/writing-three-fixes-spec.mjs`，7/7 PASS：

| 用例 | 断言 |
|---|---|
| W1a | 后端 `/writing/source/:sid` 支持选题 id 与稿件 id，不再 404 |
| W1b | 前端 `?source=` 进成稿页，原稿框回填 + 出现「已带入」提示 |
| W2 | 篇幅是胶囊单选，与「改稿目的」共用 `ChipGroup`，不是下拉 |
| W3 | 技能可勾选，请求体带 `skills[]`，`/skills/inject-preview` 返回的注入串含 SKILL.md 正文 |
| W4 | 必拦文本 `verdict=blocked`，面板列出 6 条命中，干净文本不误报 |
| W4b | 历史稿件 → 编辑定稿 → 改必拦文本 → 「保存定稿」`disabled=true` + 拦截原因 |
| W5 | 六种拆字变体全命中、`最1好` 命中、坐标能回切原文、四平台分级不同（视频号/抖音 blocked、B站 review、知乎 pass）、1600 字 2~3ms、正常表达不误报、引用语境降级但自己承诺仍拦、微信语义边界（单说放行 / 带后缀拦）、词库 ≥400 条 |

全量回归：`node e2e/run-all.mjs` → **0/13 失败**。

### 复核修复记录（2026-12-15）

[复核报告](banned-words-implementation-review.md) 提了 19 条，修完 4 条 P0 + 6 条 P1，其余 9 条记为已知边界。

| # | 缺陷 | 修法 |
|---|---|---|
| P0-1 | `gapPattern` 把中文标点当合法间隔，`这病根，治不好` 命中「根治」 | 间隔字符类改为只接受空白/零宽/分隔符/ASCII 字母数字 |
| P0-2 | 繁简不归一，繁体稿全漏 | 新增 `compliance.trad.ts` 337 条单字繁→简，在 NFKC 之后转 |
| P0-3 | 多义词 block 级误报（冠军/天花板/抗生素/跑分/挖矿/晒娃…） | 摘出 50 词进 `AMBIGUOUS` 规则 + `context` 商业信号判定，无信号降 info |
| P0-4 | Trie 指纹不含词内容，改词不生效 | 指纹改对 `[words, regex, context]` 做 sha1 |
| P1-5 | e2e 坐标断言先切再洗，洗掉了偏差 | 坐标语义定为「原文区间」：`word` 是归一化词形，`index/length` 覆盖原文（含分隔符），断言改为「去干扰符后相等」 |
| P1-6 | 抗干扰层被 `hitWords` 短路，同篇变体不报 | 改成按区间重叠判断，不重叠的照报 |
| P1-7 | 两条正则的 `\s` 被字符串转义吞掉 | `加[\s]?[vV]` → `加\s*[vV]`，拼音导流同理 |
| P1-10 | `pattern-contact-cta` 收紧过度，`扣1送资料` 漏检 | 改为「扣N + 交付动作（送/领/发/资料/模板…）」，纯互动「扣个1」仍放行 |
| P1-11 | 「最好」在词表里短路了正则的负向前瞻 | 四个强词移出词表，由 `pattern-superlative-strong` 专管 |
| P1-15 | `CATEGORY_LABEL` 缺 `platform` | 补「平台规则」 |
| P1-17 | `stats` 只统计前 30 条命中 | 落库时按全量算 `cats`，老记录退回按 `top` 近似 |

**回归验证**：18 条真实场景（技术文档/医疗科普/金融新闻/教育政策/法律条文/竞品分析/美妆测评/健身分享/招聘/口播稿/直播话术/历史讲述/引用批评/微信支付/自嘲/日常生活/繁体正常/繁体违规）→ 误报 **0**；剩 3 条非 pass 均为正确判定（法条列举→review、繁体违规→blocked）。

**词条数为什么从 561 降到 547**：摘出 50 个多义词进 `AMBIGUOUS`（仍算在词库内），删掉 14 个纯歧义且无补救价值的词（`某国际大牌`/`某网红品牌`/`某头部品牌`/`极致`/`王炸` 等），新增 `pattern-superlative-strong` 一条正则承接「最好/最强/最优/最佳」。规则数 35 → 37。
