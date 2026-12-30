<template>
  <div class="page-stack text-[14px]">
    <PageHeader
      eyebrow="知识库连接"
      title="连接你的大脑"
      description="ima、Obsidian、飞书是你已经沉淀多年的知识。梦媒不做第四个知识库，只连接、理解、加工、回流：默认关闭，按方开启，按范围授权，不连现有功能一个不少。"
    >
      <template #actions>
        <Button size="sm" :disabled="loading" @click="loadConnectors">
          <Loader2 v-if="loading" class="size-3.5 animate-spin" />
          <RefreshCw v-else class="size-3.5" />重新检测连接
        </Button>
      </template>
    </PageHeader>

    <div
      v-if="loadError"
      class="rounded-lg border border-destructive/30 bg-destructive/10 px-3.5 py-3 text-[13px] leading-relaxed text-destructive"
    >
      连接状态读取失败：{{ loadError }}。下面三张卡按未开启显示，不会假装已连接。
      <button type="button" class="ml-1 underline" @click="loadConnectors">重试</button>
    </div>
    <SkeletonRows v-else-if="loading && !loadedOnce" :count="3" />

    <template v-else>
      <p class="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px] leading-relaxed text-muted-foreground">
        <ShieldCheck class="size-4 shrink-0 text-primary" />
        <span>只读检索、导入、回写分开授权；管理端看不到你的连接与内容，不拿你的知识训练模型。开启前每一方都会把读什么、存哪、谁能看、怎么删一屏说清。</span>
      </p>

      <!-- 三卡 -->
      <div class="grid items-start gap-4 md:grid-cols-2 xl:grid-cols-3">
        <Panel
          v-for="provider in KNOWLEDGE_PROVIDERS"
          :key="provider"
          class="bg-card/80 backdrop-blur"
          :title="KNOWLEDGE_META[provider].name"
          :description="KNOWLEDGE_META[provider].description"
        >
          <template #actions>
            <Badge :tone="KNOWLEDGE_STATUS_META[server[provider].status].tone">
              {{ KNOWLEDGE_STATUS_META[server[provider].status].label }}
            </Badge>
          </template>

          <div class="grid gap-4">
            <!-- 状态行 -->
            <div
              :class="cn(
                'flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border px-3 py-2 text-[12.5px] leading-relaxed',
                server[provider].status === 'ready'
                  ? 'border-success/30 bg-success/10 text-success'
                  : server[provider].status === 'error'
                    ? 'border-destructive/30 bg-destructive/10 text-destructive'
                    : 'border-border bg-secondary/50 text-muted-foreground',
              )"
            >
              <component :is="providerIcon(provider)" class="size-4 shrink-0" />
              <span class="font-medium">{{ KNOWLEDGE_META[provider].tagline }}</span>
              <span v-if="server[provider].status_message" class="min-w-0 break-words">{{ server[provider].status_message }}</span>
              <span v-else-if="server[provider].status === 'disabled'" class="min-w-0">默认关闭，开启前先看清授权范围。</span>
              <span v-else-if="server[provider].status === 'not_configured'" class="min-w-0">已开启，还差配置，填完保存即可。</span>
              <span v-else-if="server[provider].status === 'ready'" class="min-w-0">可以按已授权的范围使用。</span>
            </div>

            <!-- 启用开关 -->
            <div class="flex items-center justify-between gap-3">
              <span class="grid gap-0.5">
                <span class="text-[13px] font-medium">启用连接</span>
                <span class="text-[11.5px] leading-relaxed text-muted-foreground">
                  {{ drafts[provider].enabled ? '关掉只是暂停，配置保留；彻底删除用下方断开连接。' : '开启前会先说清读什么、存哪、谁能看、怎么删。' }}
                </span>
              </span>
              <Switch
                :model-value="drafts[provider].enabled"
                :disabled="saving === provider"
                :label="`${drafts[provider].enabled ? '关闭' : '开启'} ${KNOWLEDGE_META[provider].name} 连接`"
                @update:model-value="(v: boolean) => onToggleEnabled(provider, v)"
              />
            </div>

            <!-- 分级授权 -->
            <div class="grid gap-2 rounded-lg border border-border/70 bg-background/40 p-3">
              <p class="text-[12px] font-medium text-muted-foreground">分级授权（保存后生效）</p>
              <div v-for="perm in PERMISSIONS" :key="perm.key" class="flex items-center justify-between gap-3">
                <span class="grid gap-0.5">
                  <span class="text-[12.5px]">{{ perm.label }}</span>
                  <span class="text-[11px] leading-relaxed text-muted-foreground">{{ perm.hint }}</span>
                </span>
                <Switch
                  size="sm"
                  :model-value="drafts[provider].permissions[perm.key]"
                  :label="`${KNOWLEDGE_META[provider].name} ${perm.label}`"
                  @update:model-value="(v: boolean) => (drafts[provider].permissions[perm.key] = v)"
                />
              </div>
            </div>

            <!-- ima 配置 -->
            <div v-if="provider === 'ima'" class="grid gap-2.5">
              <p class="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[12px] leading-relaxed text-amber-700 dark:text-amber-400">
                这把钥匙能读写你整个 ima，权限接近账号级。只填你自己的，梦媒加密存储、脱敏回显、不进聊天与日志。
              </p>
              <label class="grid gap-1">
                <span class="text-[12px] text-muted-foreground">Client ID</span>
                <Input v-model="drafts.ima.client_id" size="sm" placeholder="在 ima 开放接口页生成后粘贴" autocomplete="off" />
              </label>
              <label class="grid gap-1">
                <span class="text-[12px] text-muted-foreground">API Key</span>
                <PasswordInput
                  v-model="drafts.ima.api_key"
                  size="sm"
                  autocomplete="off"
                  :placeholder="imaSavedKeyHint ? `已保存 ${imaSavedKeyHint}，留空不改` : '在 ima 开放接口页生成后粘贴'"
                />
                <span v-if="imaSavedKeyHint" class="text-[11px] text-muted-foreground">已保存的钥匙只脱敏显示；填新值保存即替换。</span>
              </label>
              <a
                href="https://ima.qq.com/agent-interface"
                target="_blank"
                rel="noopener noreferrer"
                class="inline-flex w-fit items-center gap-1 text-[12px] text-primary underline-offset-4 hover:underline"
              >去 ima 开放接口页生成 Client ID 与 API Key<ExternalLink class="size-3" /></a>
              <label class="grid gap-1">
                <span class="text-[12px] text-muted-foreground">目标知识库（可选）</span>
                <Input v-model="drafts.ima.target_knowledge_base_id" size="sm" placeholder="回存 ima 时进这个库，留空存为笔记" autocomplete="off" />
                <span class="text-[11px] leading-relaxed text-muted-foreground">ima 没有建库接口：想回存进知识库，先在 ima 客户端建好库（比如「元弈梦媒」），再把库 id 填这里。</span>
              </label>
            </div>

            <!-- Obsidian 配置 -->
            <div v-else-if="provider === 'obsidian'" class="grid gap-2.5">
              <label class="grid gap-1">
                <span class="text-[12px] text-muted-foreground">Vault 路径</span>
                <Input v-model="drafts.obsidian.vault_path" size="sm" placeholder="你电脑上 Obsidian vault 的文件夹路径" autocomplete="off" />
                <span class="text-[11px] leading-relaxed text-muted-foreground">原文不出你的电脑；梦媒只经本机桥接读写你指定的范围。</span>
              </label>
              <div v-if="detectedVaults.length > 1" class="flex flex-wrap items-center gap-1.5">
                <span class="text-[11.5px] text-muted-foreground">检测到的 vault：</span>
                <button
                  v-for="vault in detectedVaults"
                  :key="vault.path"
                  type="button"
                  :class="cn(
                    'max-w-full truncate rounded-full border px-2.5 py-1 text-[11.5px] transition-colors',
                    drafts.obsidian.vault_path === vault.path
                      ? 'border-primary/40 bg-primary/10 font-medium text-primary'
                      : 'border-border text-muted-foreground hover:bg-secondary hover:text-foreground',
                  )"
                  :title="vault.path"
                  @click="pickVault(vault.path)"
                >{{ vault.name || vault.path }}</button>
              </div>
              <p v-else-if="detectedVaults.length === 1" class="text-[11.5px] leading-relaxed text-muted-foreground">
                已检测到你打开中的 vault 并默认填好，可手改；读范围仍要你亲手勾选，不会全库扫描。
              </p>

              <div class="grid gap-1.5">
                <div class="flex flex-wrap items-center gap-2">
                  <span class="text-[12px] text-muted-foreground">可读范围（勾选才读，无全库默认）</span>
                  <Button size="sm" class="ml-auto" :disabled="loadingFolders || !drafts.obsidian.vault_path.trim()" @click="loadFolders">
                    <Loader2 v-if="loadingFolders" class="size-3.5 animate-spin" />
                    {{ loadingFolders ? '读取中…' : '读取文件夹' }}
                  </Button>
                </div>
                <p v-if="foldersError" class="text-[12px] leading-relaxed text-destructive">{{ foldersError }}</p>
                <ul v-if="folderOptions.length" class="grid max-h-44 gap-1 overflow-auto rounded-lg border border-border/70 bg-background/40 p-2">
                  <li v-for="folder in folderOptions" :key="folder">
                    <label class="flex cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 text-[12.5px] hover:bg-secondary">
                      <input
                        type="checkbox"
                        class="size-3.5 shrink-0 accent-primary"
                        :checked="drafts.obsidian.read_folders.includes(folder)"
                        @change="toggleReadFolder(folder)"
                      />
                      <span class="min-w-0 break-all">{{ folder }}</span>
                    </label>
                  </li>
                </ul>
                <p v-else class="text-[11.5px] leading-relaxed text-muted-foreground">
                  先点「读取文件夹」列出 vault 里的文件夹，再勾选允许梦媒读的范围；一个不勾就不读。
                </p>
                <div v-if="drafts.obsidian.read_folders.length" class="flex flex-wrap gap-1">
                  <Badge v-for="folder in drafts.obsidian.read_folders" :key="folder" tone="outline" class="max-w-full">
                    <span class="truncate">{{ folder }}</span>
                  </Badge>
                </div>
                <div class="flex gap-1.5">
                  <Input v-model="manualFolder" size="sm" class="min-w-0 flex-1" placeholder="也可以手动加一个文件夹名" autocomplete="off" @keydown.enter="addManualFolder" />
                  <Button size="sm" :disabled="!manualFolder.trim()" @click="addManualFolder">加入范围</Button>
                </div>
              </div>

              <label class="grid gap-1">
                <span class="text-[12px] text-muted-foreground">导出文件夹</span>
                <Input v-model="drafts.obsidian.export_folder" size="sm" placeholder="元弈梦媒（vault 内的相对路径）" autocomplete="off" />
                <span class="text-[11px] leading-relaxed text-muted-foreground">梦媒只往这个文件夹里写，不覆盖你手写的笔记。</span>
              </label>
            </div>

            <!-- 飞书配置 -->
            <div v-else class="grid gap-2.5">
              <p class="rounded-lg border border-border bg-secondary/50 px-3 py-2 text-[12px] leading-relaxed text-muted-foreground">
                用你自己的飞书身份：授权留在你电脑上，token 不经梦媒；发出的文档就是你本人发的。还没授权时状态会如实显示异常与原因。
              </p>
              <label class="grid gap-1">
                <span class="text-[12px] text-muted-foreground">目标文件夹（可选）</span>
                <Input v-model="drafts.feishu.target_folder_token" size="sm" placeholder="留空发到你的飞书根目录" autocomplete="off" />
                <span class="text-[11px] leading-relaxed text-muted-foreground">填飞书文件夹的 token，成稿就建在那个文件夹里。</span>
              </label>
            </div>

            <!-- 保存 / 断开 -->
            <div class="flex flex-wrap items-center gap-2">
              <Button size="sm" variant="primary" :disabled="saving === provider" @click="saveConnector(provider)">
                <Loader2 v-if="saving === provider" class="size-3.5 animate-spin" />
                {{ saving === provider ? '保存中…' : '保存配置' }}
              </Button>
              <Button
                v-if="server[provider].enabled || server[provider].status !== 'disabled' || server[provider].updated_at"
                size="sm"
                variant="destructive"
                class="ml-auto"
                :disabled="disconnecting === provider"
                @click="askDisconnect(provider)"
              >断开连接</Button>
            </div>
            <p v-if="disconnectResult[provider]" class="rounded-lg border border-border bg-secondary/50 px-3 py-2 text-[12px] leading-relaxed text-muted-foreground">
              {{ disconnectResult[provider] }}
            </p>

            <!-- 搜索与导入 -->
            <div class="grid gap-2 border-t border-border/70 pt-3.5">
              <p class="text-[12px] font-medium text-muted-foreground">搜索与导入</p>
              <div class="flex gap-1.5">
                <SearchBox
                  v-model="searchQuery[provider]"
                  size="sm"
                  class="min-w-0 flex-1"
                  :placeholder="`搜你的 ${KNOWLEDGE_META[provider].name}…`"
                  :aria-label="`搜索 ${KNOWLEDGE_META[provider].name}`"
                  @submit="doSearch(provider)"
                />
                <Button
                  size="sm"
                  :disabled="!canSearch(provider) || searching === provider || !searchQuery[provider].trim()"
                  @click="doSearch(provider)"
                >
                  <Loader2 v-if="searching === provider" class="size-3.5 animate-spin" />
                  {{ searching === provider ? '搜索中…' : '搜索' }}
                </Button>
              </div>
              <p v-if="!canSearch(provider)" class="text-[11.5px] leading-relaxed text-muted-foreground">
                {{ searchBlockedReason(provider) }}
              </p>
              <p v-else-if="searchError[provider]" class="text-[12px] leading-relaxed text-destructive">
                搜索失败：{{ searchError[provider] }}
              </p>
              <p
                v-else-if="searched[provider] && !searchItems[provider].length"
                class="rounded-lg border border-dashed border-border px-3 py-3 text-center text-[12px] leading-relaxed text-muted-foreground"
              >没有搜到相关内容。换个关键词，或确认要找的资料在已授权范围内。</p>
              <ul v-else-if="searchItems[provider].length" class="grid gap-1.5">
                <li
                  v-for="item in searchItems[provider]"
                  :key="item.external_id"
                  class="grid gap-1.5 rounded-lg border border-border bg-background/40 px-3 py-2.5"
                >
                  <div class="flex items-start gap-2">
                    <strong class="min-w-0 flex-1 break-words text-[13px] font-medium leading-snug">{{ item.title || '未命名' }}</strong>
                    <a
                      v-if="item.source_url"
                      :href="item.source_url"
                      target="_blank"
                      rel="noopener noreferrer"
                      class="inline-flex shrink-0 items-center gap-0.5 text-[11.5px] text-primary underline-offset-4 hover:underline"
                    >原文<ExternalLink class="size-3" /></a>
                  </div>
                  <p v-if="item.excerpt" class="line-clamp-3 break-words text-[12px] leading-relaxed text-muted-foreground">{{ item.excerpt }}</p>
                  <p class="text-[11px] text-muted-foreground">
                    来源 {{ KNOWLEDGE_META[provider].name }}<template v-if="item.updated_at"> · {{ formatTime(item.updated_at) }}</template>
                  </p>
                  <div class="flex flex-wrap items-center gap-1.5">
                    <Button
                      size="sm"
                      :disabled="!server[provider].permissions.import || importingKey === importKey(provider, item, false) || Boolean(imported[importKey(provider, item, false)])"
                      @click="doImport(provider, item, false)"
                    >
                      <Loader2 v-if="importingKey === importKey(provider, item, false)" class="size-3.5 animate-spin" />
                      {{ imported[importKey(provider, item, false)] ? '已加入选题池' : importingKey === importKey(provider, item, false) ? '加入中…' : '加入选题池' }}
                    </Button>
                    <Button
                      size="sm"
                      :disabled="!server[provider].permissions.import || importingKey === importKey(provider, item, true) || Boolean(imported[importKey(provider, item, true)])"
                      @click="doImport(provider, item, true)"
                    >
                      <Loader2 v-if="importingKey === importKey(provider, item, true)" class="size-3.5 animate-spin" />
                      {{ imported[importKey(provider, item, true)] ? '已加入素材库' : importingKey === importKey(provider, item, true) ? '加入中…' : '加入素材库' }}
                    </Button>
                    <button
                      v-if="imported[importKey(provider, item, false)]"
                      type="button"
                      class="text-[11.5px] text-primary underline-offset-4 hover:underline"
                      @click="navigateTo('/sources')"
                    >去选题池看</button>
                    <button
                      v-if="imported[importKey(provider, item, true)]"
                      type="button"
                      class="text-[11.5px] text-primary underline-offset-4 hover:underline"
                      @click="navigateTo('/library')"
                    >去素材库看</button>
                  </div>
                  <p v-if="!server[provider].permissions.import" class="text-[11px] leading-relaxed text-muted-foreground">
                    还没授权导入：打开上方「导入」并保存后，才能加入选题池或素材库。
                  </p>
                </li>
              </ul>
            </div>
          </div>
        </Panel>
      </div>

      <!-- 测试导出 -->
      <Panel
        class="bg-card/80 backdrop-blur"
        title="导出测试"
        description="写一段标题和 Markdown，送回你的知识库验证回写链路。成稿与生成记录处也有「导出到知识库」，日常导出不用回这里。"
      >
        <div class="grid gap-3">
          <label class="grid gap-1">
            <span class="text-[12px] text-muted-foreground">标题</span>
            <Input v-model="exportTitle" size="sm" placeholder="比如：元弈梦媒连接测试" />
          </label>
          <label class="grid gap-1">
            <span class="text-[12px] text-muted-foreground">正文（Markdown）</span>
            <Textarea v-model="exportContent" placeholder="写点什么，导出去看看格式对不对…" :rows="5" />
          </label>
          <div class="flex flex-wrap items-center gap-2">
            <Button
              v-for="provider in KNOWLEDGE_PROVIDERS"
              :key="provider"
              size="sm"
              :variant="canExport(provider) ? 'primary' : 'default'"
              :disabled="!canExport(provider) || exporting === provider || !exportTitle.trim() || !exportContent.trim()"
              @click="doExport(provider)"
            >
              <Loader2 v-if="exporting === provider" class="size-3.5 animate-spin" />
              {{ exporting === provider ? '导出中…' : KNOWLEDGE_META[provider].export_label }}
            </Button>
            <span class="text-[11.5px] leading-relaxed text-muted-foreground">{{ exportHint }}</span>
          </div>
          <ul v-if="exportReceipts.length" class="grid gap-1.5">
            <li
              v-for="(receipt, index) in exportReceipts"
              :key="index"
              class="break-all rounded-lg border border-success/30 bg-success/10 px-3 py-2 text-[12.5px] leading-relaxed text-success"
            >
              已{{ KNOWLEDGE_META[receipt.provider].export_label }}
              <template v-if="receipt.path">：{{ receipt.path }}</template>
              <a
                v-if="receipt.url"
                :href="receipt.url"
                target="_blank"
                rel="noopener noreferrer"
                class="ml-1 inline-flex items-center gap-0.5 underline"
              >打开<ExternalLink class="size-3" /></a>
            </li>
          </ul>
          <p v-if="exportError" class="text-[12.5px] leading-relaxed text-destructive">导出失败：{{ exportError }}</p>
        </div>
      </Panel>
    </template>

    <!-- 开启前信任四问 -->
    <Dialog
      v-model="trustOpen"
      :title="trustTarget ? `开启 ${KNOWLEDGE_META[trustTarget].name} 连接前，先说清四件事` : ''"
      description="确认后才启用。任何一层都可以停下、收回，系统降级回不懂但能用，不绑架。"
    >
      <dl v-if="trustTarget" class="grid gap-3 text-[13px] leading-relaxed">
        <div class="grid gap-0.5">
          <dt class="font-medium">读什么范围</dt>
          <dd class="text-muted-foreground">{{ KNOWLEDGE_META[trustTarget].trust.read_scope }}</dd>
        </div>
        <div class="grid gap-0.5">
          <dt class="font-medium">存到哪里</dt>
          <dd class="text-muted-foreground">{{ KNOWLEDGE_META[trustTarget].trust.stored_where }}</dd>
        </div>
        <div class="grid gap-0.5">
          <dt class="font-medium">谁能看</dt>
          <dd class="text-muted-foreground">{{ KNOWLEDGE_META[trustTarget].trust.who_can_see }}</dd>
        </div>
        <div class="grid gap-0.5">
          <dt class="font-medium">怎么断开删除</dt>
          <dd class="text-muted-foreground">{{ KNOWLEDGE_META[trustTarget].trust.how_to_disconnect }}</dd>
        </div>
        <p class="rounded-lg border border-border bg-secondary/50 px-3 py-2 text-[12px] leading-relaxed text-muted-foreground">
          默认只开只读检索；导入与回写要在卡片上单独打开。配置还没填完时，开启后状态会显示未配置，填完保存即可。
        </p>
      </dl>
      <template #footer>
        <Button size="sm" :disabled="Boolean(trustTarget && saving === trustTarget)" @click="trustOpen = false">再想想</Button>
        <Button size="sm" variant="primary" :disabled="Boolean(trustTarget && saving === trustTarget)" @click="confirmEnable">
          <Loader2 v-if="trustTarget && saving === trustTarget" class="size-3.5 animate-spin" />
          {{ trustTarget && saving === trustTarget ? '开启中…' : '我清楚了，开启连接' }}
        </Button>
      </template>
    </Dialog>

    <!-- 断开确认 -->
    <Dialog
      v-model="disconnectOpen"
      :title="disconnectTarget ? `断开 ${KNOWLEDGE_META[disconnectTarget].name} 连接？` : ''"
      description="会删除这一方的配置、凭证与索引，删除结果会在卡片上明示。素材库里你亲手加入的条目保留，并标注来源已断开；对方库里的原文一个不动。"
    >
      <template #footer>
        <Button size="sm" :disabled="Boolean(disconnectTarget && disconnecting === disconnectTarget)" @click="disconnectOpen = false">取消</Button>
        <Button size="sm" variant="destructive" :disabled="Boolean(disconnectTarget && disconnecting === disconnectTarget)" @click="confirmDisconnect">
          <Loader2 v-if="disconnectTarget && disconnecting === disconnectTarget" class="size-3.5 animate-spin" />
          {{ disconnectTarget && disconnecting === disconnectTarget ? '断开中…' : '确认断开并删除' }}
        </Button>
      </template>
    </Dialog>
  </div>
