<template>
  <div class="page-stack">
    <PageHeader title="工作台设置" :description="`「${workspace?.name ?? '当前工作台'}」的规则、项目、成员与服务。一套工作台就是一套工具台，改这里只影响它。`">
    </PageHeader>

    <Tabs v-model="tab" :tabs="tabs" />

    <template v-if="tab === 'rules'">
      <WorkspaceRulesPanel />
    </template>

    <template v-else-if="tab === 'basic'">
      <Panel title="外观" description="深浅色跟随本机偏好，也可以手动锁定；工作台配色只影响强调色，两类设置互不干扰。">
        <div class="grid gap-4">
          <div class="grid gap-2">
            <span class="text-[12px] font-medium text-muted-foreground">显示模式</span>
            <div class="flex flex-wrap gap-2">
              <button
                v-for="m in modeOptions"
                :key="m.key"
                type="button"
                :aria-pressed="mode === m.key"
                :class="
                  cn(
                    'flex items-center gap-2 rounded-lg border px-3 py-2 text-[12.5px] transition-colors',
                    mode === m.key ? 'border-foreground/30 bg-secondary font-semibold' : 'border-border text-muted-foreground hover:text-foreground',
                  )
                "
                @click="setMode(m.key)"
              >
                <component :is="m.icon" class="h-4 w-4" />{{ m.label }}
              </button>
            </div>
            <p class="text-[11.5px] text-muted-foreground">当前徽标色：{{ paletteLabel }} · {{ resolved === 'dark' ? '深色' : '浅色' }}</p>
          </div>

          <div class="grid gap-2 border-t border-border pt-3.5">
            <span class="text-[12px] font-medium text-muted-foreground">工作台配色</span>
            <div class="flex flex-wrap gap-2">
              <button
                v-for="t in themes"
                :key="t.key"
                type="button"
                :aria-pressed="theme === t.key"
                :class="
                  cn(
                    'flex items-center gap-2 rounded-lg border px-3 py-1.5 text-[12.5px] transition-colors',
                    theme === t.key ? 'border-foreground/30 bg-secondary font-semibold' : 'border-border text-muted-foreground hover:text-foreground',
                  )
                "
                @click="previewTheme(t.key)"
              >
                <span class="h-3.5 w-3.5 rounded-full ring-1 ring-black/10" :style="{ background: t.color }" />{{ t.label }}
              </button>
            </div>
          </div>
        </div>
      </Panel>

      <Panel :title="`项目赛道 · ${profile?.track ?? 'AI自媒体'}`" description="为当前工作台单独设置，不影响其他工作台。">
        <div class="grid gap-4">
          <div class="grid gap-3 sm:grid-cols-2">
            <Label label="项目名称"><Input :model-value="workspace?.name" readonly /></Label>
            <Label label="内容赛道"><Input v-model="track" placeholder="例如：AI自媒体" smart target-id="settings.track" field-hint="内容赛道" ai-mode="polish" /></Label>
          </div>
          <div class="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
            <span class="text-[12px] text-muted-foreground" role="status">{{ savedHint }}</span>
            <Button variant="primary" :disabled="saving" @click="saveProfile">{{ saving ? '保存中…' : '保存项目与配色' }}</Button>
          </div>
        </div>
      </Panel>

      <Panel title="这套工具台本身" description="改名、复制成新的一套，或者整套删掉。复制会连同阶段开关与规则一起带走，数据可选。">
        <div class="grid gap-3">
          <div class="grid gap-3 sm:grid-cols-[1.4fr_auto] sm:items-end">
            <Label label="工作台名称"><Input v-model="wsName" placeholder="例如：职场干货号" smart target-id="settings.workspaceName" field-hint="工作台名称" ai-mode="shorten" /></Label>
            <Button :disabled="!wsName.trim() || wsName === workspace?.name || renaming" @click="renameWorkspace">
              {{ renaming ? '保存中…' : '改名' }}
            </Button>
          </div>
          <div class="flex flex-wrap items-center gap-2 border-t border-border pt-3">
            <Button size="sm" :disabled="duplicating" @click="duplicateWorkspace(false)">
              {{ duplicating ? '复制中…' : '复制这套工具台' }}
            </Button>
            <Button size="sm" :disabled="duplicating" @click="duplicateWorkspace(true)">连同素材一起复制</Button>
            <span class="text-[11px] text-muted-foreground">复制出来的是一套独立工具台，规则一样、数据各自一份。</span>
          </div>
          <div class="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
            <p class="max-w-[42ch] text-[11.5px] leading-relaxed text-muted-foreground">
              删除会连同这套工具台的素材、稿件、封面、任务与规则一起清掉，且不可恢复。至少保留一套。
            </p>
            <Button size="sm" variant="destructive" :disabled="deleting || workspaces.length <= 1" @click="deleteOpen = true">
              {{ workspaces.length <= 1 ? '只剩这一套，不能删' : '删除这套工具台' }}
            </Button>
          </div>
        </div>
      </Panel>

      <Panel title="运营档案" description="保存后，当前工作台成员可在选题和写稿时使用这些信息。">
        <div class="grid gap-3">
          <Label label="档案范围"><Select model-value="workspace"><option value="workspace">工作台通用</option></Select></Label>
          <div class="flex flex-wrap gap-2">
            <Button size="sm" @click="extractFields">从现有资料提取已标注字段</Button>
            <span class="self-center text-[11px] text-muted">识别资料中以「定位：」「受众：」等字段名开头的行，填入空白字段供你核对。</span>
          </div>
          <details class="rounded-[10px] border border-border px-3 py-2">
            <summary class="cursor-pointer text-[12px] font-semibold text-muted">用 AI 问答建档</summary>
            <div class="mt-2.5 grid gap-2.5">
              <Label v-for="(q, index) in questions" :key="q.key" :label="q.label">
                <Input v-model="answers[q.key]" :placeholder="q.hint" smart :target-id="`settings.question.${index}`" :field-hint="q.label" ai-mode="polish" />
              </Label>
            </div>
          </details>
          <Label label="账号情况"><Textarea v-model="answers.account" rows="4" maxlength="6000" placeholder="账号名、赛道、已有作品、目标受众…" smart target-id="settings.account" field-hint="账号情况" ai-mode="polish" /></Label>
          <details class="rounded-[10px] border border-border px-3 py-2">
            <summary class="cursor-pointer text-[12px] font-semibold text-muted">逐项填写</summary>
            <div class="mt-2.5 grid gap-2.5 sm:grid-cols-2">
              <Label v-for="(f, index) in fields" :key="f.key" :label="f.label"><Textarea v-model="editorial[f.key]" rows="3" maxlength="1200" smart :target-id="`settings.editorial.${index}`" :field-hint="f.label" ai-mode="polish" /></Label>
            </div>
          </details>
          <div class="flex justify-end"><Button variant="primary" :disabled="savingEditorial" @click="saveEditorial">{{ savingEditorial ? '保存中…' : '保存运营档案' }}</Button></div>
        </div>
      </Panel>
    </template>

    <template v-else-if="tab === 'services'">
      <Panel title="采集服务管理" description="连接、费用预算和接口记录在这里管理。">
        <div class="grid gap-3">
          <div class="flex flex-wrap items-center justify-between gap-2 rounded-[12px] border border-border px-3.5 py-3">
            <div class="grid gap-0.5"><strong class="text-[13px]">文本模型</strong><small class="text-[11.5px] text-muted">用于写稿、拆解、建档与复盘分析</small></div>
            <Badge :tone="model?.local_agent && model.local_agent !== 'none' ? 'success' : 'muted'">
              {{ model?.local_agent && model.local_agent !== 'none' ? `本机 Agent · ${model.local_agent}` : (model?.model ?? 'doubao-seed-2-1-pro-260915') }}
            </Badge>
          </div>
          <div v-if="model?.local_agent && model.local_agent !== 'none'" class="rounded-[10px] border border-primary/20 bg-primary/[0.04] px-3.5 py-2.5 text-[11.5px] leading-relaxed text-muted">
            本机 Agent 已启用：写稿、拆解、建档等由你电脑上的 <strong class="text-foreground">{{ model.local_agent }}</strong> 用你自己的账户运行，内容在本机生成。可在服务端环境变量 <code class="rounded bg-muted px-1">AI_LOCAL_AGENT</code> 关闭。
          </div>
          <div class="flex flex-wrap items-center justify-between gap-2 rounded-[12px] border border-border px-3.5 py-3">
            <div class="grid gap-0.5">
              <strong class="text-[13px]">采集服务</strong>
              <small class="text-[11.5px] text-muted">{{ [platformLabel('douyin'), platformLabel('xiaohongshu'), platformLabel('wechat_channels')].join(' / ') }}榜单与作品采集</small>
              <small v-if="collectChannel?.reason" class="text-[11px] text-amber-700">{{ collectChannel.reason }}</small>
            </div>
            <!-- 原来这里写死「未连接」，而 video-intel 的通道状态其实一直是正常的，两处说法打架 -->
            <Badge :tone="collectChannel?.available ? 'success' : 'muted'">
              {{ collectChannel?.available ? `${collectChannel.name}${collectChannel.fallback ? ' · 已降级' : ''}` : '未连接' }}
            </Badge>
          </div>
          <div class="flex flex-wrap items-center justify-between gap-2 rounded-[12px] border border-border px-3.5 py-3">
            <div class="grid gap-0.5"><strong class="text-[13px]">微信支付</strong><small class="text-[11.5px] text-muted">会员与积分充值下单</small></div>
            <Badge tone="success">已启用</Badge>
          </div>

          <p class="rounded-[12px] border border-dashed border-border px-3.5 py-2.5 text-[12px] text-muted-foreground">
            密钥、上游地址与自动采集周期由平台管理员在后台「系统运维」统一维护，前台只读展示连接状态。
          </p>
        </div>
      </Panel>

      <p class="rounded-[12px] border border-dashed border-border px-3.5 py-2.5 text-[12px] text-muted-foreground">
        平台模型来源与各环节分配由平台管理员在后台「模型中心」统一维护；创作页只读选用启用模型。
      </p>

      <Panel
        title="工作台生图能力"
        description="平台模型由管理员在后台「模型中心」维护；这里只声明本工作台自定义模型支持哪些画幅与清晰度，工作台规则里按这些能力收窄可选范围。"
      >
        <div class="grid gap-3">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="text-[12px] text-muted-foreground">共 {{ customModels.length }} 个自定义模型</div>
            <Button size="sm" variant="outline" @click="openModelForm()">新增模型</Button>
          </div>
          <ul v-if="customModels.length" class="divide-y divide-border">
            <li v-for="m in customModels" :key="m.key" class="flex flex-wrap items-center gap-2 py-2.5">
              <div class="min-w-0 flex-1">
                <div class="truncate text-[13px] font-medium">{{ m.label }}</div>
                <div class="text-[11px] text-muted-foreground">{{ m.provider }} · {{ m.usage === 'video' ? '视频' : '图片' }} · {{ m.key }}</div>
              </div>
              <Button size="sm" variant="ghost" @click="openModelForm(m)">编辑</Button>
              <Button size="sm" variant="ghost" @click="removeModel(m)">删除</Button>
            </li>
          </ul>
          <p v-else class="text-[12px] text-muted-foreground">还没有自定义模型。新增后可在工作台规则里为各模块选用。</p>

          <div v-if="modelFormOpen" class="grid gap-3 rounded-[12px] border border-border p-3">
            <div class="grid gap-3 sm:grid-cols-3">
              <Label label="展示名">
                <Input v-model="modelForm.label" placeholder="我的视频模型" />
              </Label>
              <Label label="用途">
                <Select v-model="modelForm.usage" :disabled="!!modelForm.editingKey">
                  <option value="video">视频</option>
                  <option value="image">图片</option>
                </Select>
              </Label>
              <Label label="供应商">
                <Input v-model="modelForm.provider" placeholder="jimeng" />
              </Label>
            </div>
            <div class="grid gap-2">
              <span class="text-[12px] font-medium text-muted-foreground">支持画幅（不选=开放全部）</span>
              <div class="flex flex-wrap gap-1.5">
                <button
                  v-for="r in allRatioKeys"
                  :key="r"
                  type="button"
                  :class="cn('rounded-full border px-2.5 py-1 font-mono text-[11.5px] transition-colors', modelForm.ratios.includes(r) ? 'border-primary bg-primary/10 font-semibold text-primary' : 'border-border text-muted-foreground hover:text-foreground')"
                  @click="toggleModelCap('ratios', r)"
                ><RatioGlyph :ratio="r" :size="12" class="mr-1" />{{ r }}</button>
              </div>
            </div>
            <div class="grid gap-2">
              <span class="text-[12px] font-medium text-muted-foreground">支持清晰度（不选=开放全部）</span>
              <div class="flex flex-wrap gap-1.5">
                <button
                  v-for="r in modelForm.usage === 'video' ? videoResOptions : imageResOptions"
                  :key="r.key"
                  type="button"
                  :class="cn('rounded-full border px-2.5 py-1 text-[11.5px] transition-colors', modelForm.resolutions.includes(r.key) ? 'border-primary bg-primary/10 font-semibold text-primary' : 'border-border text-muted-foreground hover:text-foreground')"
                  @click="toggleModelCap('resolutions', r.key)"
                >{{ r.label }}</button>
              </div>
            </div>
            <div class="flex justify-end gap-2">
              <Button size="sm" variant="ghost" @click="modelFormOpen = false">取消</Button>
              <Button size="sm" variant="primary" :disabled="savingModel" @click="submitModelForm">{{ savingModel ? '保存中…' : '保存模型' }}</Button>
            </div>
          </div>
        </div>
      </Panel>
    </template>

    <template v-else-if="tab === 'storage'">
      <Panel title="存储用量" description="只看当前工作台自己的文件占用（成片、封面图卡、数字人形象图与资源下载）。配额与清理归平台管理员在后台维护，这里只读。">
        <div v-if="storageLoading" class="text-[12.5px] text-muted">正在统计用量…</div>
        <div v-else-if="storageError" class="grid gap-2">
          <p class="text-[12.5px] text-muted">{{ storageError }}</p>
          <div><Button size="sm" @click="loadStorageUsage">重试</Button></div>
        </div>
        <div v-else-if="storageUsage" class="grid gap-4">
          <div class="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <span class="text-xl font-semibold">{{ fmtStorageBytes(storageUsage.bytes) }}</span>
            <span class="text-[12px] text-muted">{{ storageUsage.files }} 个文件</span>
            <span v-if="storageUsage.quota_bytes" class="text-[12px] text-muted">
              配额 {{ fmtStorageBytes(storageUsage.quota_bytes) }} · 已用 {{ storageUsage.usage_percent }}%
            </span>
            <span v-else class="text-[12px] text-muted">配额不限</span>
            <Badge v-if="storageUsage.over_quota" tone="accent">已超配额，请联系管理员</Badge>
          </div>
          <div v-if="storageUsage.quota_bytes" class="h-2 overflow-hidden rounded-full bg-secondary">
            <div
              class="h-full rounded-full bg-foreground/70"
              :style="{ width: `${Math.min(100, storageUsage.usage_percent ?? 0)}%` }"
            />
          </div>
          <div class="grid gap-2">
            <div
              v-for="c in storageUsage.by_category"
              :key="c.category"
              class="flex items-center justify-between gap-3 border-t border-border pt-2 text-[12.5px]"
            >
              <span>{{ c.label }}<span class="ml-2 text-[11.5px] text-muted">{{ c.files }} 个文件</span></span>
              <span class="font-medium">{{ fmtStorageBytes(c.bytes) }}</span>
            </div>
            <p v-if="!storageUsage.by_category.length" class="text-[12.5px] text-muted">当前工作台还没有落盘文件。</p>
          </div>
          <div>
            <Button size="sm" @click="loadStorageUsage">刷新用量</Button>
          </div>
        </div>
      </Panel>
    </template>

    <template v-else-if="tab === 'members'">
      <Panel title="空间成员" description="新用户须先凭邀请码注册，再由拥有者按邮箱加入本空间；下面只显示本空间成员。">
        <SkeletonRows v-if="showMembersSkeleton" :count="3" />
        <div v-else class="grid gap-2">
          <div v-for="m in members" :key="m.id" class="flex flex-wrap items-center justify-between gap-2 rounded-[12px] border border-border px-3.5 py-2.5">
            <div class="min-w-0">
              <strong class="block truncate text-[13px]">{{ m.name }}</strong>
              <small class="block truncate text-[11px] text-muted">{{ m.email }}</small>
            </div>
            <div class="flex items-center gap-1.5">
              <Badge :tone="m.role === 'owner' ? 'accent' : 'muted'">{{ m.role }}</Badge>
              <Button v-if="m.role !== 'owner'" size="sm" :disabled="removingId === m.id" @click="removeMember(m)">移除</Button>
              <span v-else class="text-[11px] text-muted">不可移除</span>
            </div>
          </div>
        </div>
        <form class="mt-4 grid gap-3 border-t border-border pt-4 sm:grid-cols-[1.6fr_1fr_auto] sm:items-end" @submit.prevent="addMember">
          <Label label="成员邮箱"><Input v-model="newMember.email" type="email" placeholder="name@example.com" /></Label>
          <Label label="成员角色">
            <Select v-model="newMember.role">
              <option value="editor">editor · 可编辑</option>
              <option value="viewer">viewer · 仅查看</option>
              <option value="owner">owner · 可管理</option>
            </Select>
          </Label>
          <Button variant="primary" type="submit" :disabled="!newMember.email">添加或更新成员</Button>
        </form>
      </Panel>
    </template>

    <template v-else>
      <Panel title="兑换码与邀请" description="兑换码批次由平台管理员在后台「兑换码」维护；邀请奖励在「邀请奖励」页查看。">
        <p class="text-[12.5px] text-muted">如需兑换积分，请到「会员与积分」页使用兑换码；邀请好友的返佣记录在「邀请奖励」页。</p>
      </Panel>
      <Panel title="创建另一个工作台" description="每个工作台是一套独立工具台：阶段开关、采集规则、写作偏好、素材与稿件都分开管理。">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <p class="max-w-[46ch] text-[12px] leading-relaxed text-muted-foreground">
            建台时先选一个起点模板，六步流水线的规则会按模板预填，之后可以在「阶段与规则」里逐项改。
          </p>
          <Button variant="primary" @click="createOpen = true">＋ 新建工作台</Button>
        </div>
      </Panel>
      <WorkspaceCreateDialog v-model="createOpen" @created="onWorkspaceCreated" />
    </template>

    <Dialog v-model="deleteOpen" title="删除这套工具台" :description="`「${workspace?.name ?? ''}」的素材、稿件、封面、任务与规则会一起删除，不可恢复。`">
      <div class="grid gap-3">
        <p class="text-[12.5px] leading-relaxed text-muted-foreground">
          确认无误请输入工作台名称「{{ workspace?.name }}」，删除后当前会切回列表里的第一套。
        </p>
        <Label label="输入名称确认"><Input v-model="deleteConfirm" :placeholder="workspace?.name" /></Label>
      </div>
      <template #footer>
        <Button variant="ghost" @click="deleteOpen = false">取消</Button>
        <Button variant="destructive" :disabled="deleteConfirm !== workspace?.name || deleting" @click="deleteWorkspace">
          {{ deleting ? '删除中…' : '确认删除' }}
        </Button>
      </template>
    </Dialog>
  </div>
