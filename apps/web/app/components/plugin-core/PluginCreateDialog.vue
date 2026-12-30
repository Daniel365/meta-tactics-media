<template>
  <Dialog v-model="open" class="sm:max-w-4xl" title="自制插件 · L1 声明式"
    description="不写代码：选模板、勾能力与权限、配字段，宿主按 manifest 渲染。自用不审核、只对你可见；分享会标「未经审核」。">
    <div class="grid max-h-[70vh] gap-4 overflow-y-auto pr-1 lg:grid-cols-2">
      <div class="grid content-start gap-3.5">
        <div class="grid gap-1.5">
          <span class="text-[12px] font-medium text-muted-foreground">从模板开始</span>
          <div class="flex flex-wrap gap-1.5" data-create-templates>
            <button v-for="t in TEMPLATES" :key="t.key" type="button" @click="applyTemplate(t.key)"
              class="rounded-lg border px-3 py-2 text-left text-[12.5px] transition-colors"
              :class="template === t.key ? 'border-primary bg-primary/10 font-medium text-primary' : 'border-border text-muted-foreground hover:bg-secondary'">
              {{ t.label }}<span class="block text-[11px] font-normal opacity-80">{{ t.hint }}</span>
            </button>
          </div>
        </div>

        <div class="grid gap-3 sm:grid-cols-2">
          <Label label="插件名称 *"><Input v-model="form.name" size="sm" placeholder="如：我的语雀连接器" /></Label>
          <Label label="插件 id *（作者.名称）"><Input v-model="form.id" size="sm" class="font-mono text-[12.5px]" placeholder="如：zhangsan.yuque" /></Label>
        </div>
        <Label label="一句话说明 *"><Input v-model="form.description" size="sm" placeholder="它能帮你做什么，说人话" /></Label>
        <Label v-if="template === 'connector'" label="接口地址 *（https 公网，域名自动进白名单）">
          <Input v-model="form.base_url" size="sm" class="font-mono text-[12.5px]" placeholder="https://api.example.com/v1/items" />
        </Label>

        <div class="grid gap-1.5">
          <span class="text-[12px] font-medium text-muted-foreground">要用哪些系统能力（勾选）</span>
          <p v-if="capNote" class="text-[11.5px] text-amber-700 dark:text-amber-400">{{ capNote }}</p>
          <label v-for="c in capabilities" :key="c.key" class="flex cursor-pointer items-start gap-2 rounded-lg border border-border px-3 py-2 text-[12.5px]">
            <input v-model="form.capabilities" type="checkbox" :value="c.key" class="mt-0.5">
            <span><b class="font-medium">{{ c.label }}</b>
              <span v-if="c.description" class="block text-[11.5px] text-muted-foreground">{{ c.description }}</span></span>
          </label>
        </div>

        <div class="grid gap-1.5">
          <span class="text-[12px] font-medium text-muted-foreground">权限逐项（安装时给使用者看，逐项授权）</span>
          <label v-for="perm in permissionOptions" :key="perm.key" class="flex cursor-pointer items-start gap-2 rounded-lg border border-border px-3 py-2 text-[12.5px]">
            <input v-model="form.permissions" type="checkbox" :value="perm.key" class="mt-0.5">
            <span>{{ perm.reason }}</span>
          </label>
          <p v-if="!permissionOptions.length" class="text-[12px] text-muted-foreground">先勾能力，对应权限会出现在这里。</p>
        </div>

        <div class="grid gap-2">
          <div class="flex items-center gap-2">
            <span class="text-[12px] font-medium text-muted-foreground">配置字段（config_schema）</span>
            <span class="text-[11.5px]" :class="basicCount > 5 ? 'font-medium text-destructive' : 'text-muted-foreground'">常用 {{ basicCount }}/5</span>
            <Button size="sm" variant="ghost" class="ml-auto" @click="addField">+ 加字段</Button>
          </div>
          <p v-if="basicCount > 5" class="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-[12px] text-destructive" data-basic-overflow>
            校验不通过：常用（basic）字段 {{ basicCount }} 个，超过上限 5 个。把低频字段改成「高级」折叠，或删掉——逼自己做减法，用户才看得懂。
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

        <details class="rounded-lg border border-border px-3 py-2">
          <summary class="cursor-pointer text-[12.5px] font-medium">导入 manifest（粘贴 JSON）</summary>
          <div class="mt-2 grid gap-2">
            <Textarea v-model="importText" :rows="6" class="font-mono text-[11.5px]" placeholder='{"manifest_version":1,"id":"zhangsan.my-tool",...}' />
            <div class="flex gap-2">
              <Button size="sm" @click="applyImport">解析并填入预览</Button>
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
          <div class="rounded-lg border border-border bg-background/50 p-3" data-create-preview>
            <p class="mb-2 flex flex-wrap items-center gap-1.5 text-[13px] font-medium">
              {{ manifest.name || '未命名插件' }}
              <PluginPriceBadges :price-types="['free']" />
              <span class="rounded-md border border-amber-500/40 bg-amber-400/15 px-1.5 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">自制 · 未经审核</span>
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
        <div v-if="errors.length" class="grid gap-1 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-[12px] text-destructive" data-create-errors>
          <p v-for="(e, i) in errors" :key="i">{{ e }}</p>
        </div>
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
      <Button variant="ghost" @click="open = false">取消</Button>
      <Button :disabled="busy || !createdId" @click="makeShare">生成分享链接</Button>
      <Button variant="primary" :disabled="busy" @click="submit">{{ busy ? '创建中…' : '创建自用插件' }}</Button>
    </template>
  </Dialog>