</template>

<script setup lang="ts">
/**
 * 知识库连接中心（用户端）：ima / Obsidian / 飞书三卡。
 * 默认关闭、开启前信任四问一屏说清、确认后才启用；分级授权分开开关；
 * 搜索结果挑中才导入（选题池/素材库）；导出回执明示链接/路径；断开删配置与索引、素材保留。
 * 接口未就绪时诚实报错、三卡按未开启渲染，不白屏不假装已连接。
 */
import { BookOpen, ExternalLink, FileText, Loader2, NotebookText, RefreshCw, ShieldCheck } from 'lucide-vue-next';
import { cn } from '~/lib/utils';
import {
  KNOWLEDGE_META,
  KNOWLEDGE_PROVIDERS,
  KNOWLEDGE_STATUS_META,
  defaultConnector,
  type KnowledgeConnector,
  type KnowledgeExportReceipt,
  type KnowledgePermissions,
  type KnowledgeProvider,
  type KnowledgeSearchItem,
} from '~/composables/useKnowledge';

definePageMeta({ title: '知识库连接' });

const knowledge = useKnowledgeApi();

/** George 本机已核实的真实 vault；后端 detected_vaults 有值时以它为准，这里只作未配置时的兜底默认值 */
const FALLBACK_VAULT_PATH = '/Applications/Obsidian/TheSecondBrain';