</template>

<script setup lang="ts">
import { Monitor, Moon, Sun } from 'lucide-vue-next';
import { cn } from '~/lib/utils';
import { platformLabel, ratiosFor, resolutionsFor, type CustomModelDef } from '~/constants/catalog';

const api = useApi();
const workspace = useWorkspace();
const workspaces = useWorkspaces();
const route = useRoute();

const tab = ref(String(route.query.tab ?? 'rules'));
const tabs = [
  { key: 'rules', label: '阶段与规则' },
  { key: 'basic', label: '基本设置' },
  { key: 'services', label: '服务连接' },
  { key: 'members', label: '空间成员' },
  { key: 'invites', label: '工作台与兑换' },
  { key: 'storage', label: '存储用量' },
];

const themes = [
  { key: 'plum', label: '书卷紫', color: 'oklch(0.47 0.19 300)' },
  { key: 'blue', label: '沉稳蓝', color: 'oklch(0.48 0.12 250)' },
  { key: 'green', label: '清爽绿', color: 'oklch(0.5 0.09 158)' },
  { key: 'amber', label: '暖琥珀', color: 'oklch(0.56 0.12 78)' },
];

const { mode, resolved, setMode } = useTheme();
const { palette, set: setPalette } = usePalette();
const modeOptions = [
  { key: 'light' as const, label: '浅色', icon: Sun },
  { key: 'dark' as const, label: '深色', icon: Moon },
  { key: 'system' as const, label: '跟随系统', icon: Monitor },
];
const paletteLabel = computed(() => themes.find((t) => t.key === palette.value)?.label ?? '书卷紫');

