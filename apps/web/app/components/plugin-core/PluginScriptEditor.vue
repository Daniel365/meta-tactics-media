<template>
  <div class="grid gap-3" data-script-editor>
    <div class="grid gap-3 sm:grid-cols-2">
      <Label label="插件名称 *">
        <Input v-model="form.name" size="sm" placeholder="如：标题批量润色" />
      </Label>
      <Label label="插件 id *（作者.名称）">
        <Input v-model="form.id" size="sm" class="font-mono text-[12.5px]" placeholder="如：zhangsan.title-polish" :disabled="!!editingId" />
      </Label>
    </div>
    <Label label="一句话说明 *">
      <Input v-model="form.description" size="sm" placeholder="它能帮你做什么，说人话（市场卡只露这一句）" />
    </Label>
    <div class="grid gap-3 sm:grid-cols-3">
      <Label label="分类">
        <Select v-model="form.category">
          <option value="tool">工具</option>
          <option value="knowledge">知识连接</option>
          <option value="publish">发布</option>
          <option value="collect">采集</option>
          <option value="other">其他</option>
        </Select>
      </Label>
      <Label label="版本">
        <Input v-model="form.version" size="sm" class="font-mono text-[12.5px]" placeholder="1.0.0" />
      </Label>
      <Label label="入口函数">
        <Input v-model="form.entry" size="sm" class="font-mono text-[12.5px]" placeholder="main" />
      </Label>
    </div>

    <div class="grid gap-1.5">
      <p class="text-[12px] font-medium text-muted-foreground">
        脚本代码（服务端沙箱运行，原文加密存储、不回传前端）
      </p>
      <p
        v-if="codeNotReturned"
        class="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[12px] leading-relaxed text-amber-700 dark:text-amber-400"
        data-code-not-returned
      >
        脚本原文不回传前端（定版）：编辑已有脚本时代码框为空是正常的，不是丢了。
        保存修改前请重新粘贴完整代码，保存会以这次粘贴的为准覆盖旧版；只改名称/说明也要带上完整代码。
      </p>
      <Textarea
        v-model="form.code"
        :rows="14"
        class="font-mono text-[12px] leading-relaxed"
        placeholder="// 入口函数接收输入，返回结果；只能用声明过的能力&#10;async function main(input, ctx) {&#10;  return { text: input.text };&#10;}"
        aria-label="脚本代码"
      />
    </div>

    <div class="grid gap-2">
      <p class="text-[12px] font-medium text-muted-foreground">权限声明（逐项，审核与运行时双查一致性；未声明的能力调用会被拒绝）</p>
      <div class="flex flex-wrap gap-1.5">
        <button
          v-for="p in permissionOptions"
          :key="p.key"
          type="button"
          class="rounded-full border px-2.5 py-1 text-[12px] transition-colors"
          :class="form.permissions.includes(p.key) ? 'border-primary bg-primary/10 font-medium text-primary' : 'border-border text-muted-foreground hover:bg-secondary'"
          @click="togglePermission(p.key)"
        >
          {{ p.label }}
        </button>
      </div>
      <Label label="联网域名白名单（逗号分隔，默认无网络）">
        <Input v-model="form.network_domains" size="sm" class="font-mono text-[12.5px]" placeholder="api.example.com" />
      </Label>
      <p class="rounded-lg border border-border bg-secondary/50 px-3 py-2 text-[12px] leading-relaxed text-muted-foreground">
        沙箱限额明示：网络仅限上面声明的域名（服务端出口校验，防内网地址）；文件只碰用户勾选范围；
        数据按 owner 隔离；单次运行有 CPU/内存/时长与并发上限，积分消耗有单次上限、调用前明示、失败不扣费。
        脚本内不要写死密钥，上架审核会扫描疑似密钥。
      </p>
    </div>

    <div class="grid gap-2 rounded-lg border border-border p-3">
      <p class="text-[13px] font-medium">沙箱调试</p>
      <Label label="调试输入（JSON 或纯文本）">
        <Textarea v-model="debugInput" :rows="3" class="font-mono text-[12px]" placeholder='{"text":"示例标题"}' />
      </Label>
      <div class="flex flex-wrap gap-2">
        <Button size="sm" :disabled="busy || !editingId" @click="runDebug">
          {{ debugging ? '调试运行中…' : '在沙箱里试跑' }}
        </Button>
        <span v-if="!editingId" class="self-center text-[12px] text-muted-foreground">先保存脚本，再试跑调试。</span>
      </div>
      <div v-if="debugLogs.length || debugMessage" class="grid gap-1 rounded-lg bg-secondary/60 px-3 py-2 font-mono text-[11.5px] leading-relaxed">
        <p class="font-sans text-[12px] font-medium text-muted-foreground">调试日志记录</p>
        <p v-for="(line, i) in debugLogs" :key="i" class="whitespace-pre-wrap break-words">{{ line }}</p>
        <p v-if="debugResult !== undefined" class="whitespace-pre-wrap break-words">结果：{{ formatResult(debugResult) }}</p>
        <p v-if="debugMessage" class="font-sans text-[12px] text-destructive">{{ debugMessage }}</p>
      </div>
    </div>

    <p v-if="error" class="text-[12.5px] text-destructive">{{ error }}</p>
    <div class="flex flex-wrap gap-2">
      <Button size="sm" variant="primary" :disabled="busy" @click="save">
        {{ busy ? '保存中…' : editingId ? '保存修改（自用）' : '创建脚本插件（自用）' }}
      </Button>
      <span class="self-center text-[12px] text-muted-foreground">自用不审核、只对你可见；上市场在下方提交审核。</span>
    </div>
  </div>
