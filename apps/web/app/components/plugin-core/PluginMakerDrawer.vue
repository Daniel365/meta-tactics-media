<template>
  <SideDrawer v-model="open" size="xl" storage-key="plugin-maker"
    :title="editingId ? `编辑插件 · ${form.name || editingId}` : '制作插件'"
    description="选模板、勾能力、配字段；需要处理逻辑时展开脚本。不写脚本也能用，自用不审核、只对你可见。">
    <div class="grid gap-4 lg:grid-cols-2" data-plugin-maker>
      <div class="grid content-start gap-3.5">
        <div v-if="!editingId" class="grid gap-1.5">
          <span class="text-[12px] font-medium text-muted-foreground">从模板开始</span>
          <div class="flex flex-wrap gap-1.5" data-maker-templates>
            <button v-for="t in TEMPLATES" :key="t.key" type="button" @click="applyTemplate(t.key)"
              class="rounded-lg border px-3 py-2 text-left text-[12.5px] transition-colors"
              :class="template === t.key ? 'border-primary bg-primary/10 font-medium text-primary' : 'border-border text-muted-foreground hover:bg-secondary'">
              {{ t.label }}<span class="block text-[11px] font-normal opacity-80">{{ t.hint }}</span>
            </button>
          </div>
        </div>

        <div class="grid gap-3 sm:grid-cols-2">
          <Label label="插件名称 *"><Input v-model="form.name" size="sm" placeholder="如：我的语雀连接器" /></Label>
          <Label label="插件 id *（作者.名称）">
            <Input v-model="form.id" size="sm" class="font-mono text-[12.5px]" placeholder="如：zhangsan.yuque" :disabled="!!editingId" />
          </Label>
        </div>
        <Label label="一句话说明 *"><Input v-model="form.description" size="sm" placeholder="它能帮你做什么，说人话" /></Label>
        <div class="grid gap-3 sm:grid-cols-2">
          <Label label="分类">
            <Select v-model="form.category">
              <option value="tool">工具</option>
              <option value="knowledge">知识连接</option>
              <option value="publish">发布</option>
              <option value="collect">采集</option>
              <option value="other">其他</option>
            </Select>
          </Label>
          <Label label="版本"><Input v-model="form.version" size="sm" class="font-mono text-[12.5px]" placeholder="1.0.0" /></Label>
        </div>
        <Label v-if="template === 'connector' && !form.with_script" label="接口地址 *（https 公网，域名自动进白名单）">
          <Input v-model="form.base_url" size="sm" class="font-mono text-[12.5px]" placeholder="https://api.example.com/v1/items" />
        </Label>

        <div class="grid gap-1.5">
          <span class="text-[12px] font-medium text-muted-foreground">要用哪些系统能力（勾选，权限与沙箱边界自动派生）</span>
          <p v-if="capNote" class="text-[11.5px] text-amber-700 dark:text-amber-400">{{ capNote }}</p>
          <label v-for="c in capabilities" :key="c.key" class="flex cursor-pointer items-start gap-2 rounded-lg border border-border px-3 py-2 text-[12.5px]">
            <input v-model="form.capabilities" type="checkbox" :value="c.key" class="mt-0.5">
            <span><b class="font-medium">{{ c.label }}</b>
              <span v-if="c.description" class="block text-[11.5px] text-muted-foreground">{{ c.description }}</span></span>
          </label>
        </div>

        <div class="grid gap-1.5">
          <span class="text-[12px] font-medium text-muted-foreground">将声明的权限（安装时给使用者逐项看）</span>
          <p v-for="perm in derivedPermissions" :key="perm.key" class="rounded-lg border border-border px-3 py-2 text-[12.5px]">{{ perm.reason }}</p>
          <p v-if="!derivedPermissions.length" class="text-[12px] text-muted-foreground">先勾能力，对应权限会出现在这里。</p>
        </div>

        <div class="grid gap-2">
          <div class="flex items-center gap-2">
            <span class="text-[12px] font-medium text-muted-foreground">配置字段</span>
            <span class="text-[11.5px]" :class="basicCount > 5 ? 'font-medium text-destructive' : 'text-muted-foreground'">常用 {{ basicCount }}/5</span>
            <Button size="sm" variant="ghost" class="ml-auto" @click="addField">+ 加字段</Button>
          </div>
          <p v-if="basicCount > 5" class="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-[12px] text-destructive" data-basic-overflow>
            校验不通过：常用字段 {{ basicCount }} 个，超过上限 5 个。把低频字段改成「高级」折叠，或删掉。
          </p>
          <div v-for="(f, i) in form.fields" :key="i" class="grid gap-2 rounded-lg border border-border p-2.5">
            <div class="grid gap-2 sm:grid-cols-2">
              <Input v-model="f.label" size="sm" placeholder="字段名（给用户看）" />
              <Input v-model="f.key" size="sm" class="font-mono text-[12px]" placeholder="key（全下划线）" />
            </div>
            <div class="flex flex-wrap items-center gap-2">
              <Select v-model="f.type" class="w-36">
                <option v-for="t in FIELD_TYPES" :key="t.value" :value="t.value">{{ t.label }}</option>
              </Select>
              <Select v-model="f.group" class="w-28">
                <option value="basic">常用</option><option value="advanced">高级</option>
              </Select>
              <label class="flex items-center gap-1 text-[12px]"><input v-model="f.required" type="checkbox">必填</label>
              <label class="flex items-center gap-1 text-[12px]"><input v-model="f.sensitive" type="checkbox">敏感（掩码）</label>
              <Button size="sm" variant="ghost" class="ml-auto text-destructive" @click="form.fields.splice(i, 1)">删除</Button>
            </div>
            <Input v-if="f.type === 'select' || f.type === 'multi_select'" v-model="f.options_text" size="sm" placeholder="候选项，逗号分隔，如：快,慢" />
            <Input v-model="f.help" size="sm" placeholder="帮助说明（一句话，可空）" />
          </div>
        </div>

        <div class="grid gap-2 rounded-lg border border-border p-3" data-maker-pricing>
          <span class="text-[12px] font-medium text-muted-foreground">收费方式（上架时生效，自用不收费）</span>
          <div class="flex flex-wrap gap-1.5">
            <button v-for="m in PRICING_MODES" :key="m.key" type="button" @click="form.pricing_mode = m.key"
              class="rounded-lg border px-3 py-2 text-left text-[12.5px] transition-colors"
              :class="form.pricing_mode === m.key ? 'border-primary bg-primary/10 font-medium text-primary' : 'border-border text-muted-foreground hover:bg-secondary'">
              {{ m.label }}<span class="block text-[11px] font-normal opacity-80">{{ m.hint }}</span>
            </button>
          </div>
          <div v-if="form.pricing_mode !== 'free'" class="grid gap-3 sm:grid-cols-2">
            <Label v-if="form.pricing_mode === 'buyout'" label="买断价（积分）*">
              <Input v-model="form.points_price" size="sm" type="number" placeholder="如 600，上限 100000" />
            </Label>
            <Label v-if="form.pricing_mode === 'per_use'" label="按次单价（积分）*">
              <Input v-model="form.per_use_points" size="sm" type="number" placeholder="如 20，上限 1000，失败不扣费" />
            </Label>
            <Label label="会员通道">
              <Select v-model="form.member_tier">
                <option value="none">不挂会员，只收积分</option>
                <option value="member">会员免费 + 非会员积分</option>
                <option value="pro">Pro 会员免费 + 非会员积分</option>
              </Select>
            </Label>
            <Label label="试用天数（0=无试用）">
              <Input v-model="form.trial_days" size="sm" type="number" placeholder="7，上限 30" />
            </Label>
          </div>
          <p v-if="form.pricing_mode !== 'free' && paidEnabled === false"
            class="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[12px] leading-relaxed text-amber-700 dark:text-amber-400" data-pricing-paid-off>
            付费生态尚未开启：定价可先存草稿，暂不能上架收费；开关开启后提交上架即按此定价生效。
          </p>
          <p v-else-if="form.pricing_mode !== 'free'" class="text-[11.5px] text-muted-foreground">
            定价作者定、平台抽成后台可调；改价只影响新购，已买断授权不受影响。
          </p>
        </div>

        <details class="rounded-lg border border-border px-3 py-2" :open="form.with_script" data-maker-script>
          <summary class="cursor-pointer text-[12.5px] font-medium">脚本处理（可选，服务端沙箱运行）</summary>
          <div class="mt-2 grid gap-2">
            <label class="flex cursor-pointer items-center gap-2 text-[12.5px]">
              <input v-model="form.with_script" type="checkbox">
              <span>这个插件带脚本逻辑（不勾就是免代码，靠上面的能力与配置运行）</span>
            </label>
            <template v-if="form.with_script">
              <p v-if="editingId && wasScript && !form.code"
                class="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[12px] leading-relaxed text-amber-700 dark:text-amber-400">
                脚本原文不回传前端，代码框为空是正常的。只改名称/配置可直接保存，旧脚本保留；要改脚本请粘贴完整新代码，保存后覆盖旧版。
              </p>
              <Textarea v-model="form.code" :rows="12" class="font-mono text-[12px] leading-relaxed" aria-label="脚本代码"
                placeholder="// 入口函数接收 ctx，返回值即插件输出；只能用声明过的能力&#10;async function run(ctx) {&#10;  return { text: String(ctx.input?.text ?? '') };&#10;}" />
              <Label label="联网域名白名单（逗号分隔，默认无网络）">
                <Input v-model="form.network_domains" size="sm" class="font-mono text-[12.5px]" placeholder="api.example.com" />
              </Label>
              <p class="rounded-lg border border-border bg-secondary/50 px-3 py-2 text-[12px] leading-relaxed text-muted-foreground">
                沙箱边界按勾选能力自动派生：网络只碰上面域名（防内网）、文件只碰配置里勾选范围、
                数据按账号隔离、单次积分有上限且失败不扣费。脚本里不要写死密钥。
              </p>
              <div v-if="editingId && wasScript" class="grid gap-2 rounded-lg border border-border p-3">
                <p class="text-[13px] font-medium">沙箱调试（已保存版本）</p>
                <Textarea v-model="debugInput" :rows="2" class="font-mono text-[12px]" placeholder='{"text":"示例标题"}' />
                <div class="flex flex-wrap gap-2">
                  <Button size="sm" :disabled="debugging" @click="runDebug">{{ debugging ? '调试运行中…' : '在沙箱里试跑' }}</Button>
                </div>
                <div v-if="debugLogs.length || debugMessage" class="grid gap-1 rounded-lg bg-secondary/60 px-3 py-2 font-mono text-[11.5px] leading-relaxed">
                  <p v-for="(line, i) in debugLogs" :key="i" class="whitespace-pre-wrap break-words">{{ line }}</p>
                  <p v-if="debugResult !== undefined" class="whitespace-pre-wrap break-words">结果：{{ formatResult(debugResult) }}</p>
                  <p v-if="debugMessage" class="font-sans text-[12px] text-destructive">{{ debugMessage }}</p>
                </div>
              </div>
            </template>
            <p v-if="editingId && wasScript && !form.with_script" class="text-[12px] text-amber-700 dark:text-amber-400">
              保存后这个插件将改回免代码，旧脚本会被清除。
            </p>
          </div>
        </details>

        <details class="rounded-lg border border-border px-3 py-2">
          <summary class="cursor-pointer text-[12.5px] font-medium">导入 manifest（粘贴 JSON）</summary>
          <div class="mt-2 grid gap-2">
            <Textarea v-model="importText" :rows="6" class="font-mono text-[11.5px]" placeholder='{"manifest_version":1,"id":"zhangsan.my-tool",...}' />
            <div class="flex gap-2">
              <Button size="sm" @click="applyImport">解析并填入</Button>
              <Button size="sm" variant="primary" :disabled="busy" @click="submitImport">直接导入自用</Button>
            </div>
            <div class="flex gap-2">
              <Input v-model="shareCode" size="sm" class="font-mono text-[12px]" placeholder="或粘贴分享码 share_…" />
              <Button size="sm" :disabled="busy || !shareCode.trim()" @click="submitShareCode">导入分享（未经审核）</Button>
            </div>
          </div>
        </details>
      </div>

      <div class="grid content-start gap-3">
        <div class="grid gap-1.5">
          <span class="text-[12px] font-medium text-muted-foreground">实时预览 · 配置表单（宿主渲染，所见即所得）</span>
          <div class="rounded-lg border border-border bg-background/50 p-3" data-maker-preview>
            <p class="mb-2 flex flex-wrap items-center gap-1.5 text-[13px] font-medium">
              {{ manifest.name || '未命名插件' }}
              <PluginPriceBadges :price-types="priceTypes" :pricing="manifest.pricing" />
              <span class="rounded-md border border-amber-500/40 bg-amber-400/15 px-1.5 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">自制 · 未经审核</span>
              <span class="rounded-md border border-border px-1.5 py-0.5 text-[11px] text-muted-foreground">{{ form.with_script ? '含脚本' : '免代码' }}</span>
            </p>
            <PluginConfigForm v-if="manifest.config_schema.length" :schema="manifest.config_schema" :model-value="previewValues"
              @update:model-value="(v) => (previewValues = v)" />
            <p v-else class="text-[12.5px] text-muted-foreground">这个插件没有需要填的配置，启用后即可使用。</p>
          </div>
        </div>
        <div class="grid gap-1.5">
          <span class="text-[12px] font-medium text-muted-foreground">manifest 实时预览</span>
          <pre class="max-h-64 overflow-auto rounded-lg border border-border bg-secondary/40 p-3 font-mono text-[11px] leading-relaxed">{{ manifestJson }}</pre>
        </div>
        <div v-if="errors.length" class="grid gap-1 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-[12px] text-destructive" data-maker-errors>
          <p v-for="(e, i) in errors" :key="i">{{ e }}</p>
        </div>
        <p v-if="savedNote" class="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-[12.5px] text-emerald-700 dark:text-emerald-400">{{ savedNote }}</p>
        <div v-if="shareUrl" class="grid gap-1.5 rounded-lg border border-amber-500/40 bg-amber-400/10 px-3 py-2 text-[12.5px]">
          <p><b>分享链接已生成</b>（用户分享，未经审核；对方安装时会看到权限清单自行决定）</p>
          <div class="flex gap-2">
            <Input :model-value="shareUrl" size="sm" readonly class="font-mono text-[11.5px]" />
            <Button size="sm" @click="copyShare">复制</Button>
          </div>
        </div>
      </div>
    </div>
    <template #footer>
      <Button variant="ghost" @click="open = false">{{ savedNote ? '完成' : '取消' }}</Button>
      <Button :disabled="busy || !createdId" @click="makeShare">生成分享链接</Button>
      <Button variant="primary" :disabled="busy" data-maker-save @click="submit">
        {{ busy ? '保存中…' : editingId ? '保存修改' : '创建自用插件' }}
      </Button>
    </template>
  </SideDrawer>
