<template>
  <Button size="sm" :disabled="disabled" @click="openMenu">
    <Upload class="size-3.5" />导出到知识库
  </Button>

  <Dialog v-model="open" title="导出到知识库" :description="`把「${title || '未命名'}」送回你自己的知识库。只在你点下面按钮时导出。`">
    <div v-if="loadError" class="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2.5 text-[12.5px] leading-relaxed text-destructive">
      连接状态读取失败：{{ loadError }}
      <button type="button" class="ml-1 underline" @click="loadConnectors">重试</button>
    </div>
    <SkeletonRows v-else-if="loading" :count="3" />
    <ul v-else class="grid gap-2">
      <li
        v-for="connector in connectors"
        :key="connector.provider"
        class="grid gap-1.5 rounded-lg border border-border bg-background/40 px-3 py-2.5"
      >
        <div class="flex flex-wrap items-center gap-2">
          <strong class="text-[13px] font-medium">{{ KNOWLEDGE_META[connector.provider].name }}</strong>
          <Badge :tone="KNOWLEDGE_STATUS_META[connector.status].tone">
            {{ KNOWLEDGE_STATUS_META[connector.status].label }}
          </Badge>
          <Button
            size="sm"
            variant="primary"
            class="ml-auto"
            :disabled="!canExport(connector) || exporting === connector.provider"
            @click="doExport(connector)"
          >
            <Loader2 v-if="exporting === connector.provider" class="size-3.5 animate-spin" />
            {{ exporting === connector.provider ? '导出中…' : KNOWLEDGE_META[connector.provider].export_label }}
          </Button>
        </div>
        <p v-if="!canExport(connector)" class="text-[11.5px] leading-relaxed text-muted-foreground">
          {{ exportBlockedReason(connector) }}
          <button type="button" class="underline" @click="goConnect(connector.provider)">去插件中心配置</button>
        </p>
        <p v-if="receipts[connector.provider]" class="break-all text-[12px] leading-relaxed text-success">
          已导出{{ receipts[connector.provider]?.path ? `：${receipts[connector.provider]?.path}` : '' }}
          <a
            v-if="receipts[connector.provider]?.url"
            :href="receipts[connector.provider]?.url"
            target="_blank"
            rel="noopener noreferrer"
            class="ml-1 inline-flex items-center gap-0.5 underline"
          >打开<ExternalLink class="size-3" /></a>
        </p>
        <p v-if="errors[connector.provider]" class="text-[12px] leading-relaxed text-destructive">
          导出失败：{{ errors[connector.provider] }}
        </p>
      </li>
    </ul>
  </Dialog>
</template>

<script setup lang="ts">
/**
 * 「导出到知识库」菜单：素材/成稿/记录处共用。
 * 打开时才读连接状态；未连接或未授权回写时诚实禁用并引导去插件中心对应插件配置，不假装能导。
 * 正文由调用方给（content_markdown 直给，或 resolve_content 惰性拼装，如列表缺正文要拉详情）。
 */
import { ExternalLink, Loader2, Upload } from 'lucide-vue-next';
import {
  KNOWLEDGE_META,
  KNOWLEDGE_PLUGIN_IDS,
  KNOWLEDGE_STATUS_META,
  type KnowledgeConnector,
  type KnowledgeExportReceipt,
  type KnowledgeProvider,
} from '~/composables/useKnowledge';

const props = withDefaults(
  defineProps<{
    title: string;
    content_markdown?: string;
    source_id?: string;
    disabled?: boolean;
    resolve_content?: () => Promise<string>;
  }>(),
  { content_markdown: '', disabled: false },
);

const knowledge = useKnowledgeApi();
const open = ref(false);
const loading = ref(false);
const loadError = ref('');
const connectors = ref<KnowledgeConnector[]>([]);
const exporting = ref<KnowledgeProvider | ''>('');
const receipts = reactive<Partial<Record<KnowledgeProvider, KnowledgeExportReceipt>>>({});
const errors = reactive<Partial<Record<KnowledgeProvider, string>>>({});
let resolvedContent = '';

const canExport = (c: KnowledgeConnector) => c.status === 'ready' && c.permissions.write;
const exportBlockedReason = (c: KnowledgeConnector) => {
  if (c.status === 'disabled') return '还没开启连接。';
  if (c.status === 'not_configured') return c.status_message || '还没配置完。';
  if (c.status === 'error') return c.status_message || '连接异常，先去看看原因。';
  if (!c.permissions.write) return '已连接，但还没授权回写导出。';
  return '';
};

const loadConnectors = async () => {
  loading.value = true;
  loadError.value = '';
  try {
    connectors.value = await knowledge.listConnectors();
  } catch (e: any) {
    connectors.value = [];
    loadError.value = e?.message ?? '接口未就绪，请稍后重试';
  } finally {
    loading.value = false;
  }
};

const openMenu = () => {
  open.value = true;
  void loadConnectors();
};

const goConnect = (provider: KnowledgeProvider) => {
  open.value = false;
  void navigateTo(`/plugins/${KNOWLEDGE_PLUGIN_IDS[provider]}`);
};

const doExport = async (connector: KnowledgeConnector) => {
  if (exporting.value) return;
  exporting.value = connector.provider;
  errors[connector.provider] = '';
  try {
    if (!resolvedContent) {
      resolvedContent = (props.content_markdown || (props.resolve_content ? await props.resolve_content() : '')).trim();
    }
    if (!resolvedContent) throw new Error('这条还没有可导出的正文');
    const workspace = await ensureWorkspace();
    if (!workspace?.id) throw new Error('还没有可用的工作台，请刷新后重试');
    const receipt = await knowledge.exportItem(connector.provider, {
      workspace_id: workspace.id,
      ...(props.source_id ? { source_id: props.source_id } : {}),
      title: props.title || '未命名',
      content_markdown: resolvedContent,
    });
    receipts[connector.provider] = { ...receipt, provider: receipt?.provider ?? connector.provider };
    notify(`已${KNOWLEDGE_META[connector.provider].export_label}`);
  } catch (e: any) {
    errors[connector.provider] = e?.message ?? '请稍后重试';
  } finally {
    exporting.value = '';
  }
};
</script>