</template>

<script setup lang="ts">
/**
 * 自制 L2 脚本插件编辑器（§6.1/§6.2/§12.4）：代码编辑区、权限声明、
 * 沙箱限额明示、调试日志记录区。保存/调试走作者接口，接口未就绪明示不假成功。
 */
import type { PluginAuthorPlugin } from '~/types/plugin';

const props = defineProps<{ editing?: PluginAuthorPlugin | null }>();
const emit = defineEmits<{ saved: [string] }>();
const market = usePluginMarket();

const permissionOptions = [
  { key: 'data.read', label: '读取授权资料', reason: '只读用户授权范围内的资料' },
  { key: 'data.write', label: '写入素材/选题', reason: '把结果写入用户的素材库或选题池' },
  { key: 'network.request', label: '访问声明域名', reason: '仅访问白名单域名，服务端出口校验' },
  { key: 'credits.spend', label: '消耗生成积分', reason: '调用前明示单价与上限，失败不扣费' },
  { key: 'notify.send', label: '发送站内通知', reason: '给用户发站内通知' },
];

const form = reactive({
  name: '',
  id: '',
  description: '',
  category: 'tool',
  version: '1.0.0',
  entry: 'main',
  code: '',
  permissions: [] as string[],
  network_domains: '',
});
const busy = ref(false);
const debugging = ref(false);
const error = ref('');
const debugInput = ref('');
const debugLogs = ref<string[]>([]);
const debugResult = ref<any>(undefined);
const debugMessage = ref('');
const editingId = computed(() => props.editing?.plugin_id ?? null);
/** 后端定版不回传脚本原文：编辑态 code 为空需重粘，前端明示不装丢数据 */
const codeNotReturned = ref(false);

watch(
  () => props.editing,
  (item) => {
    debugLogs.value = [];
    debugResult.value = undefined;
    debugMessage.value = '';
    error.value = '';
    codeNotReturned.value = !!item && !item.script?.code;
    if (!item) {
      Object.assign(form, {
        name: '', id: '', description: '', category: 'tool', version: '1.0.0',
        entry: 'main', code: '', permissions: [], network_domains: '',
      });
      return;
    }
    const m: any = item.manifest ?? {};
    form.name = item.name ?? m.name ?? '';
    form.id = item.plugin_id;
    form.description = m.description ?? '';
    form.category = m.category ?? 'tool';
    form.version = item.version ?? m.version ?? '1.0.0';
    form.entry = item.script?.entry ?? m.entry?.handler ?? 'main';
    form.code = item.script?.code ?? '';
    form.permissions = (m.permissions ?? []).map((p: any) => p.key).filter(Boolean);
    form.network_domains = (item.sandbox_limits?.network_domains ?? m.sandbox?.network_domains ?? []).join(', ');
  },
  { immediate: true },
);

const togglePermission = (key: string) => {
  form.permissions = form.permissions.includes(key)
    ? form.permissions.filter((k) => k !== key)
    : [...form.permissions, key];
};

const validate = () => {
  if (!form.name.trim()) return '插件名称还没填。';
  if (!/^[a-z][a-z0-9-]*\.[a-z0-9-]+$/.test(form.id.trim()))
    return '插件 id 要用「作者.名称」格式，如 zhangsan.title-polish（内置名保留不可抢注）。';
  if (!form.description.trim()) return '一句话说明还没填，用户靠它判断装不装。';
  if (!form.code.trim())
    return codeNotReturned.value
      ? '脚本原文不回传前端：请重新粘贴完整代码再保存，保存会覆盖旧版。'
      : '脚本代码还是空的。';
  if (form.permissions.includes('network.request') && !form.network_domains.trim())
    return '勾了联网权限就要声明域名白名单，默认无网络。';
  return '';
};

const manifest = () => ({
  manifest_version: 1,
  id: form.id.trim(),
  name: form.name.trim(),
  version: form.version.trim() || '1.0.0',
  description: form.description.trim(),
  type: 'tool',
  category: form.category,
  capabilities: [],
  permissions: permissionOptions
    .filter((p) => form.permissions.includes(p.key))
    .map((p) => ({ key: p.key, reason: p.reason })),
  config_schema: [],
  pricing: { mode: 'free', member_tier: 'none', member_access: 'none' },
  entry: { kind: 'script', handler: form.entry.trim() || 'main' },
  sandbox: {
    network_domains: form.network_domains.split(',').map((s) => s.trim()).filter(Boolean),
  },
  lifecycle: { install: 'confirm_permissions', uninstall: 'keep_or_purge' },
});

const save = async () => {
  error.value = validate();
  if (error.value || busy.value) return;
  busy.value = true;
  try {
    const r = await market.saveScript(editingId.value, manifest(), {
      language: 'javascript',
      code: form.code,
      entry: form.entry.trim() || 'main',
    });
    if (r.ok) emit('saved', form.id.trim());
    else error.value = r.message;
  } finally {
    busy.value = false;
  }
};

const runDebug = async () => {
  if (!editingId.value || debugging.value) return;
  debugging.value = true;
  debugMessage.value = '';
  try {
    const r = await market.debugScript(editingId.value, debugInput.value);
    debugLogs.value = r.logs;
    debugResult.value = r.result;
    debugMessage.value = r.message;
    if (!r.logs.length && !r.message) debugLogs.value = ['沙箱运行完成，无日志输出。'];
  } finally {
    debugging.value = false;
  }
};
const formatResult = (v: any) => (typeof v === 'string' ? v : JSON.stringify(v, null, 2));
</script>