const questions = [
  { key: 'positioning', label: '定位', hint: '你希望这个账号被哪些人记住，因为什么？' },
  { key: 'conversion', label: '成交路径', hint: '看完内容后，受众通常从哪一步开始了解你的服务或产品？' },
  { key: 'audience', label: '受众', hint: '你主要服务哪类人？他们在什么场景会需要你的内容？' },
  { key: 'goals', label: '目标', hint: '这个阶段优先实现什么目标？' },
  { key: 'voice', label: '风格', hint: '你希望用什么语气和表达方式？' },
  { key: 'cta', label: '引导', hint: '希望读者或观众采取什么下一步行动？' },
  { key: 'limits', label: '禁区', hint: '有哪些表达、主题和隐私信息需要避开？' },
];
const fields = questions.map((q) => ({ key: q.key, label: q.label }));

const profile = ref<any>(null);
const model = ref<any>(null);
/** 采集通道状态：来自 video-intel/feed 的 channel 字段 */
const collectChannel = ref<any>(null);
const customModels = ref<CustomModelDef[]>([]);
const modelFormOpen = ref(false);
const savingModel = ref(false);
const modelForm = reactive({
  editingKey: '',
  label: '',
  usage: 'video' as 'video' | 'image',
  provider: 'jimeng',
  ratios: [] as string[],
  resolutions: [] as string[],
});
const allRatioKeys = ratiosFor('graphic').map((r) => r.key);
const videoResOptions = resolutionsFor('video', 'video').map((r) => ({ key: r.key as string, label: r.label }));
const imageResOptions = resolutionsFor('image', 'image').map((r) => ({ key: r.key as string, label: r.label }));

