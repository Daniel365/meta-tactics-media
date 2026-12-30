<template>
  <div class="grid gap-4 text-[14px]">
    <div
      v-if="loadError"
      class="rounded-lg border border-destructive/30 bg-destructive/10 px-3.5 py-3 text-[13px] leading-relaxed text-destructive"
    >
      连接状态读取失败：{{ loadError }}。下面按未开启显示，不会假装已连接。
      <button type="button" class="ml-1 underline" @click="loadConnectors">重试</button>
    </div>
    <div v-else-if="loading && !loadedOnce" class="min-h-[320px]" aria-busy="true"><SkeletonRows :count="4" /></div>

    <PluginDetailLayers
      v-else
      :name="view.name"
      :state="view.state"
      :status-message="view.statusMessage"
      :price-types="view.priceTypes"
      :pricing="view.pricing"
      :grant-source-label="view.grantSourceLabel"
      advanced-hint="凭证与导出位置，平时不用看"
    >
      <template #status-extra>
        <p class="text-[12.5px] leading-relaxed text-muted-foreground">{{ KNOWLEDGE_META[provider].description }}</p>
        <p v-if="disconnectResult[provider]" class="rounded-lg border border-border bg-secondary/50 px-3 py-2 text-[12px] leading-relaxed text-muted-foreground">
          {{ disconnectResult[provider] }}
        </p>
      </template>

      <!-- ② 主操作 -->
      <template #actions>
        <Button
          v-if="!server[provider].enabled"
          size="sm"
          variant="primary"
          :disabled="saving === provider"
          @click="onToggleEnabled(provider, true)"
        >
          {{ view.state === 'not_installed' ? '安装并启用' : '启用' }}
        </Button>
        <Button v-else size="sm" :disabled="saving === provider" @click="onToggleEnabled(provider, false)">停用</Button>
        <Button size="sm" :disabled="loading" @click="loadConnectors">
          <Loader2 v-if="loading" class="size-3.5 animate-spin" />
          <RefreshCw v-else class="size-3.5" />重新检测
        </Button>
        <span class="text-[12px] text-muted-foreground">停用保留全部配置与索引，重新启用不用重配。</span>
        <Button
          v-if="server[provider].enabled || server[provider].updated_at"
          size="sm"
          variant="ghost"
          class="ml-auto text-destructive"
          :disabled="disconnecting === provider"
          @click="askDisconnect(provider)"
        >卸载…</Button>
      </template>

      <!-- ③ 常用配置：授权（即时生效）+ basic 表单（保存生效） -->
      <template #basic>
        <div class="grid gap-3.5">
          <PluginPermissionGroup
            :items="PERMISSIONS"
            :model-value="drafts[provider].permissions"
            :busy-key="permBusyKey"
            @toggle="(key, v) => onPermissionToggle(provider, key, v)"
          />

          <div v-if="provider === 'ima'" class="grid gap-2.5">
            <label class="grid gap-1">
              <span class="text-[12px] text-muted-foreground">Client ID *</span>
              <Input v-model="drafts.ima.client_id" size="sm" placeholder="在 ima 开放接口页生成后粘贴" autocomplete="off" />
            </label>
            <label class="grid gap-1">
              <span class="text-[12px] text-muted-foreground">API Key *</span>
              <PasswordInput
                v-model="drafts.ima.api_key"
                size="sm"
                autocomplete="off"
                :placeholder="imaSavedKeyHint ? `已保存 ${imaSavedKeyHint}，留空不改` : '在 ima 开放接口页生成后粘贴'"
              />
              <span class="text-[11px] leading-relaxed text-muted-foreground">
                这把钥匙能读写你整个 ima，只填你自己的；加密存储、脱敏回显、不进日志。
                <a href="https://ima.qq.com/agent-interface" target="_blank" rel="noopener noreferrer" class="text-primary underline-offset-4 hover:underline">去 ima 生成<ExternalLink class="ml-0.5 inline size-3" /></a>
              </span>
            </label>
          </div>

          <div v-else-if="provider === 'obsidian'" class="grid gap-2.5">
            <label class="grid gap-1">
              <span class="text-[12px] text-muted-foreground">Vault 路径 *</span>
              <Input v-model="drafts.obsidian.vault_path" size="sm" placeholder="你电脑上 Obsidian vault 的文件夹路径" autocomplete="off" />
              <span class="text-[11px] leading-relaxed text-muted-foreground">原文不出你的电脑；只经本机桥接读写你指定的范围。</span>
            </label>
            <div v-if="detectedVaults.length > 1" class="flex flex-wrap items-center gap-1.5">
              <span class="text-[11.5px] text-muted-foreground">检测到的 vault：</span>
              <button
                v-for="vault in detectedVaults"
                :key="vault.path"
                type="button"
                :class="cn('max-w-full truncate rounded-full border px-2.5 py-1 text-[11.5px] transition-colors', drafts.obsidian.vault_path === vault.path ? 'border-primary/40 bg-primary/10 font-medium text-primary' : 'border-border text-muted-foreground hover:bg-secondary hover:text-foreground')"
                :title="vault.path"
                @click="pickVault(vault.path)"
              >{{ vault.name || vault.path }}</button>
            </div>
            <div class="grid gap-1.5">
              <div class="flex flex-wrap items-center gap-2">
                <span class="text-[12px] text-muted-foreground">读范围（勾选才读，无全库默认）</span>
                <Button size="sm" class="ml-auto" :disabled="loadingFolders || !drafts.obsidian.vault_path.trim()" @click="loadFolders">
                  <Loader2 v-if="loadingFolders" class="size-3.5 animate-spin" />
                  {{ loadingFolders ? '读取中…' : '读取文件夹' }}
                </Button>
              </div>
              <p v-if="foldersError" class="text-[12px] leading-relaxed text-destructive">{{ foldersError }}</p>
              <ul v-if="folderOptions.length" class="grid max-h-44 gap-1 overflow-auto rounded-lg border border-border/70 bg-background/40 p-2">
                <li v-for="folder in folderOptions" :key="folder">
                  <label class="flex cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 text-[12.5px] hover:bg-secondary">
                    <input type="checkbox" class="size-3.5 shrink-0 accent-primary" :checked="drafts.obsidian.read_folders.includes(folder)" @change="toggleReadFolder(folder)" />
                    <span class="min-w-0 break-all">{{ folder }}</span>
                  </label>
                </li>
              </ul>
              <p v-else class="text-[11.5px] leading-relaxed text-muted-foreground">先点「读取文件夹」列出 vault 里的文件夹，再勾选允许读的范围；一个不勾就不读。</p>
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
          </div>

          <p v-else class="rounded-lg border border-border bg-secondary/50 px-3 py-2 text-[12px] leading-relaxed text-muted-foreground">
            用你自己的飞书身份：授权留在你电脑上，token 不经梦媒；发出的文档就是你本人发的。还没授权时状态会如实显示原因。
          </p>

          <div class="flex flex-wrap items-center gap-2">
            <span v-if="isDirty(provider)" class="inline-flex items-center gap-1 text-[12px] font-medium text-amber-700 dark:text-amber-400" data-unsaved>
              <span class="h-1.5 w-1.5 rounded-full bg-amber-500" />未保存，改动还没有生效
            </span>
            <span v-else class="text-[12px] text-muted-foreground">表单改完点保存生效</span>
            <span class="ml-auto flex gap-2">
              <Button v-if="isDirty(provider)" size="sm" :disabled="saving === provider" @click="discardDraft(provider)">放弃改动</Button>
              <Button size="sm" variant="primary" :disabled="saving === provider || !isDirty(provider)" @click="saveConnector(provider)">
                <Loader2 v-if="saving === provider" class="size-3.5 animate-spin" />
                {{ saving === provider ? '保存中…' : '保存配置' }}
              </Button>
            </span>
          </div>
        </div>
      </template>

      <!-- ④ 高级 -->
      <template #advanced>
        <div class="grid gap-2.5">
          <label v-if="provider === 'ima'" class="grid gap-1">
            <span class="text-[12px] text-muted-foreground">目标知识库（可选）</span>
            <Input v-model="drafts.ima.target_knowledge_base_id" size="sm" placeholder="回存 ima 时进这个库，留空存为笔记" autocomplete="off" />
            <span class="text-[11px] leading-relaxed text-muted-foreground">先在 ima 客户端建好库，再把库 id 填这里。</span>
          </label>
          <label v-else-if="provider === 'obsidian'" class="grid gap-1">
            <span class="text-[12px] text-muted-foreground">导出文件夹</span>
            <Input v-model="drafts.obsidian.export_folder" size="sm" placeholder="元弈梦媒（vault 内的相对路径）" autocomplete="off" />
            <span class="text-[11px] leading-relaxed text-muted-foreground">回写只写这个文件夹，不碰你其他笔记。</span>
          </label>
          <label v-else class="grid gap-1">
            <span class="text-[12px] text-muted-foreground">目标文件夹（可选）</span>
            <Input v-model="drafts.feishu.target_folder_token" size="sm" placeholder="留空发到你的飞书根目录" autocomplete="off" />
          </label>
          <details class="group">
            <summary class="cursor-pointer text-[12px] text-muted-foreground transition-colors hover:text-foreground">隐私与数据</summary>
            <dl class="mt-2 grid gap-2 text-[12.5px] leading-relaxed">
              <div><dt class="font-medium">读什么范围</dt><dd class="text-muted-foreground">{{ KNOWLEDGE_META[provider].trust.read_scope }}</dd></div>
              <div><dt class="font-medium">存到哪里</dt><dd class="text-muted-foreground">{{ KNOWLEDGE_META[provider].trust.stored_where }}</dd></div>
              <div><dt class="font-medium">谁能看</dt><dd class="text-muted-foreground">{{ KNOWLEDGE_META[provider].trust.who_can_see }}</dd></div>
              <div><dt class="font-medium">怎么断开删除</dt><dd class="text-muted-foreground">{{ KNOWLEDGE_META[provider].trust.how_to_disconnect }}</dd></div>
            </dl>
          </details>
          <div v-if="isDirty(provider)" class="flex flex-wrap items-center gap-2">
            <span class="inline-flex items-center gap-1 text-[12px] font-medium text-amber-700 dark:text-amber-400" data-unsaved>
              <span class="h-1.5 w-1.5 rounded-full bg-amber-500" />未保存
            </span>
            <Button size="sm" variant="primary" class="ml-auto" :disabled="saving === provider" @click="saveConnector(provider)">保存配置</Button>
          </div>
        </div>
      </template>

      <!-- ⑤ 记录区子页签 -->
      <template #records>
        <div class="grid gap-3.5">
          <div class="flex flex-wrap gap-1" role="tablist" aria-label="记录">
            <button type="button" role="tab" :aria-selected="recordTab === 'index'" :class="tabClass(recordTab === 'index')" @click="recordTab = 'index'">我的索引</button>
            <button type="button" role="tab" :aria-selected="recordTab === 'search'" :class="tabClass(recordTab === 'search')" @click="recordTab = 'search'">搜索导入</button>
            <button type="button" role="tab" :aria-selected="recordTab === 'write'" :class="tabClass(recordTab === 'write')" @click="recordTab = 'write'">
              回写规则<span v-if="!server[provider].permissions.write" class="ml-1 text-[10.5px]">未开回写</span>
            </button>
          </div>

          <!-- 我的索引：索引状态 / 查我的知识 / 引用写稿 -->
          <div v-if="recordTab === 'index'" class="grid gap-3.5">
            <div class="grid gap-1 rounded-lg border border-border bg-background/40 px-3 py-2.5">
              <div class="flex items-center justify-between gap-2">
                <strong class="text-[13px] font-medium">{{ KNOWLEDGE_META[provider].name }} 索引</strong>
                <Badge tone="outline">{{ server[provider].index?.entry_count ?? 0 }} 条</Badge>
              </div>
              <p class="text-[11.5px] leading-relaxed text-muted-foreground">
                {{ server[provider].index?.mode_label ?? '关键词模式（向量上游未配置，不假装语义检索）' }}
                <template v-if="server[provider].index?.last_indexed_at"> · 上次更新 {{ formatTime(server[provider].index!.last_indexed_at!) }}</template>
              </p>
              <p v-if="server[provider].index?.degraded_reason" class="text-[11px] leading-relaxed text-muted-foreground">{{ server[provider].index!.degraded_reason }}</p>
            </div>
            <div class="flex flex-wrap items-center gap-2">
              <Button size="sm" variant="primary" :disabled="rebuildingIndex" @click="doRebuildIndex">
                <Loader2 v-if="rebuildingIndex" class="size-3.5 animate-spin" />
                {{ rebuildingIndex ? '建索引中…' : '更新索引' }}
              </Button>
              <span class="text-[11.5px] text-muted-foreground">只索引授权范围，增量更新，0 积分。</span>
            </div>
            <ul v-if="rebuildResults.length" class="grid gap-1.5">
              <li v-for="r in rebuildResults" :key="r.provider" class="rounded-lg border border-border bg-secondary/50 px-3 py-2 text-[12px] leading-relaxed text-muted-foreground">
                <strong class="text-foreground">{{ KNOWLEDGE_META[r.provider as KnowledgeProvider].name }}</strong>
                <template v-if="r.skipped">：已跳过，{{ r.reason }}</template>
                <template v-else-if="r.error">：失败，{{ r.error }}</template>
                <template v-else>：新增 {{ r.added }}、更新 {{ r.updated }}、未变 {{ r.unchanged }}、删除 {{ r.removed }}、失败 {{ r.failed }}，现有 {{ r.entry_count }} 条（{{ r.mode_label }}）</template>
              </li>
            </ul>
            <p v-if="indexError" class="text-[12.5px] leading-relaxed text-destructive">{{ indexError }}</p>

            <div class="grid gap-2 border-t border-border/70 pt-3.5">
              <p class="text-[12px] font-medium text-muted-foreground">查我的知识（带出处）</p>
              <div class="flex gap-1.5">
                <SearchBox v-model="indexQuery" size="sm" class="min-w-0 flex-1" placeholder="搜你授权范围内的资料…" aria-label="搜索我的知识索引" @submit="doSearchIndex" />
                <Button size="sm" :disabled="searchingIndex || !indexQuery.trim()" @click="doSearchIndex">
                  <Loader2 v-if="searchingIndex" class="size-3.5 animate-spin" />检索
                </Button>
                <Button size="sm" :disabled="draftingCited || !indexQuery.trim()" @click="doCitedDraft">
                  <Loader2 v-if="draftingCited" class="size-3.5 animate-spin" />引用写稿
                </Button>
              </div>
              <p v-if="indexModeLabel" class="text-[11.5px] text-muted-foreground">{{ indexModeLabel }} · 引用组装 0 积分，AI 润色另计</p>
              <p v-if="searchedIndex && !indexHits.length" class="rounded-lg border border-dashed border-border px-3 py-3 text-center text-[12px] text-muted-foreground">
                索引里没有命中。先点「更新索引」，或确认资料在已授权范围内。
              </p>
              <ul v-else-if="indexHits.length" class="grid gap-1.5">
                <li v-for="hit in indexHits" :key="`${hit.provider}:${hit.external_id}`" class="grid gap-1.5 rounded-lg border border-border bg-background/40 px-3 py-2.5">
                  <div class="flex items-start gap-2">
                    <strong class="min-w-0 flex-1 break-words text-[13px] font-medium leading-snug">{{ hit.title || '未命名' }}</strong>
                    <a v-if="hit.source_url" :href="hit.source_url" target="_blank" rel="noopener noreferrer" class="inline-flex shrink-0 items-center gap-0.5 text-[11.5px] text-primary underline-offset-4 hover:underline">原文<ExternalLink class="size-3" /></a>
                  </div>
                  <p v-if="hit.excerpt" class="line-clamp-3 break-words text-[12px] leading-relaxed text-muted-foreground">{{ hit.excerpt }}</p>
                  <p v-else class="text-[12px] text-muted-foreground">原文片段回源失败（条目可能已移动或连接已断开），出处保留。</p>
                  <p class="text-[11px] text-muted-foreground">来源 {{ KNOWLEDGE_META[hit.provider].name }} · 第 {{ hit.paragraph_index + 1 }} 段</p>
                  <div class="flex flex-wrap gap-1.5">
                    <Button size="sm" :disabled="repurposingKey === `${hit.provider}:${hit.external_id}`" @click="doRepurposeFromIndex(hit)">
                      <Loader2 v-if="repurposingKey === `${hit.provider}:${hit.external_id}`" class="size-3.5 animate-spin" />旧笔记一稿多吃
                    </Button>
                  </div>
                </li>
              </ul>
              <div v-if="citedDraft" class="grid gap-1.5 rounded-lg border border-success/30 bg-success/10 px-3 py-2.5 text-[12.5px] leading-relaxed">
                <strong>引用稿已组装：{{ citedDraft.title }}（{{ citedDraft.citation_count }} 条引用，{{ citedDraft.credits }} 积分）</strong>
                <p class="text-muted-foreground">{{ citedDraft.credits_note }}</p>
                <ul class="grid gap-1">
                  <li v-for="(c, i) in citedDraft.citations" :key="i" class="text-[12px] text-muted-foreground">
                    [{{ i + 1 }}] 《{{ c.title }}》{{ KNOWLEDGE_META[c.provider as KnowledgeProvider].name }} · 第 {{ c.paragraph_index + 1 }} 段
                  </li>
                </ul>
                <button type="button" class="w-fit text-[12px] font-medium text-primary underline-offset-4 hover:underline" @click="navigateTo(citedDraft.href)">打开引用稿继续加工 →</button>
              </div>
            </div>
          </div>

          <!-- 搜索导入 -->
          <div v-else-if="recordTab === 'search'" class="grid gap-2">
            <div class="flex gap-1.5">
              <SearchBox v-model="searchQuery[provider]" size="sm" class="min-w-0 flex-1" :placeholder="`搜你的 ${KNOWLEDGE_META[provider].name}…`" :aria-label="`搜索 ${KNOWLEDGE_META[provider].name}`" @submit="doSearch(provider)" />
              <Button size="sm" :disabled="!canSearch(provider) || searching === provider || !searchQuery[provider].trim()" @click="doSearch(provider)">
                <Loader2 v-if="searching === provider" class="size-3.5 animate-spin" />搜索
              </Button>
            </div>
            <p v-if="!canSearch(provider)" class="text-[11.5px] leading-relaxed text-muted-foreground">{{ searchBlockedReason(provider) }}</p>
            <p v-else-if="searchError[provider]" class="text-[12px] leading-relaxed text-destructive">搜索失败：{{ searchError[provider] }}</p>
            <p v-else-if="searched[provider] && !searchItems[provider].length" class="rounded-lg border border-dashed border-border px-3 py-3 text-center text-[12px] text-muted-foreground">
              没有搜到相关内容。换个关键词，或确认要找的资料在已授权范围内。
            </p>
            <ul v-else-if="searchItems[provider].length" class="grid gap-1.5">
              <li v-for="item in searchItems[provider]" :key="item.external_id" class="grid gap-1.5 rounded-lg border border-border bg-background/40 px-3 py-2.5">
                <div class="flex items-start gap-2">
                  <strong class="min-w-0 flex-1 break-words text-[13px] font-medium leading-snug">{{ item.title || '未命名' }}</strong>
                  <a v-if="item.source_url" :href="item.source_url" target="_blank" rel="noopener noreferrer" class="inline-flex shrink-0 items-center gap-0.5 text-[11.5px] text-primary underline-offset-4 hover:underline">原文<ExternalLink class="size-3" /></a>
                </div>
                <p v-if="item.excerpt" class="line-clamp-3 break-words text-[12px] leading-relaxed text-muted-foreground">{{ item.excerpt }}</p>
                <p class="text-[11px] text-muted-foreground">来源 {{ KNOWLEDGE_META[provider].name }}<template v-if="item.updated_at"> · {{ formatTime(item.updated_at) }}</template></p>
                <div class="flex flex-wrap items-center gap-1.5">
                  <Button size="sm" :disabled="!server[provider].permissions.import || importingKey === importKey(provider, item, false) || Boolean(imported[importKey(provider, item, false)])" @click="doImport(provider, item, false)">
                    {{ imported[importKey(provider, item, false)] ? '已加入选题池' : '加入选题池' }}
                  </Button>
                  <Button size="sm" :disabled="!server[provider].permissions.import || importingKey === importKey(provider, item, true) || Boolean(imported[importKey(provider, item, true)])" @click="doImport(provider, item, true)">
                    {{ imported[importKey(provider, item, true)] ? '已加入素材库' : '加入素材库' }}
                  </Button>
                </div>
                <p v-if="!server[provider].permissions.import" class="text-[11px] text-muted-foreground">还没授权导入：打开上方「导入素材」授权后，才能加入选题池或素材库。</p>
              </li>
            </ul>
          </div>

          <!-- 回写规则：未开回写授权整体置灰 -->
          <div v-else class="grid gap-3.5">
            <p v-if="!server[provider].permissions.write" class="rounded-lg border border-border bg-secondary/50 px-3 py-2 text-[12.5px] leading-relaxed text-muted-foreground">
              回写授权还没开，规则先置灰。打开上方「回写导出」开关（即时生效）后这里立即可用。
            </p>
            <div :class="cn('grid gap-3.5', !server[provider].permissions.write && 'pointer-events-none opacity-50')" :aria-disabled="!server[provider].permissions.write">
              <ul v-if="visibleWriteRules.length" class="grid gap-1.5">
                <li v-for="rule in visibleWriteRules" :key="rule.id" class="grid gap-1.5 rounded-lg border border-border bg-background/40 px-3 py-2.5">
                  <div class="flex flex-wrap items-center gap-2">
                    <strong class="min-w-0 flex-1 break-words text-[13px] font-medium">{{ rule.label || `${rule.data_type_label} → ${KNOWLEDGE_META[rule.provider as KnowledgeProvider].name}` }}</strong>
                    <Badge v-if="rule.is_recommended" tone="outline">推荐</Badge>
                    <Badge tone="outline">{{ rule.trigger_type === 'manual' ? '手动' : '自动' }}</Badge>
                    <Switch size="sm" :model-value="rule.enabled" :label="`启用回写规则 ${rule.label || rule.data_type_label}`" @update:model-value="(v: boolean) => toggleWriteRule(rule, v)" />
                  </div>
                  <p class="text-[11.5px] leading-relaxed text-muted-foreground">
                    {{ rule.data_type_label }} → {{ KNOWLEDGE_META[rule.provider as KnowledgeProvider].name }}
                    <template v-if="rule.target?.folder"> · {{ rule.target.folder }}/</template>
                    · 冲突{{ rule.conflict_strategy === 'copy' ? '另存副本' : rule.conflict_strategy === 'skip' ? '跳过' : '覆盖(先备份)' }}
                  </p>
                  <p v-if="!rule.gate_ready" class="text-[11.5px] leading-relaxed text-amber-700 dark:text-amber-400">未生效：{{ rule.blocked_reason }}</p>
                  <p v-if="rule.last_result" class="text-[11.5px] leading-relaxed text-muted-foreground">
                    上次写入：{{ rule.last_result.status === 'ok' ? '成功' : '失败' }} · {{ rule.last_result.message }}
                  </p>
                  <div class="flex flex-wrap items-center gap-1.5">
                    <Button size="sm" :disabled="previewingRule === rule.id" @click="previewExistingRule(rule)">预览样例</Button>
                    <Button size="sm" :variant="rule.gate_ready ? 'primary' : 'default'" :disabled="!rule.gate_ready || trialingRule === rule.id" @click="doTrialWrite(rule)">
                      {{ trialingRule === rule.id ? '试写中…' : '试写一条' }}
                    </Button>
                    <button v-if="!rule.is_recommended" type="button" class="ml-auto text-[11.5px] text-destructive underline-offset-4 hover:underline" @click="removeWriteRule(rule)">删除规则</button>
                  </div>
                </li>
              </ul>
              <p v-else class="text-[12px] text-muted-foreground">{{ writeRulesLoaded ? '暂无回写规则，在下方新增（默认关闭）。' : '正在读取回写规则…' }}</p>

              <div v-if="writePreview" class="grid gap-1.5 rounded-lg border border-primary/25 bg-primary/[0.04] px-3 py-2.5 text-[12.5px] leading-relaxed">
                <strong>预览：将写入 {{ writePreview.target_path }}</strong>
                <p v-if="writePreview.sample_missing" class="text-muted-foreground">还没有真实数据，下面是样例结构。</p>
                <p class="line-clamp-4 break-words text-muted-foreground">{{ writePreview.excerpt }}</p>
                <p v-if="!writePreview.gate_ready" class="text-amber-700 dark:text-amber-400">当前未生效：{{ writePreview.blocked_reason }}</p>
              </div>
              <p v-if="writeRuleError" class="text-[12.5px] leading-relaxed text-destructive">{{ writeRuleError }}</p>
              <p v-if="trialResult" class="rounded-lg border border-success/30 bg-success/10 px-3 py-2 text-[12.5px] leading-relaxed text-success">
                {{ trialResult.message }}<template v-if="trialResult.path">：{{ trialResult.path }}</template>
              </p>

              <div class="grid gap-2.5 border-t border-border/70 pt-3.5">
                <p class="text-[12px] font-medium text-muted-foreground">新增规则</p>
                <div class="grid gap-2 sm:grid-cols-2">
                  <label class="grid gap-1">
                    <span class="text-[12px] text-muted-foreground">数据类型</span>
                    <select v-model="newRule.data_type" class="h-8 rounded-md border border-border bg-background px-2 text-[12.5px]">
                      <option v-for="d in WRITE_DATA_OPTIONS" :key="d.value" :value="d.value">{{ d.label }}</option>
                    </select>
                  </label>
                  <label v-if="newRule.provider === 'obsidian'" class="grid gap-1">
                    <span class="text-[12px] text-muted-foreground">落点文件夹（导出专用文件夹内）</span>
                    <Input v-model="newRule.folder" size="sm" placeholder="元弈梦媒/成稿" autocomplete="off" />
                  </label>
                  <label class="grid gap-1">
                    <span class="text-[12px] text-muted-foreground">命名模板</span>
                    <Input v-model="newRule.name_template" size="sm" placeholder="{{date}}_{{title}}" autocomplete="off" />
                  </label>
                  <label class="grid gap-1">
                    <span class="text-[12px] text-muted-foreground">冲突策略</span>
                    <select v-model="newRule.conflict_strategy" class="h-8 rounded-md border border-border bg-background px-2 text-[12.5px]">
                      <option value="copy">另存副本（默认，不动原文）</option>
                      <option value="skip">跳过（保留你的版本）</option>
                      <option value="overwrite">覆盖（先备份旧版）</option>
                    </select>
                  </label>
                </div>
                <div class="flex flex-wrap items-center gap-2">
                  <Button size="sm" :disabled="previewingRule === 'new'" @click="previewNewRule">预览真实样例</Button>
                  <Button size="sm" variant="primary" :disabled="creatingRule" @click="createWriteRule">
                    {{ creatingRule ? '保存中…' : '保存规则（默认关闭）' }}
                  </Button>
                </div>
              </div>

              <div v-if="visibleWriteRecords.length" class="grid gap-1.5 border-t border-border/70 pt-3.5">
                <p class="text-[12px] font-medium text-muted-foreground">写入记录</p>
                <ul class="grid gap-1">
                  <li v-for="rec in visibleWriteRecords.slice(0, 8)" :key="rec.id" class="break-all text-[11.5px] leading-relaxed text-muted-foreground">
                    {{ formatTime(rec.created_at) }} · {{ rec.status === 'ok' ? '成功' : '失败' }}<template v-if="rec.path"> · {{ rec.path }}</template>
                  </li>
                </ul>
              </div>

              <div class="grid gap-2.5 border-t border-border/70 pt-3.5">
                <p class="text-[12px] font-medium text-muted-foreground">导出测试</p>
                <label class="grid gap-1">
                  <span class="text-[12px] text-muted-foreground">标题</span>
                  <Input v-model="exportTitle" size="sm" placeholder="比如：元弈梦媒连接测试" />
                </label>
                <label class="grid gap-1">
                  <span class="text-[12px] text-muted-foreground">正文</span>
                  <Textarea v-model="exportContent" placeholder="写点什么，导出去看看格式对不对…" :rows="4" />
                </label>
                <div class="flex flex-wrap items-center gap-2">
                  <Button size="sm" :variant="canExport(provider) ? 'primary' : 'default'" :disabled="!canExport(provider) || exporting === provider || !exportTitle.trim() || !exportContent.trim()" @click="doExport(provider)">
                    <Loader2 v-if="exporting === provider" class="size-3.5 animate-spin" />{{ KNOWLEDGE_META[provider].export_label }}
                  </Button>
                  <span class="text-[11.5px] text-muted-foreground">{{ exportHint }}</span>
                </div>
                <ul v-if="exportReceipts.length" class="grid gap-1.5">
                  <li v-for="(receipt, index) in exportReceipts" :key="index" class="break-all rounded-lg border border-success/30 bg-success/10 px-3 py-2 text-[12.5px] text-success">
                    已{{ KNOWLEDGE_META[receipt.provider].export_label }}<template v-if="receipt.path">：{{ receipt.path }}</template>
                  </li>
                </ul>
                <p v-if="exportError" class="text-[12.5px] text-destructive">导出失败：{{ exportError }}</p>
              </div>
            </div>
          </div>
        </div>
      </template>

      <template #footer>
        <p class="text-[11.5px] leading-relaxed text-muted-foreground">
          {{ view.name }} · 版本 {{ view.version }} · 作者 {{ view.providerLabel }} · 类型 {{ view.typeLabel }}
          <template v-if="view.capabilityLabels.length"> · 能做：{{ view.capabilityLabels.join('、') }}</template>
        </p>
      </template>
    </PluginDetailLayers>

    <PluginTrustDialog
      v-model="trustOpen"
      :title="trustTarget ? `开启 ${KNOWLEDGE_META[trustTarget].name} 连接前，先说清四件事` : ''"
      :items="trustTarget ? [
        { label: '读什么范围', text: KNOWLEDGE_META[trustTarget].trust.read_scope },
        { label: '存到哪里', text: KNOWLEDGE_META[trustTarget].trust.stored_where },
        { label: '谁能看', text: KNOWLEDGE_META[trustTarget].trust.who_can_see },
        { label: '怎么断开删除', text: KNOWLEDGE_META[trustTarget].trust.how_to_disconnect },
      ] : []"
      note="默认只开只读检索；导入与回写单独打开，拨动即时生效。配置还没填完时状态会显示未就绪，填完保存即可。"
      confirm-label="我清楚了，开启连接"
      :busy="Boolean(trustTarget && saving === trustTarget)"
      @confirm="confirmEnable"
    />

    <PluginUninstallDialog
      v-model="disconnectOpen"
      :name="disconnectTarget ? KNOWLEDGE_META[disconnectTarget].name : ''"
      description="可以只停用、保留配置与索引（随时重新开启），也可以一并删除配置、凭证与索引。对方库里的原文不动，素材库已加入条目保留。"
      purge-label="停用并删除配置与索引"
      :busy="Boolean(disconnectTarget && disconnecting === disconnectTarget)"
      @keep="keepDisconnect"
      @purge="confirmDisconnect"
    />
  </div>