const PERMISSIONS: { key: keyof KnowledgePermissions; label: string; hint: string }[] = [
  { key: 'read', label: '只读检索', hint: '需要时去查，查到什么用什么，不落库' },
  { key: 'import', label: '导入', hint: '你挑中的条目加入选题池或素材库' },
  { key: 'write', label: '回写导出', hint: '把成品送回你的知识库，显式触发' },
];

interface Draft {
  enabled: boolean;
  permissions: KnowledgePermissions;
  client_id: string;
  api_key: string;
  target_knowledge_base_id: string;
  vault_path: string;
  read_folders: string[];
  export_folder: string;
  target_folder_token: string;
}
const emptyDraft = (): Draft => ({
  enabled: false,
  permissions: { read: true, import: false, write: false },
  client_id: '',
  api_key: '',
  target_knowledge_base_id: '',
  vault_path: '',
  read_folders: [],
  export_folder: '',
  target_folder_token: '',
});

const server = reactive<Record<KnowledgeProvider, KnowledgeConnector>>({
  ima: defaultConnector('ima'),
  obsidian: defaultConnector('obsidian'),
  feishu: defaultConnector('feishu'),
});
const drafts = reactive<Record<KnowledgeProvider, Draft>>({
  ima: emptyDraft(),
  obsidian: emptyDraft(),
  feishu: emptyDraft(),
});