</template>

<script setup lang="ts">
/**
 * 插件制作抽屉（合并入口）：模板起步、能力勾选派生权限与沙箱边界、
 * 配置字段与脚本同页（脚本可折叠、不用不填）。界面不暴露内部分级；
 * 保存走统一接口，服务端按有无脚本分审核档并强制校验。
 */
import type { PluginAuthorPlugin, PluginCapabilityDecl, PluginManifestDraft, PluginSetting } from '~/types/plugin';

const open = defineModel<boolean>({ default: false });
const props = defineProps<{ editing?: PluginAuthorPlugin | null }>();
const emit = defineEmits<{ saved: [string] }>();
const center = usePluginCenter();
const market = usePluginMarket();

const TEMPLATES = [
  { key: 'connector', label: '连接器', hint: '连我自己的 API/知识库' },
  { key: 'tool', label: '小工具', hint: '给助手加一个动作' },
  { key: 'script', label: '脚本处理', hint: '写一段逻辑处理输入' },
] as const;
const FIELD_TYPES = [
  { value: 'text', label: '文本 text' }, { value: 'secret', label: '密钥 secret' },
  { value: 'number', label: '数字 number' }, { value: 'boolean', label: '开关 boolean' },
  { value: 'select', label: '单选 select' }, { value: 'multi_select', label: '多选 multi_select' },
  { value: 'folder_scope', label: '文件夹范围' }, { value: 'file_path', label: '文件路径' },
  { value: 'url', label: '地址 url' },
];
const FALLBACK_CAPS: PluginCapabilityDecl[] = [
  { key: 'knowledge.read', label: '读取知识资料', description: '通过连接器读取外部资料供创作使用', permission_key: 'data.read', permission_reason: '只读你授权范围内的资料' },
  { key: 'knowledge.import', label: '导入知识资料', description: '把外部条目导入选题池或素材库', permission_key: 'data.write', permission_reason: '把条目写入你的选题池/素材库' },
  { key: 'material.read', label: '读取素材', description: '只读你选中的素材', permission_key: 'data.read', permission_reason: '只读你选中的素材' },
  { key: 'topic.read', label: '读取选题', description: '只读选题池条目', permission_key: 'data.read', permission_reason: '只读选题池条目' },
  { key: 'text.generate', label: '生成文本', description: '调用文本模型生成（消耗积分，调用前确认）', permission_key: 'credits.spend', permission_reason: '生成消耗你的积分，调用前明示、失败不扣费' },
  { key: 'image.generate', label: '生成图片', description: '调用生图模型（消耗积分，调用前确认）', permission_key: 'credits.spend', permission_reason: '生成消耗你的积分，调用前明示、失败不扣费' },
  { key: 'publish.prepare', label: '准备发布', description: '生成发布草稿，不代提交', permission_key: 'data.write', permission_reason: '生成发布草稿，不代你提交' },
  { key: 'notify.send', label: '发送通知', description: '给自己发站内通知', permission_key: 'data.write', permission_reason: '给你发送站内通知' },
];
const PRICING_MODES = [
  { key: 'free', label: '免费', hint: '所有人免费装' },
  { key: 'buyout', label: '积分买断', hint: '一次付清长期用' },
  { key: 'per_use', label: '按次使用', hint: '每次调用扣积分' },
] as const;
const paidEnabled = ref<boolean | null>(null);
const SCRIPT_SAMPLE = [
  '// 入口函数接收 ctx，返回值即插件输出；只能用声明过的能力',
  'async function run(ctx) {',
  "  const text = String(ctx.input?.text ?? '');",
  "  return { text: (ctx.config.prefix || '') + text };",
  '}',
].join('\n');