</template>


<script setup lang="ts">
/**
 * 知识连接器详情积木（宿主层，只在插件中心插件详情使用）：
 * 按 plugin-core 五层骨架拼装：状态一句话→主操作→常用配置（授权即时生效+basic）
 * →高级折叠→记录区子页签（我的索引/搜索导入/回写规则，未开回写置灰）。
 * 状态单一真相在知识连接器，不双写；表单未保存标记+保存按钮，
 * 授权开关拨动即保存（PUT /plugins/:id/permissions，旧接口兜底）。
 */
import { ExternalLink, Loader2, RefreshCw } from 'lucide-vue-next';
import type { PluginView } from '~/components/plugin-core/model';
import { cn } from '~/lib/utils';
import {
  KNOWLEDGE_META,
  KNOWLEDGE_STATUS_META,
  defaultConnector,
  type KnowledgeConnector,
  type KnowledgeExportReceipt,
  type KnowledgeIndexHit,
  type KnowledgePermissions,
  type KnowledgeProvider,
  type KnowledgeSearchItem,
} from '~/composables/useKnowledge';

const props = defineProps<{ provider: KnowledgeProvider; pluginId: string; view: PluginView }>();
const emit = defineEmits<{ changed: [] }>();
/** 只维护当前插件这一方 */
const visibleProviders = computed<KnowledgeProvider[]>(() => [props.provider]);

