<template>
  <!-- 富文本块编辑：改字/调序/删块/插块；逐图洗图四档 keep/redraw/generate/upload；封面比例 -->
  <div class="grid gap-3" data-block-editor>
    <Label label="标题">
      <Input v-model="payload.title" maxlength="160" placeholder="长文标题" @input="emit('change')" />
    </Label>
    <Label label="摘要">
      <Textarea v-model="payload.digest" rows="2" maxlength="300" placeholder="摘要（分享卡与列表展示）" smart target-id="repurpose.digest" field-hint="摘要" ai-mode="polish" @input="emit('change')" />
    </Label>

    <div class="grid gap-2 rounded-[12px] border border-border p-3">
      <div class="flex flex-wrap items-center gap-2">
        <Badge tone="accent">封面</Badge>
        <Segmented v-model="cover.ratio" :options="coverRatioOptions" @update:model-value="emit('change')" />
        <span class="text-[11.5px] text-muted">公众号封面 2.35:1，次条 1:1</span>
      </div>
      <img v-if="cover.image_url" :src="cover.image_url" alt="封面" class="w-full rounded-[10px] object-cover" :style="{ aspectRatio: cover.ratio.replace(':', ' / ') }" />
      <Label label="封面提示词">
        <Textarea v-model="cover.prompt" rows="2" maxlength="1000" placeholder="封面生图提示词（可改）" @input="emit('change')" />
      </Label>
      <div class="flex flex-wrap gap-1.5" data-cover-image-actions>
        <Button size="sm" variant="outline" @click="coverAction('generate', 'local_render')">本地排版封面（免费）</Button>
        <Button size="sm" variant="outline" @click="coverAction('generate')">生图封面</Button>
        <label class="inline-flex cursor-pointer items-center rounded-[10px] border border-border px-2.5 py-1 text-[12px] hover:border-accent/50">
          上传替换
          <input type="file" accept="image/*" class="hidden" @change="uploadCover($event)" />
        </label>
      </div>
    </div>

    <article v-for="(block, i) in blocks" :key="block._key ?? i" class="grid gap-2 rounded-[12px] border border-border p-3">
      <header class="flex flex-wrap items-center gap-2">
        <Badge tone="muted">{{ blockLabel(block) }}</Badge>
        <Badge v-if="block.type === 'image'" tone="muted">{{ imageSourceLabel(block) }} · {{ statusLabel(block.status) }}</Badge>
        <span class="ml-auto flex items-center gap-1">
          <Button size="sm" variant="outline" :disabled="i === 0" title="上移" @click="move(i, -1)"><ArrowUp class="h-3.5 w-3.5" /></Button>
          <Button size="sm" variant="outline" :disabled="i === blocks.length - 1" title="下移" @click="move(i, 1)"><ArrowDown class="h-3.5 w-3.5" /></Button>
          <Button size="sm" variant="outline" title="在此块下方插入段落" @click="insert(i + 1, 'paragraph')"><Plus class="h-3.5 w-3.5" /></Button>
          <Button size="sm" variant="outline" title="删除此块" @click="remove(i)"><Trash2 class="h-3.5 w-3.5" /></Button>
        </span>
      </header>

      <template v-if="block.type === 'heading'">
        <Segmented :model-value="String(block.level ?? 2)" :options="[{ key: '2', label: '二级标题' }, { key: '3', label: '三级标题' }]" @update:model-value="block.level = Number($event); emit('change')" />
        <Input v-model="block.text" maxlength="120" placeholder="小标题" @input="emit('change')" />
      </template>
      <Textarea v-else-if="block.type === 'paragraph'" v-model="block.text" rows="4" maxlength="4000" placeholder="段落正文" @input="emit('change')" />
      <Textarea v-else-if="block.type === 'quote'" v-model="block.text" rows="2" maxlength="1000" placeholder="引用" @input="emit('change')" />
      <Textarea
        v-else-if="block.type === 'list'"
        :model-value="(block.items ?? []).join('\n')"
        rows="4"
        placeholder="列表，每行一项"
        @update:model-value="block.items = String($event).split('\n'); emit('change')"
      />
      <template v-else-if="block.type === 'image'">
        <img v-if="block.image_url" :src="block.image_url" :alt="block.caption || '配图'" class="max-h-64 w-full rounded-[10px] object-cover" />
        <p v-else class="rounded-[10px] bg-selected/50 px-3 py-6 text-center text-[12px] text-muted">配图待生成/待替换</p>
        <Label label="图注"><Input v-model="block.caption" maxlength="200" placeholder="图注" @input="emit('change')" /></Label>
        <Label label="洗图提示词"><Textarea v-model="block.prompt" rows="2" maxlength="1000" placeholder="重绘/生成提示词（可改）" @input="emit('change')" /></Label>
        <div class="flex flex-wrap gap-1.5" data-image-actions>
          <Button size="sm" :variant="block.source === 'original' ? 'primary' : 'outline'" @click="imageAction(i, 'keep')">保留原图</Button>
          <Button size="sm" :variant="block.source === 'redrawn' ? 'primary' : 'outline'" @click="imageAction(i, 'redraw')">重绘</Button>
          <Button size="sm" :variant="block.source === 'generated' ? 'primary' : 'outline'" @click="imageAction(i, 'generate')">生成新图</Button>
          <Button size="sm" variant="outline" @click="imageAction(i, 'generate', 'local_render')">本地排版图（免费）</Button>
          <label class="inline-flex cursor-pointer items-center rounded-[10px] border border-border px-2.5 py-1 text-[12px] hover:border-accent/50">
            上传替换
            <input type="file" accept="image/*" class="hidden" @change="uploadImage(i, $event)" />
          </label>
        </div>
        <p class="text-[11px] leading-relaxed text-muted">原图默认不直接搬运；保留原图请确认有权使用。重绘/生成新图的生图通道尚未接通，点击会明示未接通且不扣费；本地排版图与上传替换免费可用。</p>
      </template>
      <div v-else-if="block.type === 'divider'" class="border-t border-dashed border-border" />
      <p v-if="block.error" class="text-[11.5px] text-danger">{{ block.error }}</p>
    </article>

    <div class="flex flex-wrap items-center gap-2">
      <Select v-model="insertType" class="w-auto">
        <option value="paragraph">段落</option>
        <option value="heading">小标题</option>
        <option value="quote">引用</option>
        <option value="list">列表</option>
        <option value="image">配图</option>
        <option value="divider">分隔线</option>
      </Select>
      <Button size="sm" variant="outline" @click="insert(blocks.length, insertType)"><Plus class="h-3.5 w-3.5" />插入块</Button>
      <span class="text-[11.5px] text-muted">共 {{ blocks.length }} 块 · 编辑实时同步右侧预览，自动保存</span>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-vue-next';