const template = ref<string>('connector');
const capabilities = ref<PluginCapabilityDecl[]>(FALLBACK_CAPS);
const capNote = ref('');
const busy = ref(false);
const errors = ref<string[]>([]);
const shareUrl = ref('');
const createdId = ref('');
const savedNote = ref('');
const importText = ref('');
const shareCode = ref('');
const previewValues = ref<Record<string, any>>({});
const debugging = ref(false);
const debugInput = ref('');
const debugLogs = ref<string[]>([]);
const debugResult = ref<any>(undefined);
const debugMessage = ref('');

interface FieldDraft { key: string; label: string; type: string; group: string; required: boolean; sensitive: boolean; help: string; options_text: string }
const form = reactive({
  name: '', id: '', description: '', category: 'knowledge', version: '1.0.0',
  capabilities: [] as string[],
  base_url: 'https://api.example.com/v1/items',
  fields: [] as FieldDraft[],
  with_script: false, code: '', network_domains: '',
  pricing_mode: 'free', points_price: '', per_use_points: '', member_tier: 'none', trial_days: '0',
});
const editingId = computed(() => props.editing?.plugin_id ?? null);
const wasScript = computed(() => props.editing?.runtime_kind === 'script' || props.editing?.manifest?.entry?.kind === 'script');