const loading = ref(false);
const loadedOnce = ref(false);
const loadError = ref('');
const saving = ref<KnowledgeProvider | ''>('');
const disconnecting = ref<KnowledgeProvider | ''>('');
const disconnectResult = reactive<Partial<Record<KnowledgeProvider, string>>>({});

const detectedVaults = ref<{ name: string; path: string }[]>([]);
const folderOptions = ref<string[]>([]);
const loadingFolders = ref(false);
const foldersError = ref('');
const manualFolder = ref('');

const searchQuery = reactive<Record<KnowledgeProvider, string>>({ ima: '', obsidian: '', feishu: '' });
const searchItems = reactive<Record<KnowledgeProvider, KnowledgeSearchItem[]>>({ ima: [], obsidian: [], feishu: [] });
const searched = reactive<Record<KnowledgeProvider, boolean>>({ ima: false, obsidian: false, feishu: false });
const searchError = reactive<Record<KnowledgeProvider, string>>({ ima: '', obsidian: '', feishu: '' });
const searching = ref<KnowledgeProvider | ''>('');
const importingKey = ref('');
const imported = reactive<Record<string, { source_id?: string; saved?: boolean }>>({});

const exportTitle = ref('');
const exportContent = ref('');
const exporting = ref<KnowledgeProvider | ''>('');
const exportReceipts = ref<KnowledgeExportReceipt[]>([]);
const exportError = ref('');