const props = defineProps<{
  /** payload: { title, digest, cover:{image_url,prompt,ratio}, blocks[] } */
  payload: Record<string, any>;
}>();

const emit = defineEmits<{
  change: [];
  'image-action': [{ block_index: number | 'cover'; action: 'keep' | 'redraw' | 'generate' | 'upload'; mode?: string; image_url?: string; prompt?: string }];
}>();

const insertType = ref('paragraph');
const coverRatioOptions = [
  { key: '2.35:1', label: '2.35:1' },
  { key: '1:1', label: '1:1' },
  { key: '3:4', label: '3:4' },
];
const cover = computed(() => {
  if (!props.payload.cover || typeof props.payload.cover !== 'object') props.payload.cover = { image_url: '', prompt: '', ratio: '2.35:1' };
  if (!props.payload.cover.ratio) props.payload.cover.ratio = '2.35:1';
  return props.payload.cover;
});
const blocks = computed<any[]>(() => {
  if (!Array.isArray(props.payload.blocks)) props.payload.blocks = [];
  return props.payload.blocks;
});
const blockLabel = (b: any) => ({ heading: '小标题', paragraph: '段落', quote: '引用', list: '列表', image: '配图', divider: '分隔线' } as Record<string, string>)[b.type] ?? b.type;
const statusLabel = (s: string) => ({ planned: '待处理', generating: '生成中', ready: '已就绪', failed: '失败' } as Record<string, string>)[s] ?? '待处理';
const imageSourceLabel = (b: any) => ({ original: '原图', redrawn: '重绘', generated: '生成图', uploaded: '上传图' } as Record<string, string>)[b.source] ?? '未定';

const blankBlock = (type: string) => {
  const base: any = { _key: `b-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, type };
  if (type === 'heading') Object.assign(base, { level: 2, text: '' });
  else if (type === 'list') base.items = [''];
  else if (type === 'image') Object.assign(base, { image_url: '', caption: '', prompt: '', source: 'generated', status: 'planned' });
  else if (type !== 'divider') base.text = '';
  return base;
};
const insert = (at: number, type: string) => { blocks.value.splice(at, 0, blankBlock(type)); emit('change'); };
const remove = (i: number) => { blocks.value.splice(i, 1); emit('change'); };
const move = (i: number, dir: number) => {
  const j = i + dir;
  if (j < 0 || j >= blocks.value.length) return;
  const [b] = blocks.value.splice(i, 1);
  blocks.value.splice(j, 0, b);
  emit('change');
};
const imageAction = (i: number, action: 'keep' | 'redraw' | 'generate', mode?: string) => {
  const block = blocks.value[i];
  // 不做乐观改状态：后端落图后父页回读真相；501 时本地不留假状态
  emit('image-action', {
    block_index: i,
    action,
    mode,
    image_url: action === 'keep' ? block.image_url : undefined,
    prompt: block.prompt || block.caption || undefined,
  });
};
const coverAction = (action: 'generate', mode?: string) => {
  emit('image-action', { block_index: 'cover', action, mode, prompt: cover.value.prompt || props.payload.title || undefined });
};
const readUpload = (file: File, done: (dataUrl: string) => void) => {
  if (file.size > 1500000) { notify('图片超过 1.5MB，请压缩后再上传替换'); return; }
  const reader = new FileReader();
  reader.onload = () => done(String(reader.result ?? ''));
  reader.readAsDataURL(file);
};
const uploadCover = (ev: Event) => {
  const file = (ev.target as HTMLInputElement).files?.[0];
  if (!file) return;
  readUpload(file, (dataUrl) => emit('image-action', { block_index: 'cover', action: 'upload', image_url: dataUrl }));
};
const uploadImage = (i: number, ev: Event) => {
  const file = (ev.target as HTMLInputElement).files?.[0];
  if (!file) return;
  const block = blocks.value[i];
  readUpload(file, (dataUrl) => {
    emit('image-action', { block_index: i, action: 'upload', image_url: dataUrl, prompt: block.prompt || undefined });
  });
};
</script>