const PERM_REASON: Record<string, string> = {
  'data.read': '只读你授权范围内的资料/素材/选题',
  'data.write': '把结果写入你的素材库/选题池，或生成发布草稿',
  'credits.spend': '触发的生成消耗你的积分，调用前明示、失败不扣费',
  'network.fetch': '只访问声明的域名，读取你自己的资料',
  'file.read_scoped': '只读你在配置里勾选范围的文件',
};
const networkDomains = computed(() =>
  form.with_script
    ? form.network_domains.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)
    : template.value === 'connector' ? [hostOf(form.base_url)].filter(Boolean) : [],
);
const derivedPermissions = computed(() => {
  const seen = new Map<string, { key: string; reason: string }>();
  for (const c of capabilities.value) {
    if (form.capabilities.includes(c.key) && c.permission_key)
      seen.set(c.permission_key, { key: c.permission_key, reason: c.permission_reason ?? PERM_REASON[c.permission_key] ?? c.label });
  }
  if (networkDomains.value.length)
    seen.set('network.fetch', { key: 'network.fetch', reason: PERM_REASON['network.fetch'] });
  if (form.with_script && form.fields.some((f) => ['folder_scope', 'file_path'].includes(f.type)))
    seen.set('file.read_scoped', { key: 'file.read_scoped', reason: PERM_REASON['file.read_scoped'] });
  return [...seen.values()];
});
const basicCount = computed(() => form.fields.filter((f) => f.group !== 'advanced').length);
const priceTypes = computed(() => {
  if (form.pricing_mode === 'free') return ['free'];
  return form.member_tier !== 'none' ? ['member', 'points'] : ['points'];
});
const dataCategories = computed(() => {
  const cats = new Set<string>(['plugin_data']);
  if (form.capabilities.includes('material.read')) cats.add('materials');
  if (form.capabilities.includes('topic.read')) cats.add('topics');
  if (form.capabilities.some((k) => k.startsWith('knowledge.'))) cats.add('knowledge');
  return [...cats];
});