const trustOpen = ref(false);
const trustTarget = ref<KnowledgeProvider | null>(null);
const disconnectOpen = ref(false);
const disconnectTarget = ref<KnowledgeProvider | null>(null);

const providerIcon = (provider: KnowledgeProvider) =>
  provider === 'ima' ? BookOpen : provider === 'obsidian' ? NotebookText : FileText;

const imaSavedKeyHint = computed(() => {
  const config = server.ima.config ?? {};
  const masked = config.api_key_masked ?? config.api_key;
  if (typeof masked === 'string' && masked) return masked;
  if (config.has_api_key) return '（已保存）';
  return '';
});

const formatTime = (raw: string) => raw.slice(0, 16).replace('T', ' ');

const applyConnector = (connector: KnowledgeConnector) => {
  server[connector.provider] = connector;
  const config = connector.config ?? {};
  const draft = drafts[connector.provider];
  draft.enabled = connector.enabled;
  draft.permissions = { ...connector.permissions };
  if (connector.provider === 'ima') {
    draft.client_id = String(config.client_id ?? '');
    draft.api_key = '';
    draft.target_knowledge_base_id = String(config.target_knowledge_base_id ?? '');
  } else if (connector.provider === 'obsidian') {
    const detected = Array.isArray(config.detected_vaults)
      ? config.detected_vaults
          .map((v: any) => ({ name: String(v?.name ?? ''), path: String(v?.path ?? '') }))
          .filter((v: { path: string }) => v.path)
      : [];
    detectedVaults.value = detected;
    // 已保存的路径优先；未配置时默认填检测到的第一个 vault，没有检测结果用本机兜底默认值，均可手改
    draft.vault_path = String(config.vault_path ?? '') || detected[0]?.path || FALLBACK_VAULT_PATH;
    draft.read_folders = Array.isArray(config.read_folders) ? config.read_folders.map(String) : [];
    draft.export_folder = String(config.export_folder ?? '');
    folderOptions.value = [...new Set([...folderOptions.value, ...draft.read_folders])];
  } else {
    draft.target_folder_token = String(config.target_folder_token ?? '');
  }
};