const knowledge = useKnowledgeApi();
const center = usePluginCenter();
const recordTab = ref<'index' | 'search' | 'write'>('index');
const permBusyKey = ref('');

const PERMISSIONS: { key: keyof KnowledgePermissions; label: string; hint: string }[] = [
  { key: 'read', label: '只读检索', hint: '只读你授权的范围，写稿时引用并标注出处。关掉后助手查不到你的知识。' },
  { key: 'import', label: '导入素材', hint: '把你挑中的条目加入选题池或素材库。关掉后已导入的不受影响。' },
  { key: 'write', label: '回写导出', hint: '把成品送回你的知识库，只写专用位置。开启后下方回写规则可用。' },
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
/** 连接器缓存（跨详情往返）：有缓存首帧直接渲染真实配置，不闪骨架/空表单。 */
const connectorCache = useState<any[]>('knowledge-connectors-cache', () => []);
const loadedOnce = ref(connectorCache.value.length > 0);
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

const imaSavedKeyHint = computed(() => {
  const config = server.ima.config ?? {};
  const masked = config.api_key_masked ?? config.api_key;
  if (typeof masked === 'string' && masked) return masked;
  if (config.has_api_key) return '（已保存）';
  return '';
});

const formatTime = (raw: string) => raw.slice(0, 16).replace('T', ' ');

const savedSnapshot = reactive<Record<KnowledgeProvider, string>>({ ima: '', obsidian: '', feishu: '' });
const configSnapshot = (provider: KnowledgeProvider) => {
  const d = drafts[provider];
  return JSON.stringify({
    client_id: d.client_id, api_key: d.api_key, target_knowledge_base_id: d.target_knowledge_base_id,
    vault_path: d.vault_path, read_folders: d.read_folders, export_folder: d.export_folder,
    target_folder_token: d.target_folder_token,
  });
};
const isDirty = (provider: KnowledgeProvider) =>
  savedSnapshot[provider] !== '' && configSnapshot(provider) !== savedSnapshot[provider];
const discardDraft = (provider: KnowledgeProvider) => { void loadConnectors(); };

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
    // 已保存的路径优先；未配置时只填检测到的第一个 vault，没有检测结果就留空让用户填，不猜个人路径
    draft.vault_path = String(config.vault_path ?? '') || detected[0]?.path || '';
    draft.read_folders = Array.isArray(config.read_folders) ? config.read_folders.map(String) : [];
    draft.export_folder = String(config.export_folder ?? '');
    folderOptions.value = [...new Set([...folderOptions.value, ...draft.read_folders])];
  } else {
    draft.target_folder_token = String(config.target_folder_token ?? '');
  }
  savedSnapshot[connector.provider] = configSnapshot(connector.provider);
};