const manifest = computed<PluginManifestDraft>(() => {
  const base: PluginManifestDraft = {
    manifest_version: 1,
    id: form.id.trim(),
    name: form.name.trim(),
    version: form.version.trim() || '1.0.0',
    description: form.description.trim(),
    type: form.with_script ? 'tool' : template.value === 'connector' ? 'connector' : 'tool',
    category: form.category,
    capabilities: [...form.capabilities],
    permissions: derivedPermissions.value,
    config_schema: form.fields.map((f): PluginSetting => ({
      key: f.key.trim(), label: f.label.trim(), type: f.type,
      required: f.required, sensitive: f.sensitive || f.type === 'secret',
      group: f.group, help: f.help.trim() || undefined,
      options: f.options_text ? f.options_text.split(',').map((x) => x.trim()).filter(Boolean).map((v) => ({ label: v, value: v })) : undefined,
    })),
    pricing: {
      mode: form.pricing_mode,
      points_price: form.pricing_mode === 'buyout' ? Number(form.points_price) || null : null,
      per_use_points: form.pricing_mode === 'per_use' ? Number(form.per_use_points) || null : null,
      member_tier: form.pricing_mode === 'free' ? 'none' : form.member_tier,
      member_access: form.pricing_mode === 'free' || form.member_tier === 'none' ? 'none' : 'included',
      trial_days: form.pricing_mode === 'free' ? 0 : Number(form.trial_days) || 0,
    },
    entry: form.with_script ? { kind: 'script' } : { kind: 'declarative' },
    lifecycle: { install: 'enable_only', uninstall: 'keep_or_purge' },
  } as PluginManifestDraft;
  if (form.with_script) {
    (base as any).script = {
      system_capabilities: [...form.capabilities],
      network_domains: networkDomains.value,
      file_scope_keys: form.fields.filter((f) => ['folder_scope', 'file_path'].includes(f.type)).map((f) => f.key.trim()),
      data_categories: dataCategories.value,
      ...(derivedPermissions.value.some((p) => p.key === 'credits.spend') ? { credits_cap_per_run: 50 } : {}),
    };
  } else {
    (base as any).declarative = {
      system_capabilities: [...form.capabilities],
      ...(template.value === 'connector'
        ? {
            network_domains: networkDomains.value,
            connector: {
              base_url: form.base_url.trim(),
              auth_type: form.fields.some((f) => f.type === 'secret') ? 'bearer' : 'none',
              auth_config_key: form.fields.find((f) => f.type === 'secret')?.key,
            },
          }
        : { tool: { steps: form.capabilities.map((capability) => ({ capability })) } }),
    };
  }
  return base;
});
const hostOf = (url: string) => { try { return new URL(url.trim()).hostname.toLowerCase(); } catch { return ''; } };
const manifestJson = computed(() => JSON.stringify(manifest.value, null, 2));