const loadConnectors = async () => {
  if (loading.value) return;
  loading.value = true;
  try {
    const connectors = await knowledge.listConnectors();
    connectors.forEach(applyConnector);
    loadError.value = '';
  } catch (e: any) {
    loadError.value = e?.message ?? '接口未就绪，请稍后重试';
  } finally {
    loading.value = false;
    loadedOnce.value = true;
  }
};

const buildConfig = (provider: KnowledgeProvider): Record<string, any> => {
  const draft = drafts[provider];
  if (provider === 'ima') {
    return {
      client_id: draft.client_id.trim(),
      // 只写：留空不带，避免把已保存的钥匙冲掉
      ...(draft.api_key.trim() ? { api_key: draft.api_key.trim() } : {}),
      target_knowledge_base_id: draft.target_knowledge_base_id.trim(),
    };
  }
  if (provider === 'obsidian') {
    return {
      vault_path: draft.vault_path.trim(),
      read_folders: [...draft.read_folders],
      export_folder: draft.export_folder.trim(),
    };
  }
  return { target_folder_token: draft.target_folder_token.trim() };
};

/** 开启前的必填校验：缺了明说缺什么，不先启用再报错 */
const enableBlocker = (provider: KnowledgeProvider): string => {
  const draft = drafts[provider];
  if (provider === 'obsidian' && !draft.vault_path.trim()) return '先填 Obsidian 的 vault 路径，再开启连接';
  if (provider === 'ima' && !draft.client_id.trim()) return '先填 ima 的 Client ID，再开启连接';
  if (provider === 'ima' && !draft.api_key.trim() && !imaSavedKeyHint.value) return '先填 ima 的 API Key，再开启连接';
  return '';
};