// 首帧用缓存种子 server/drafts（applyConnector 同步派生），后台再刷新校准
connectorCache.value.forEach((c) => applyConnector(c));

const loadConnectors = async () => {
  if (loading.value) return;
  loading.value = true;
  try {
    const connectors = await knowledge.listConnectors();
    connectorCache.value = connectors;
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

/** 用服务端已保存配置构造保存体（授权/启停不顺带保存未保存的表单改动） */
const serverConfig = (provider: KnowledgeProvider): Record<string, any> => {
  const config = server[provider].config ?? {};
  if (provider === 'ima')
    return { client_id: String(config.client_id ?? ''), target_knowledge_base_id: String(config.target_knowledge_base_id ?? '') };
  if (provider === 'obsidian')
    return {
      vault_path: String(config.vault_path ?? ''),
      read_folders: Array.isArray(config.read_folders) ? config.read_folders.map(String) : [],
      export_folder: String(config.export_folder ?? ''),
    };
  return { target_folder_token: String(config.target_folder_token ?? '') };
};

/** 授权即时生效：PUT /plugins/:id/permissions；接口未就绪时用旧连接器接口兜底（不带表单改动） */
const onPermissionToggle = async (provider: KnowledgeProvider, key: string, value: boolean) => {
  if (permBusyKey.value) return;
  permBusyKey.value = key;
  const next = { ...server[provider].permissions, [key]: value } as KnowledgePermissions;
  try {
    const ok = await center.savePermissions(props.pluginId, { ...next }, { silent: true });
    if (!ok) {
      await knowledge.saveConnector(provider, {
        enabled: server[provider].enabled,
        permissions: next,
        config: serverConfig(provider),
      });
    }
    server[provider].permissions = next;
    drafts[provider].permissions = { ...next };
    notify('授权已生效');
    emit('changed');
  } catch (e: any) {
    drafts[provider].permissions = { ...server[provider].permissions };
    notify(`授权保存失败，开关已恢复：${e?.message ?? '请稍后重试'}`);
  } finally {
    permBusyKey.value = '';
  }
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
    emit('changed');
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
  try {
    await knowledge.saveConnector(provider, {
      enabled: false,
      permissions: { ...server[provider].permissions },
      config: serverConfig(provider),
    });
    drafts[provider].enabled = false;
    notify(`${KNOWLEDGE_META[provider].name} 已停用，配置保留`);
    await loadConnectors();
    emit('changed');
  } catch (e: any) {
    notify(`停用失败：${e?.message ?? '请稍后重试'}`);
  }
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
  if (!connector.permissions.read) return '已连接，但还没授权只读检索：打开上方「只读检索」开关即可（即时生效）。';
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
  const ready = visibleProviders.value.filter((p) => canExport(p));
  if (ready.length) return `可导出到：${ready.map((p) => KNOWLEDGE_META[p].name).join('、')}`;
  return '还没有可回写的连接：开启连接并打开「回写导出」授权后，这里就能导出。';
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
    const counts = ['deleted_index_entries', 'deleted_index_count', 'deleted_count', 'index_deleted', 'removed_count']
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
    emit('changed');
  } catch (e: any) {
    notify(`断开失败：${e?.message ?? '请稍后重试'}`);
  } finally {
    disconnecting.value = '';
  }
};

/* ---------- P1 个人索引 ---------- */
const rebuildingIndex = ref(false);
const rebuildResults = ref<any[]>([]);
const indexError = ref('');
const indexQuery = ref('');
const indexHits = ref<KnowledgeIndexHit[]>([]);
const searchedIndex = ref(false);
const searchingIndex = ref(false);
const indexModeLabel = ref('');
const draftingCited = ref(false);
const citedDraft = ref<any>(null);
const repurposingKey = ref('');

const doRebuildIndex = async () => {
  if (rebuildingIndex.value) return;
  rebuildingIndex.value = true;
  indexError.value = '';
  try {
    const out = await knowledge.rebuildIndex(props.provider);
    rebuildResults.value = Array.isArray(out?.results) ? out.results : [];
    notify(`索引已更新：共 ${out?.total_entries ?? 0} 条`);
    await loadConnectors();
  } catch (e: any) {
    indexError.value = `建索引失败：${e?.message ?? '请稍后重试'}`;
  } finally {
    rebuildingIndex.value = false;
  }
};

const doSearchIndex = async () => {
  const query = indexQuery.value.trim();
  if (!query || searchingIndex.value) return;
  searchingIndex.value = true;
  indexError.value = '';
  try {
    const out = await knowledge.searchIndex(query);
    indexHits.value = Array.isArray(out?.items) ? out.items : [];
    indexModeLabel.value = out?.mode_label ?? '';
    searchedIndex.value = true;
  } catch (e: any) {
    indexHits.value = [];
    searchedIndex.value = false;
    indexError.value = `检索失败：${e?.message ?? '请稍后重试'}`;
  } finally {
    searchingIndex.value = false;
  }
};

const doCitedDraft = async () => {
  const topic = indexQuery.value.trim();
  if (!topic || draftingCited.value) return;
  draftingCited.value = true;
  indexError.value = '';
  try {
    const workspace = await ensureWorkspace();
    if (!workspace?.id) throw new Error('还没有可用的工作台，请刷新后重试');
    citedDraft.value = await knowledge.citedDraft({ workspace_id: workspace.id, topic });
    notify(`引用稿已组装（${citedDraft.value?.citation_count ?? 0} 条引用，0 积分）`);
  } catch (e: any) {
    indexError.value = `引用写稿失败：${e?.message ?? '请稍后重试'}`;
  } finally {
    draftingCited.value = false;
  }
};

const doRepurposeFromIndex = async (hit: KnowledgeIndexHit) => {
  const key = `${hit.provider}:${hit.external_id}`;
  if (repurposingKey.value) return;
  repurposingKey.value = key;
  try {
    const workspace = await ensureWorkspace();
    if (!workspace?.id) throw new Error('还没有可用的工作台，请刷新后重试');
    const out = await knowledge.repurposeFromIndex({
      provider: hit.provider, external_id: hit.external_id, workspace_id: workspace.id,
    });
    notify('已导入为母稿，去一稿多吃');
    await navigateTo(out?.href ?? '/repurpose');
  } catch (e: any) {
    notify(`一稿多吃入口失败：${e?.message ?? '请稍后重试'}`);
  } finally {
    repurposingKey.value = '';
  }
};

/* ---------- 回写规则 P0 ---------- */
const WRITE_DATA_OPTIONS = [
  { value: 'finished_draft', label: '成稿' },
  { value: 'repurpose_output', label: '一稿多吃各平台版' },
  { value: 'curated_material', label: '素材库精选' },
  { value: 'review_report', label: '复盘沉淀' },
  { value: 'profile_doc', label: '画像正本' },
  { value: 'topic_brief', label: '选题简报' },
];
const writeRules = ref<any[]>([]);
const writeRulesLoaded = ref(false);
const writeRecords = ref<any[]>([]);
const writePreview = ref<any>(null);
const writeRuleError = ref('');
const trialResult = ref<any>(null);
const previewingRule = ref('');
const trialingRule = ref('');
const creatingRule = ref(false);
const newRule = reactive({
  data_type: 'finished_draft', provider: props.provider as KnowledgeProvider,
  folder: '元弈梦媒/成稿', name_template: '{{date}}_{{title}}', conflict_strategy: 'copy',
});
const loadWriteRules = async () => {
  try {
    const out = await knowledge.listWriteRules();
    writeRules.value = Array.isArray(out?.rules) ? out.rules : [];
    const rec = await knowledge.listWriteRecords();
    writeRecords.value = Array.isArray(rec?.records) ? rec.records : [];
    writeRulesLoaded.value = true;
  } catch (e: any) {
    writeRuleError.value = `回写规则读取失败：${e?.message ?? '请稍后重试'}`;
  }
};
const toggleWriteRule = async (rule: any, enabled: boolean) => {
  try {
    await knowledge.updateWriteRule(rule.id, { enabled });
    await loadWriteRules();
  } catch (e: any) {
    notify(`规则启停失败：${e?.message ?? '请稍后重试'}`);
    await loadWriteRules();
  }
};
const previewExistingRule = async (rule: any) => {
  previewingRule.value = rule.id;
  writeRuleError.value = '';
  try { writePreview.value = await knowledge.previewWriteRule({ rule_id: rule.id }); }
  catch (e: any) { writeRuleError.value = `预览失败：${e?.message ?? '请稍后重试'}`; }
  finally { previewingRule.value = ''; }
};
const newRuleBody = () => ({
  data_type: newRule.data_type, provider: newRule.provider,
  target: newRule.provider === 'obsidian' ? { folder: newRule.folder.trim() } : {},
  trigger_type: 'manual', name_template: newRule.name_template.trim(),
  conflict_strategy: newRule.conflict_strategy, enabled: false,
});
const previewNewRule = async () => {
  previewingRule.value = 'new';
  writeRuleError.value = '';
  try { writePreview.value = await knowledge.previewWriteRule(newRuleBody()); }
  catch (e: any) { writeRuleError.value = `预览失败：${e?.message ?? '请稍后重试'}`; }
  finally { previewingRule.value = ''; }
};
const createWriteRule = async () => {
  if (creatingRule.value) return;
  creatingRule.value = true;
  writeRuleError.value = '';
  try {
    const created = await knowledge.createWriteRule(newRuleBody());
    notify(created?.deduplicated
      ? '同参数规则已存在，没有重复添加（在上方列表打开开关即可）'
      : '回写规则已保存（默认关闭，打开开关并确认回写授权后可试写）'); 
    await loadWriteRules();
  } catch (e: any) {
    writeRuleError.value = `保存规则失败：${e?.message ?? '请稍后重试'}`;
  } finally { creatingRule.value = false; }
};
const doTrialWrite = async (rule: any) => {
  if (trialingRule.value) return;
  trialingRule.value = rule.id;
  writeRuleError.value = '';
  trialResult.value = null;
  try {
    trialResult.value = await knowledge.trialWrite(rule.id);
    notify('试写完成，去你的知识库确认形态');
    await loadWriteRules();
  } catch (e: any) {
    writeRuleError.value = `试写失败：${e?.message ?? '请稍后重试'}`;
    await loadWriteRules();
  } finally { trialingRule.value = ''; }
};
const removeWriteRule = async (rule: any) => {
  try {
    await knowledge.deleteWriteRule(rule.id);
    notify('规则已删除，已写内容不回收');
    await loadWriteRules();
  } catch (e: any) { notify(`删除失败：${e?.message ?? '请稍后重试'}`); }
};

const visibleWriteRules = computed(() => writeRules.value.filter((r) => r.provider === props.provider));
const visibleWriteRecords = computed(() => writeRecords.value.filter((r) => r.provider === props.provider));

const tabClass = (active: boolean) =>
  cn(
    'rounded-full border px-3 py-1 text-[12px] transition-colors',
    active
      ? 'border-primary/40 bg-primary/10 font-medium text-primary'
      : 'border-border text-muted-foreground hover:bg-secondary hover:text-foreground',
  );

/** 卸载二选一之「仅停用保留」 */
const keepDisconnect = async () => {
  const provider = disconnectTarget.value;
  if (!provider) return;
  disconnectOpen.value = false;
  await onToggleEnabled(provider, false);
};

onMounted(() => { void loadConnectors(); void loadWriteRules(); });
</script>