const openModelForm = (m?: CustomModelDef) => {
  if (m) {
    modelForm.editingKey = m.key;
    modelForm.label = m.label;
    modelForm.usage = m.usage;
    modelForm.provider = m.provider;
    modelForm.ratios = [...(m.capabilities?.ratios ?? [])];
    modelForm.resolutions = [...(m.capabilities?.resolutions ?? [])];
  } else {
    modelForm.editingKey = '';
    modelForm.label = '';
    modelForm.usage = 'video';
    modelForm.provider = 'jimeng';
    modelForm.ratios = [];
    modelForm.resolutions = [];
  }
  modelFormOpen.value = true;
};

const toggleModelCap = (field: 'ratios' | 'resolutions', value: string) => {
  const list = modelForm[field];
  modelForm[field] = list.includes(value) ? list.filter((x) => x !== value) : [...list, value];
};

const submitModelForm = async () => {
  const id = workspace.value?.id;
  if (!id) return;
  savingModel.value = true;
  try {
    const body = {
      label: modelForm.label.trim(),
      usage: modelForm.usage,
      provider: modelForm.provider.trim() || 'jimeng',
      capabilities: { ratios: modelForm.ratios, resolutions: modelForm.resolutions },
    };
    if (modelForm.editingKey) {
      await api.put(`/workspaces/${id}/models/${encodeURIComponent(modelForm.editingKey)}`, body);
      notify('模型已更新');
    } else {
      await api.post(`/workspaces/${id}/models`, body);
      notify('模型已添加');
    }
    modelFormOpen.value = false;
    await loadCustomModels();
  } catch (e: any) {
    notify(e?.message ?? '保存模型失败');
  } finally {
    savingModel.value = false;
  }
};