const saveConnector = async (provider: KnowledgeProvider): Promise<boolean> => {
  if (saving.value) return false;
  if (drafts[provider].enabled) {
    const blocker = enableBlocker(provider);
    if (blocker) {
      notify(blocker);
      return false;
    }
  }
  saving.value = provider;
  try {
    await knowledge.saveConnector(provider, {
      enabled: drafts[provider].enabled,
      permissions: { ...drafts[provider].permissions },
      config: buildConfig(provider),
    });
    disconnectResult[provider] = '';
    notify(`${KNOWLEDGE_META[provider].name} 配置已保存`);
    await loadConnectors();
    return true;
  } catch (e: any) {
    notify(`${KNOWLEDGE_META[provider].name} 保存失败：${e?.message ?? '请稍后重试'}`);
    return false;
  } finally {
    saving.value = '';
  }
};

const onToggleEnabled = async (provider: KnowledgeProvider, value: boolean) => {
  if (value) {
    // 开启流程：先一屏说清信任四问，确认后才启用
    trustTarget.value = provider;
    trustOpen.value = true;
    return;
  }
  drafts[provider].enabled = false;
  const ok = await saveConnector(provider);
  if (!ok) drafts[provider].enabled = server[provider].enabled;
};

const confirmEnable = async () => {
  const provider = trustTarget.value;
  if (!provider) return;
  const blocker = enableBlocker(provider);
  if (blocker) {
    trustOpen.value = false;
    notify(blocker);
    return;
  }
  drafts[provider].enabled = true;
  const ok = await saveConnector(provider);
  if (ok) trustOpen.value = false;
  else drafts[provider].enabled = server[provider].enabled;
};

/* ---------- Obsidian 文件夹范围 ---------- */
const pickVault = (path: string) => {
  drafts.obsidian.vault_path = path;
  folderOptions.value = [...drafts.obsidian.read_folders];
  foldersError.value = '';
};

const loadFolders = async () => {
  const vault_path = drafts.obsidian.vault_path.trim();
  if (!vault_path || loadingFolders.value) return;
  loadingFolders.value = true;
  foldersError.value = '';
  try {
    const folders = await knowledge.obsidianFolders(vault_path);
    folderOptions.value = [...new Set([...folders, ...drafts.obsidian.read_folders])];
    if (!folders.length) foldersError.value = '这个 vault 下没读到文件夹，确认路径对不对；也可以手动加文件夹名。';
  } catch (e: any) {
    foldersError.value = `读取文件夹失败：${e?.message ?? '请确认 vault 路径与本机桥接'}。也可以手动加文件夹名。`;
  } finally {
    loadingFolders.value = false;
  }
};

const toggleReadFolder = (folder: string) => {
  const list = drafts.obsidian.read_folders;
  const index = list.indexOf(folder);
  if (index >= 0) list.splice(index, 1);
  else list.push(folder);
};

const addManualFolder = () => {
  const folder = manualFolder.value.trim().replace(/^\/+|\/+$/g, '');
  if (!folder) return;
  if (!folderOptions.value.includes(folder)) folderOptions.value.push(folder);
  if (!drafts.obsidian.read_folders.includes(folder)) drafts.obsidian.read_folders.push(folder);
  manualFolder.value = '';
};