function applyTemplate(key: string) {
  template.value = key;
  const seed: Record<string, Partial<typeof form>> = {
    connector: { name: '我的 API 连接器', description: '连接我自己的接口，只读我授权的范围。', category: 'knowledge',
      capabilities: ['knowledge.read'], with_script: false, code: '', network_domains: '',
      fields: [
        { key: 'api_key', label: 'API Key', type: 'secret', group: 'basic', required: true, sensitive: true, help: '加密保存、掩码回显，调用时由系统注入', options_text: '' },
        { key: 'page_size', label: '每次读取条数', type: 'number', group: 'advanced', required: false, sensitive: false, help: '', options_text: '' },
      ] },
    tool: { name: '我的小工具', description: '把素材处理成我要的样子。', category: 'tool',
      capabilities: ['material.read', 'text.generate'], with_script: false, code: '', network_domains: '',
      fields: [{ key: 'style', label: '风格', type: 'select', group: 'basic', required: false, sensitive: false, help: '', options_text: '简洁,活泼' }] },
    script: { name: '我的脚本处理', description: '把输入文本整理成我要的样子。', category: 'tool',
      capabilities: ['material.read'], with_script: true, code: SCRIPT_SAMPLE, network_domains: '',
      fields: [{ key: 'prefix', label: '输出前缀', type: 'text', group: 'basic', required: false, sensitive: false, help: '', options_text: '' }] },
  };
  Object.assign(form, seed[key]);
}
function addField() {
  form.fields.push({ key: `field_${form.fields.length + 1}`, label: '', type: 'text', group: form.fields.filter((f) => f.group !== 'advanced').length >= 5 ? 'advanced' : 'basic', required: false, sensitive: false, help: '', options_text: '' });
}
function fillFromEditing(item: PluginAuthorPlugin) {
  const m: any = item.manifest ?? {};
  form.name = item.name ?? m.name ?? '';
  form.id = item.plugin_id;
  form.description = m.description ?? '';
  form.category = m.category ?? 'other';
  form.version = item.version ?? m.version ?? '1.0.0';
  form.capabilities = m.script?.system_capabilities ?? m.declarative?.system_capabilities ?? m.capabilities ?? [];
  form.with_script = m.entry?.kind === 'script';
  template.value = form.with_script ? 'script' : m.declarative?.connector ? 'connector' : 'tool';
  form.base_url = m.declarative?.connector?.base_url ?? form.base_url;
  form.code = '';
  form.network_domains = (m.script?.network_domains ?? []).join(', ');
  form.fields = (m.config_schema ?? []).map((f: any) => ({
    key: f.key ?? '', label: f.label ?? '', type: f.type ?? 'text', group: f.group ?? 'basic',
    required: !!f.required, sensitive: !!f.sensitive, help: f.help ?? '',
    options_text: (f.options ?? []).map((o: any) => (typeof o === 'string' ? o : o.value)).join(','),
  }));
  const pr: any = m.pricing ?? {};
  form.pricing_mode = pr.mode ?? 'free';
  form.points_price = pr.points_price ? String(pr.points_price) : '';
  form.per_use_points = pr.per_use_points ? String(pr.per_use_points) : '';
  form.member_tier = pr.member_tier ?? 'none';
  form.trial_days = String(pr.trial_days ?? 0);
  createdId.value = item.plugin_id;
}