const removeModel = async (m: CustomModelDef) => {
  const id = workspace.value?.id;
  if (!id) return;
  try {
    await api.del(`/workspaces/${id}/models/${encodeURIComponent(m.key)}`);
    notify('模型已删除');
    await loadCustomModels();
  } catch (e: any) {
    notify(e?.message ?? '删除模型失败');
  }
};

const loadCustomModels = async () => {
  const id = workspace.value?.id;
  if (!id) return;
  try {
    const list = await api.get<any>(`/workspaces/${id}/models`);
    customModels.value = Array.isArray(list?.custom) ? list.custom : [];
  } catch { customModels.value = []; }
};

/* 存储用量（只读，边界项 6）：切到 storage 页签时懒加载自己的工作台用量 */
const storageUsage = ref<any>(null);
const storageLoading = ref(false);
const storageError = ref('');
const fmtStorageBytes = (v: unknown) => {
  const n = Number(v) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
};
const loadStorageUsage = async () => {
  const id = workspace.value?.id;
  if (!id) return;
  storageLoading.value = true;
  storageError.value = '';
  try {
    storageUsage.value = await api.get(`/workspaces/${id}/storage-usage`);
  } catch (e: any) {
    storageError.value = e?.message ?? '用量加载失败（后端存储治理接口可能尚未上线）';
  } finally {
    storageLoading.value = false;
  }
};
watch(tab, (t) => { if (t === 'storage' && !storageUsage.value) loadStorageUsage(); });
watch(() => workspace.value?.id, () => { storageUsage.value = null; if (tab.value === 'storage') loadStorageUsage(); });
onMounted(() => { if (tab.value === 'storage') loadStorageUsage(); });