/* ---------- 搜索与导入 ---------- */
const canSearch = (provider: KnowledgeProvider) =>
  server[provider].status === 'ready' && server[provider].permissions.read;
const searchBlockedReason = (provider: KnowledgeProvider) => {
  const connector = server[provider];
  if (connector.status === 'disabled') return '还没开启连接：先看清授权范围、开启并保存配置，再来搜索。';
  if (connector.status === 'not_configured') return connector.status_message || '还没配置完：填完上方配置并保存，再来搜索。';
  if (connector.status === 'error') return connector.status_message || '连接异常，先按上方原因处理，再来搜索。';
  if (!connector.permissions.read) return '已连接，但还没授权只读检索：打开上方开关并保存。';
  return '';
};

const doSearch = async (provider: KnowledgeProvider) => {
  const query = searchQuery[provider].trim();
  if (!query || searching.value || !canSearch(provider)) return;
  searching.value = provider;
  searchError[provider] = '';
  try {
    searchItems[provider] = await knowledge.search(provider, query);
    searched[provider] = true;
  } catch (e: any) {
    searchItems[provider] = [];
    searched[provider] = false;
    searchError[provider] = e?.message ?? '请稍后重试';
  } finally {
    searching.value = '';
  }
};

const importKey = (provider: KnowledgeProvider, item: KnowledgeSearchItem, save_to_library: boolean) =>
  `${provider}:${item.external_id}:${save_to_library ? 'library' : 'topics'}`;

const doImport = async (provider: KnowledgeProvider, item: KnowledgeSearchItem, save_to_library: boolean) => {
  const key = importKey(provider, item, save_to_library);
  if (importingKey.value || imported[key]) return;
  importingKey.value = key;
  try {
    const workspace = await ensureWorkspace();
    if (!workspace?.id) throw new Error('还没有可用的工作台，请刷新后重试');
    const result = await knowledge.importItem(provider, {
      external_id: item.external_id,
      workspace_id: workspace.id,
      save_to_library,
    });
    imported[key] = { source_id: result?.source_id, saved: result?.saved };
    notify(save_to_library ? '已加入素材库' : '已加入选题池');
  } catch (e: any) {
    notify(`加入失败：${e?.message ?? '请稍后重试'}`);
  } finally {
    importingKey.value = '';
  }
};

/* ---------- 导出测试 ---------- */
const canExport = (provider: KnowledgeProvider) =>
  server[provider].status === 'ready' && server[provider].permissions.write;
const exportHint = computed(() => {
  const ready = KNOWLEDGE_PROVIDERS.filter((p) => canExport(p));
  if (ready.length) return `可导出到：${ready.map((p) => KNOWLEDGE_META[p].name).join('、')}`;
  return '还没有可回写的连接：开启连接、打开「回写导出」并保存后，这里就能导出。';
});

const doExport = async (provider: KnowledgeProvider) => {
  if (exporting.value || !canExport(provider)) return;
  exporting.value = provider;
  exportError.value = '';
  try {
    const workspace = await ensureWorkspace();
    if (!workspace?.id) throw new Error('还没有可用的工作台，请刷新后重试');
    const receipt = await knowledge.exportItem(provider, {
      workspace_id: workspace.id,
      title: exportTitle.value.trim(),
      content_markdown: exportContent.value.trim(),
    });
    exportReceipts.value.unshift({ ...receipt, provider: receipt?.provider ?? provider });
    notify(`已${KNOWLEDGE_META[provider].export_label}`);
  } catch (e: any) {
    exportError.value = e?.message ?? '请稍后重试';
  } finally {
    exporting.value = '';
  }
};

/* ---------- 断开连接 ---------- */
const askDisconnect = (provider: KnowledgeProvider) => {
  disconnectTarget.value = provider;
  disconnectOpen.value = true;
};

const confirmDisconnect = async () => {
  const provider = disconnectTarget.value;
  if (!provider || disconnecting.value) return;
  disconnecting.value = provider;
  try {
    const result = await knowledge.disconnect(provider);
    const counts = ['deleted_index_count', 'deleted_count', 'index_deleted', 'removed_count']
      .filter((key) => typeof result?.[key] === 'number')
      .map((key) => `${result[key]} 条索引`);
    disconnectResult[provider] =
      result?.message ??
      `已断开 ${KNOWLEDGE_META[provider].name}：配置与凭证已删除${counts.length ? `，${counts.join('、')}已删` : '，索引已删除'}；素材库已加入的条目保留。`;
    searchItems[provider] = [];
    searched[provider] = false;
    disconnectOpen.value = false;
    notify(`已断开 ${KNOWLEDGE_META[provider].name} 连接`);
    await loadConnectors();
  } catch (e: any) {
    notify(`断开失败：${e?.message ?? '请稍后重试'}`);
  } finally {
    disconnecting.value = '';
  }
};

onMounted(loadConnectors);
</script>