</template>

<script setup lang="ts">
/**
 * 自制 L1 界面（规范 §6.1/§6.4）：三模板、能力勾选、权限逐项、
 * manifest 与表单实时预览、校验人话、basic>5 拦截、导入 manifest、分享链接。
 * 接口契约见 usePluginCenter P1 段；未就绪时明示不假成功。
 */
import type { PluginCapabilityDecl, PluginManifestDraft, PluginSetting } from '~/types/plugin';

const open = defineModel<boolean>({ default: false });
const emit = defineEmits<{ created: [string] }>();
const center = usePluginCenter();

const TEMPLATES = [
  { key: 'connector', label: '连接器模板', hint: '连我自己的 API/知识库' },
  { key: 'tool', label: '工具模板', hint: '给助手加一个动作' },
] as const;
const FIELD_TYPES = [
  { value: 'text', label: '文本 text' }, { value: 'secret', label: '密钥 secret' },
  { value: 'number', label: '数字 number' }, { value: 'boolean', label: '开关 boolean' },
  { value: 'select', label: '单选 select' }, { value: 'multi_select', label: '多选 multi_select' },
  { value: 'folder_scope', label: '文件夹范围' }, { value: 'file_path', label: '文件路径' },
  { value: 'url', label: '地址 url' },
];
/** 后端能力清单未就绪时的本地兜底目录（明示，联调后以服务端为准） */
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

const template = ref<string>('connector');
const capabilities = ref<PluginCapabilityDecl[]>(FALLBACK_CAPS);
const capNote = ref('');
const busy = ref(false);
const errors = ref<string[]>([]);
const shareUrl = ref('');
const createdId = ref('');
const importText = ref('');
const shareCode = ref('');
const previewValues = ref<Record<string, any>>({});

interface FieldDraft { key: string; label: string; type: string; group: string; required: boolean; sensitive: boolean; help: string; options_text: string }
const form = reactive({
  name: '', id: '', description: '',
  capabilities: [] as string[], permissions: [] as string[],
  base_url: 'https://api.example.com/v1/items',
  fields: [] as FieldDraft[],
});

const PERM_REASON: Record<string, string> = {
  'data.read': '只读你授权范围内的资料/素材/选题',
  'data.write': '把结果写入你的素材库/选题池，或生成发布草稿',
  'credits.spend': '触发的生成消耗你的积分，调用前明示、失败不扣费',
  'network.fetch': '只访问下面声明的域名，读取你自己的资料',
};
const permissionOptions = computed(() => {
  const seen = new Map<string, { key: string; reason: string }>();
  for (const c of capabilities.value) {
    if (form.capabilities.includes(c.key) && c.permission_key)
      seen.set(c.permission_key, { key: c.permission_key, reason: c.permission_reason ?? PERM_REASON[c.permission_key] ?? c.label });
  }
  if (template.value === 'connector')
    seen.set('network.fetch', { key: 'network.fetch', reason: PERM_REASON['network.fetch'] });
  return [...seen.values()];
});
const basicCount = computed(() => form.fields.filter((f) => f.group !== 'advanced').length);

const manifest = computed<PluginManifestDraft>(() => ({
  manifest_version: 1,
  id: form.id.trim(),
  name: form.name.trim(),
  version: '1.0.0',
  description: form.description.trim(),
  type: template.value,
  category: template.value === 'connector' ? 'knowledge' : 'other',
  capabilities: [...form.capabilities],
  permissions: permissionOptions.value.filter((p) => form.permissions.includes(p.key)),
  config_schema: form.fields.map((f): PluginSetting => ({
    key: f.key.trim(), label: f.label.trim(), type: f.type,
    required: f.required, sensitive: f.sensitive || f.type === 'secret',
    group: f.group, help: f.help.trim() || undefined,
    options: f.options_text ? f.options_text.split(',').map((x) => x.trim()).filter(Boolean).map((v) => ({ label: v, value: v })) : undefined,
  })),
  pricing: { mode: 'free', member_tier: 'none', member_access: 'none', trial_days: 0 },
  entry: { kind: 'declarative' },
  lifecycle: { install: 'enable_only', uninstall: 'keep_or_purge' },
  declarative: {
    system_capabilities: [...form.capabilities],
    ...(template.value === 'connector'
      ? {
          network_domains: [hostOf(form.base_url)].filter(Boolean),
          connector: {
            base_url: form.base_url.trim(),
            auth_type: form.fields.some((f) => f.type === 'secret') ? 'bearer' : 'none',
            auth_config_key: form.fields.find((f) => f.type === 'secret')?.key,
          },
        }
      : { tool: { steps: form.capabilities.map((capability) => ({ capability })) } }),
  },
}));
const hostOf = (url: string) => { try { return new URL(url.trim()).hostname.toLowerCase(); } catch { return ''; } };
const manifestJson = computed(() => JSON.stringify(manifest.value, null, 2));