function validateLocal(m: PluginManifestDraft): string[] {
  const out: string[] = [];
  if (!m.name) out.push('插件名称还没填。');
  if (!/^[a-z][a-z0-9_-]*\.[a-z][a-z0-9_-]*$/.test(m.id)) out.push('插件 id 要用「作者.名称」格式，如 zhangsan.my-tool（防撞名、不可冒充官方）。');
  if (['meta', 'yuanyi', 'metadream', 'official'].includes(m.id.split('.')[0] ?? '')) out.push('这个作者段是官方保留名，换一个。');
  if (!m.description) out.push('一句话说明还没填，用户靠它判断装不装。');
  if (!form.with_script && !m.capabilities.length) out.push('至少勾一个系统能力，不然插件什么都做不了。');
  const basic = m.config_schema.filter((f) => f.group !== 'advanced').length;
  if (basic > 5) out.push(`常用字段 ${basic} 个超过上限 5 个，把低频的挪到高级折叠。`);
  const keys = new Set<string>();
  for (const f of m.config_schema) {
    if (!/^[a-z][a-z0-9_]*$/.test(f.key)) out.push(`字段 key「${f.key || '空'}」不合法，要全下划线小写。`);
    if (keys.has(f.key)) out.push(`字段 key「${f.key}」重复了。`);
    keys.add(f.key);
    if (!f.label) out.push(`字段「${f.key}」还没填给用户看的名称。`);
    if ((f.type === 'select' || f.type === 'multi_select') && !f.options?.length) out.push(`字段「${f.label || f.key}」是选择类，要填候选项。`);
  }
  if (!form.with_script && template.value === 'connector' && !/^https:\/\//.test(form.base_url.trim()))
    out.push('连接器接口地址必须以 https:// 开头（凭证与数据不明文出网）。');
  if (form.with_script && !form.code.trim() && !(editingId.value && wasScript.value))
    out.push('脚本代码还是空的；不用脚本就取消勾选「带脚本逻辑」。');
  if (form.pricing_mode === 'buyout') {
    const v = Number(form.points_price);
    if (!Number.isInteger(v) || v <= 0) out.push('积分买断要填买断价（正整数）。');
    else if (v > 100000) out.push('买断价超过平台上限 100000 积分。');
  }
  if (form.pricing_mode === 'per_use') {
    const v = Number(form.per_use_points);
    if (!Number.isInteger(v) || v <= 0) out.push('按次使用要填单价（正整数），调用前明示、失败不扣费。');
    else if (v > 1000) out.push('按次单价超过平台上限 1000 积分。');
  }
  if (form.pricing_mode !== 'free') {
    const t = Number(form.trial_days);
    if (!Number.isInteger(t) || t < 0 || t > 30) out.push('试用天数要是 0–30 的整数。');
  }
  for (const d of networkDomains.value) {
    if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(d))
      out.push(`联网域名「${d}」不合法，只填裸主机名，如 api.example.com。`);
  }
  return out;
}