const members = ref<any[]>([]);
const membersLoading = ref(false);
const showMembersSkeleton = useDeferredLoading(membersLoading);
const editorial = ref<Record<string, string>>({ positioning: '', conversion: '', audience: '', goals: '', voice: '', cta: '', limits: '' });
const answers = ref<Record<string, string>>({ account: '' });
const track = ref('');
const theme = ref('plum');
const saving = ref(false);
const savingEditorial = ref(false);
const savedHint = ref('');
const newMember = ref({ email: '', role: 'editor' });
const createOpen = ref(false);
const wsName = ref('');
const renaming = ref(false);
const duplicating = ref(false);
const deleting = ref(false);
const deleteOpen = ref(false);
const deleteConfirm = ref('');

const renameWorkspace = async () => {
  const id = workspace.value?.id;
  const name = wsName.value.trim();
  if (!id || !name) return;
  renaming.value = true;
  try {
    await api.put(`/workspaces/${id}/profile`, { track: track.value, theme: theme.value, name });
    workspace.value = { ...(workspace.value ?? {}), name };
    workspaces.value = workspaces.value.map((w: any) => (w.id === id ? { ...w, name } : w));
    notify(`已改名为「${name}」`);
  } catch (e: any) {
    notify(e.message ?? '改名失败');
  } finally {
    renaming.value = false;
  }
};