function applyTemplate(key: string) {
  template.value = key;
  const seed: Record<string, Partial<typeof form>> = {
    connector: { name: '我的 API 连接器', description: '连接我自己的接口，只读我授权的范围。', capabilities: ['knowledge.read'],
      fields: [
        { key: 'api_key', label: 'API Key', type: 'secret', group: 'basic', required: true, sensitive: true, help: '加密保存、掩码回显，调用时由系统注入', options_text: '' },
        { key: 'page_size', label: '每次读取条数', type: 'number', group: 'advanced', required: false, sensitive: false, help: '', options_text: '' },
      ] },
    tool: { name: '我的小工具', description: '把素材处理成我要的样子。', capabilities: ['material.read', 'text.generate'],
      fields: [{ key: 'style', label: '风格', type: 'select', group: 'basic', required: false, sensitive: false, help: '', options_text: '简洁,活泼' }] },
  };
  Object.assign(form, seed[key]);
  form.permissions = permissionOptions.value.map((p) => p.key);
}
function addField() {
  form.fields.push({ key: `field_${form.fields.length + 1}`, label: '', type: 'text', group: form.fields.filter((f) => f.group !== 'advanced').length >= 5 ? 'advanced' : 'basic', required: false, sensitive: false, help: '', options_text: '' });
}

/** 前端人话校验（服务端再校验一遍，不信前端） */
function validateLocal(m: PluginManifestDraft): string[] {
  const out: string[] = [];
  if (!m.name) out.push('插件名称还没填。');
  if (!/^[a-z][a-z0-9_-]*\.[a-z][a-z0-9_-]*$/.test(m.id)) out.push('插件 id 要用「作者.名称」格式，如 zhangsan.my-tool（防撞名、不可冒充官方）。');
  if (['meta', 'yuanyi', 'metadream', 'official'].includes(m.id.split('.')[0] ?? '')) out.push('这个作者段是官方保留名，换一个。');
  if (!m.description) out.push('一句话说明还没填，用户靠它判断装不装。');
  if (!m.capabilities.length) out.push('至少勾一个系统能力，不然插件什么都做不了。');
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
  if (m.type === 'connector' && !/^https:\/\//.test(form.base_url.trim())) out.push('连接器接口地址必须以 https:// 开头（凭证与数据不明文出网）。');
  return out;
}

async function submit() {
  errors.value = validateLocal(manifest.value);
  if (errors.value.length) return;
  busy.value = true;
  try {
    const v = await center.validateDeclarative(manifest.value);
    if (v.message) { errors.value = [v.message]; return; }
    if (!v.ok) { errors.value = v.errors.map((e) => e.message); return; }
    const r = await center.createDeclarative(manifest.value);
    if (!r.ok) { errors.value = [r.message]; return; }
    createdId.value = r.plugin?.id ?? manifest.value.id;
    emit('created', createdId.value);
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
  const m = parseImport(); if (!m) return;
  template.value = ['connector', 'tool'].includes(m.type) ? m.type : 'tool';
  form.name = m.name ?? ''; form.id = m.id ?? ''; form.description = m.description ?? '';
  form.capabilities = m.declarative?.system_capabilities ?? m.capabilities ?? [];
  if (m.declarative?.connector?.base_url) form.base_url = m.declarative.connector.base_url;
  form.permissions = (m.permissions ?? []).map((p: any) => p.key);
  form.fields = (m.config_schema ?? []).map((f: any) => ({
    key: f.key ?? '', label: f.label ?? '', type: f.type ?? 'text', group: f.group ?? 'basic',
    required: !!f.required, sensitive: !!f.sensitive, help: f.help ?? '',
    options_text: (f.options ?? []).map((o: any) => (typeof o === 'string' ? o : o.value)).join(','),
  }));
  errors.value = validateLocal(manifest.value);
}
async function submitImport() {
  const m = parseImport(); if (!m) return;
  errors.value = validateLocal(m);
  if (errors.value.length) return;
  busy.value = true;
  try {
    const r = await center.createDeclarative(m, true);
    if (!r.ok) { errors.value = [r.message]; return; }
    createdId.value = r.plugin?.id ?? m.id;
    emit('created', createdId.value);
  } finally { busy.value = false; }
}
async function submitShareCode() {
  busy.value = true; errors.value = [];
  try {
    const r = await center.importShare(shareCode.value.trim());
    if (!r.ok) { errors.value = [r.message]; return; }
    createdId.value = r.plugin?.id ?? '';
    emit('created', createdId.value);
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

watch(open, async (v) => {
  if (!v) return;
  if (!form.name) applyTemplate('connector');
  const caps = await center.loadCapabilities();
  if (caps?.length) { capabilities.value = caps; capNote.value = ''; }
  else capNote.value = '系统能力清单接口尚未就绪，先按本地目录勾选（联调点）。';
});
</script>