async function submit() {
  errors.value = validateLocal(manifest.value);
  if (errors.value.length || busy.value) return;
  busy.value = true;
  savedNote.value = '';
  try {
    const v = await center.validateDeclarative(manifest.value);
    if (v.message) { errors.value = [v.message]; return; }
    if (!v.ok) { errors.value = v.errors.map((e) => e.message); return; }
    const r = await center.saveCustom(
      editingId.value, manifest.value,
      form.with_script && form.code.trim() ? form.code : undefined,
    );
    if (!r.ok) { errors.value = [r.message]; return; }
    createdId.value = r.plugin?.id ?? manifest.value.id;
    savedNote.value = editingId.value ? '已保存，列表已刷新。' : '已创建，只对你自己可见；可生成分享链接或点完成关闭。';
    emit('saved', createdId.value);
  } finally { busy.value = false; }
}
function parseImport(): PluginManifestDraft | null {
  try {
    const m = JSON.parse(importText.value);
    if (!m || typeof m !== 'object') throw new Error('不是对象');
    return m;
  } catch { errors.value = ['导入内容不是合法 JSON，检查粘贴是否完整。']; return null; }
}
function applyImport() {
  const m: any = parseImport(); if (!m) return;
  form.with_script = m.entry?.kind === 'script';
  template.value = form.with_script ? 'script' : m.declarative?.connector || m.type === 'connector' ? 'connector' : 'tool';
  form.name = m.name ?? ''; form.id = editingId.value ?? m.id ?? ''; form.description = m.description ?? '';
  form.category = m.category ?? 'other'; form.version = m.version ?? '1.0.0';
  form.capabilities = m.script?.system_capabilities ?? m.declarative?.system_capabilities ?? m.capabilities ?? [];
  if (m.declarative?.connector?.base_url) form.base_url = m.declarative.connector.base_url;
  form.network_domains = (m.script?.network_domains ?? []).join(', ');
  form.fields = (m.config_schema ?? []).map((f: any) => ({
    key: f.key ?? '', label: f.label ?? '', type: f.type ?? 'text', group: f.group ?? 'basic',
    required: !!f.required, sensitive: !!f.sensitive, help: f.help ?? '',
    options_text: (f.options ?? []).map((o: any) => (typeof o === 'string' ? o : o.value)).join(','),
  }));
  const pr: any = m.pricing ?? {};
  form.pricing_mode = pr.mode ?? 'free';
  form.points_price = pr.points_price ? String(pr.points_price) : '';
  form.per_use_points = pr.per_use_points ? String(pr.per_use_points) : '';
  form.member_tier = pr.member_tier ?? 'none';
  form.trial_days = String(pr.trial_days ?? 0);
  errors.value = validateLocal(manifest.value);
}
async function submitImport() {
  const m = parseImport(); if (!m) return;
  errors.value = validateLocal(m);
  if (errors.value.length) return;
  busy.value = true;
  try {
    const r = await center.saveCustom(editingId.value, editingId.value ? { ...m, id: editingId.value } : m);
    if (!r.ok) { errors.value = [r.message]; return; }
    createdId.value = r.plugin?.id ?? m.id;
    savedNote.value = '已导入，只对你自己可见。';
    emit('saved', createdId.value);
  } finally { busy.value = false; }
}
async function submitShareCode() {
  busy.value = true; errors.value = [];
  try {
    const r = await center.importShare(shareCode.value.trim());
    if (!r.ok) { errors.value = [r.message]; return; }
    createdId.value = r.plugin?.id ?? '';
    savedNote.value = '分享插件已导入（未经审核）。';
    emit('saved', createdId.value);
  } finally { busy.value = false; }
}
async function makeShare() {
  if (!createdId.value) return;
  busy.value = true;
  try {
    const r = await center.sharePlugin(createdId.value);
    if (r.ok) shareUrl.value = r.share_url.startsWith('http') ? r.share_url : `${location.origin}${r.share_url}`;
    else errors.value = [r.message];
  } finally { busy.value = false; }
}
async function copyShare() {
  try { await navigator.clipboard.writeText(shareUrl.value); notify('分享链接已复制'); }
  catch { notify('复制失败，请手动选中链接复制'); }
}
async function runDebug() {
  if (!editingId.value || debugging.value) return;
  debugging.value = true;
  debugMessage.value = '';
  try {
    const r = await market.debugScript(editingId.value, debugInput.value);
    debugLogs.value = r.logs;
    debugResult.value = r.result;
    debugMessage.value = r.message;
    if (!r.logs.length && !r.message) debugLogs.value = ['沙箱运行完成，无日志输出。'];
  } finally { debugging.value = false; }
}
const formatResult = (v: any) => (typeof v === 'string' ? v : JSON.stringify(v, null, 2));

watch(open, async (v) => {
  if (!v) return;
  errors.value = []; savedNote.value = ''; shareUrl.value = '';
  debugLogs.value = []; debugResult.value = undefined; debugMessage.value = '';
  if (props.editing) fillFromEditing(props.editing);
  else { createdId.value = ''; if (!form.name) applyTemplate('connector'); }
  paidEnabled.value = await market.loadPaidEnabled();
  const caps = await center.loadCapabilities();
  if (caps?.length) { capabilities.value = caps; capNote.value = ''; }
  else capNote.value = '系统能力清单接口尚未就绪，先按本地目录勾选（联调点）。';
});
</script>