const duplicateWorkspace = async (withData: boolean) => {
  const id = workspace.value?.id;
  if (!id) return;
  duplicating.value = true;
  try {
    const ws = await api.post<any>(`/workspaces/${id}/duplicate`, { with_data: withData });
    workspaces.value = [ws, ...workspaces.value];
    notify(`已复制出「${ws.name}」，规则一样，数据各自一份`);
    await switchWorkspace(ws.id, { silent: true });
    wsName.value = ws.name;
    await load();
  } catch (e: any) {
    notify(e.message ?? '复制失败');
  } finally {
    duplicating.value = false;
  }
};

const deleteWorkspace = async () => {
  const id = workspace.value?.id;
  if (!id) return;
  deleting.value = true;
  try {
    await api.del(`/workspaces/${id}`);
    deleteOpen.value = false;
    deleteConfirm.value = '';
    const rest = workspaces.value.filter((w: any) => w.id !== id);
    workspaces.value = rest;
    if (rest.length) await switchWorkspace(rest[0].id, { silent: true });
    notify('这套工具台已删除');
    await load();
  } catch (e: any) {
    notify(e.message ?? '删除失败');
  } finally {
    deleting.value = false;
  }
};

const previewTheme = (key: string) => {
  theme.value = key;
  setPalette(key);
  savedHint.value = '配色预览中，保存后长期生效';
};

const load = async () => {
  const ws = await ensureWorkspace();
  const id = ws?.id;
  if (!id) return;
  wsName.value = ws?.name ?? '';
  membersLoading.value = true;
  try {
    try { profile.value = await api.get(`/workspaces/${id}/profile`); track.value = profile.value?.track ?? 'AI自媒体'; theme.value = profile.value?.theme ?? 'plum'; } catch { /* noop */ }
    try { model.value = await api.get(`/workspaces/${id}/model`); } catch { /* noop */ }
    // 采集通道真实状态（原来「服务连接」tab 写死「未连接」，和实际通道打架）
    try { collectChannel.value = (await api.get(`/workspaces/${id}/video-intel/feed`))?.channel ?? null; } catch { /* noop */ }
    await loadCustomModels();
    try { members.value = await api.get(`/workspaces/${id}/members`); } catch { members.value = []; }
    try {
      const ed = await api.get(`/workspaces/${id}/editorial-profile`);
      editorial.value = { ...editorial.value, ...(ed?.fields ?? {}) };
    } catch { /* noop */ }
  } finally {
    membersLoading.value = false;
  }
};

const saveProfile = async () => {
  const id = workspace.value?.id;
  saving.value = true;
  try {
    await api.put(`/workspaces/${id}/profile`, { track: track.value, theme: theme.value, name: workspace.value?.name });
    workspace.value = { ...(workspace.value ?? {}), theme: theme.value };
    savedHint.value = '已保存';
    setPalette(theme.value);
    notify('项目与配色已保存');
  } catch (e: any) {
    notify(e.message ?? '保存失败');
  } finally {
    saving.value = false;
  }
};

const saveEditorial = async () => {
  const id = workspace.value?.id;
  savingEditorial.value = true;
  try {
    await api.put(`/workspaces/${id}/editorial-profile`, { fields: editorial.value });
    notify('运营档案已保存');
  } catch (e: any) {
    notify(e.message ?? '保存失败');
  } finally {
    savingEditorial.value = false;
  }
};

const extractFields = () => {
  const text = String(answers.value.account ?? '');
  const map: Record<string, string> = { 定位: 'positioning', 受众: 'audience', 目标: 'goals', 风格: 'voice', 引导: 'cta', 禁区: 'limits', 成交路径: 'conversion' };
  const lines = text.split(/\n+/);
  let filled = 0;
  for (const line of lines) {
    const m = line.match(/^(定位|受众|目标|风格|引导|禁区|成交路径)[:：]\s*(.+)$/);
    if (m && !editorial.value[map[m[1]]]) {
      editorial.value[map[m[1]]] = m[2].trim();
      filled += 1;
    }
  }
  notify(filled ? `已填入 ${filled} 个字段` : '没有识别到「定位：」等字段行');
};

const removingId = ref('');
const removeMember = async (m: any) => {
  const id = workspace.value?.id;
  if (!id) return;
  removingId.value = m.id;
  try {
    const res = await api.del(`/workspaces/${id}/members/${m.id}`);
    members.value = Array.isArray(res) ? res : members.value.filter((x: any) => x.id !== m.id);
    notify(`已移除 ${m.name}`);
  } catch (e: any) {
    notify(e.message ?? '移除失败');
  } finally {
    removingId.value = '';
  }
};

const addMember = async () => {
  try {
    await api.put(`/workspaces/${workspace.value?.id}/members`, newMember.value);
    await load();
    notify('成员已添加');
    newMember.value = { email: '', role: 'editor' };
  } catch (e: any) {
    notify(e.message ?? '添加失败');
  }
};

const onWorkspaceCreated = async (ws: any) => {
  if (!ws?.id) return;
  workspaces.value = [ws, ...workspaces.value.filter((w: any) => w.id !== ws.id)];
  await switchWorkspace(ws.id, { silent: true });
  tab.value = 'rules';
  notify(`已创建「${ws.name}」，规则已按模板预填`);
  await load();
};

watch(() => workspace.value?.id, load);
onMounted(load);
</script>
