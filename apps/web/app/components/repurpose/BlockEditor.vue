<template>
  <div class="grid gap-3" data-block-editor>
    <Label label="标题"><Input v-model="payload.title" maxlength="160" placeholder="长文标题" @input="emit('change')" /></Label>
    <Label label="摘要"><Textarea v-model="payload.digest" rows="2" maxlength="300" placeholder="摘要（分享卡与列表展示，60~120 字）" smart target-id="repurpose.digest" field-hint="摘要" ai-mode="polish" @input="emit('change')" /></Label>
    <p v-if="!String(payload.digest ?? '').trim()" class="text-[11.5px] text-danger">摘要为空：重新生成会自动产出，或在这里手动补写。</p>
    <div class="grid gap-2 rounded-[12px] border border-border p-3">
      <div class="flex flex-wrap items-center gap-2">
        <Badge tone="accent">封面</Badge>
        <Segmented v-model="cover.ratio" :options="coverRatioOptions" @update:model-value="emit('change')" />
        <span class="text-[11.5px] text-muted">公众号封面 2.35:1，次条 1:1</span>
      </div>
      <img v-if="cover.image_url" :src="cover.image_url" alt="封面" class="w-full rounded-[10px] object-cover" :style="{ aspectRatio: cover.ratio.replace(':', ' / ') }" />
      <Label label="封面提示词"><Textarea v-model="cover.prompt" rows="3" maxlength="1000" placeholder="封面生图提示词（生成时自动产出，可改）" @input="emit('change')" /></Label>
      <div class="flex flex-wrap gap-1.5" data-cover-image-actions>
        <Button size="sm" variant="outline" @click="coverAction('generate', 'local_render')">本地排版封面（免费）</Button>
        <Button size="sm" variant="outline" @click="coverAction('generate')">生图封面</Button>
        <label class="inline-flex cursor-pointer items-center rounded-[10px] border border-border px-2.5 py-1 text-[12px] hover:border-accent/50">上传替换<input type="file" accept="image/*" class="hidden" @change="uploadCover($event)" /></label>
      </div>
    </div>
    <div class="overflow-hidden rounded-[12px] border border-border" data-rich-editor>
      <div class="flex flex-wrap items-center gap-1 border-b border-border bg-card px-2 py-1.5" data-rich-toolbar>
        <button v-for="t in tools" :key="t.key" type="button" :title="t.label" :class="toolCls(t.active?.())" @click="t.run()"><component :is="t.icon" class="h-3.5 w-3.5" /></button>
        <span class="mx-1 h-4 w-px bg-border" />
        <label class="inline-flex cursor-pointer items-center rounded-[8px] px-2 py-1 text-muted hover:bg-selected/60" title="插入图片"><ImagePlus class="h-3.5 w-3.5" /><input type="file" accept="image/*" class="hidden" @change="insertImageFile($event)" /></label>
        <span class="ml-auto"><Button size="sm" variant="outline" @click="copyWechatHtml">复制到公众号</Button></span>
      </div>
      <ClientOnly>
        <EditorContent v-if="editor" :editor="editor" class="rich-body" />
        <p v-else class="px-4 py-10 text-center text-[12px] text-muted">编辑器加载中…</p>
      </ClientOnly>
    </div>
    <p class="text-[11.5px] text-muted">正文所见即所得编辑，自动保存；「复制到公众号」带内联样式，粘贴到公众号后台不丢排版。知乎/头条/百家号同样可粘贴，平台按自身规则过滤样式。</p>
    <div v-if="imageBlocks.length" class="grid gap-2">
      <p class="text-[12px] font-semibold">配图（逐张洗图）</p>
      <article v-for="{ block, index } in imageBlocks" :key="index" class="grid gap-2 rounded-[12px] border border-border p-3">
        <header class="flex flex-wrap items-center gap-2"><Badge tone="muted">配图 {{ index + 1 }}</Badge><Badge tone="muted">{{ imageSourceLabel(block) }} · {{ statusLabel(block.status) }}</Badge></header>
        <img v-if="block.image_url" :src="block.image_url" :alt="block.caption || '配图'" class="max-h-64 w-full rounded-[10px] object-cover" />
        <p v-else class="rounded-[10px] bg-selected/50 px-3 py-6 text-center text-[12px] text-muted">配图待生成/待替换</p>
        <Label label="图注"><Input v-model="block.caption" maxlength="200" placeholder="图注" @input="emit('change')" /></Label>
        <Label label="洗图提示词"><Textarea v-model="block.prompt" rows="2" maxlength="1000" placeholder="重绘/生成提示词（可改）" @input="emit('change')" /></Label>
        <div class="flex flex-wrap gap-1.5" data-image-actions>
          <Button size="sm" :variant="block.source === 'original' ? 'primary' : 'outline'" @click="imageAction(index, 'keep')">保留原图</Button>
          <Button size="sm" :variant="block.source === 'redrawn' ? 'primary' : 'outline'" @click="imageAction(index, 'redraw')">重绘</Button>
          <Button size="sm" :variant="block.source === 'generated' ? 'primary' : 'outline'" @click="imageAction(index, 'generate')">生成新图</Button>
          <Button size="sm" variant="outline" @click="imageAction(index, 'generate', 'local_render')">本地排版图（免费）</Button>
          <label class="inline-flex cursor-pointer items-center rounded-[10px] border border-border px-2.5 py-1 text-[12px] hover:border-accent/50">上传替换<input type="file" accept="image/*" class="hidden" @change="uploadImage(index, $event)" /></label>
        </div>
        <p v-if="block.error" class="text-[11.5px] text-danger">{{ block.error }}</p>
      </article>
      <p class="text-[11px] leading-relaxed text-muted">原图默认不直接搬运；保留原图请确认有权使用。生图通道尚未接通时点击会明示且不扣费；本地排版图与上传替换免费可用。</p>
    </div>
  </div>
</template>

<script setup lang="ts">
import { AlignCenter, AlignLeft, Bold, Heading2, Heading3, ImagePlus, Italic, Link2, List, ListOrdered, Minus, Quote, Redo2, Strikethrough, Underline as UnderlineIcon, Undo2 } from 'lucide-vue-next';
import { EditorContent, useEditor } from '@tiptap/vue-3';
import StarterKit from '@tiptap/starter-kit';
import Image from '@tiptap/extension-image';
import TextAlign from '@tiptap/extension-text-align';

const props = defineProps<{ payload: Record<string, any> }>();
const emit = defineEmits<{
  change: [];
  'image-action': [{ block_index: number | 'cover'; action: 'keep' | 'redraw' | 'generate' | 'upload'; mode?: string; image_url?: string; prompt?: string }];
}>();
const coverRatioOptions = [{ key: '2.35:1', label: '2.35:1' }, { key: '1:1', label: '1:1' }, { key: '3:4', label: '3:4' }];
const cover = computed(() => {
  if (!props.payload.cover || typeof props.payload.cover !== 'object') props.payload.cover = { image_url: '', prompt: '', ratio: '2.35:1' };
  if (!props.payload.cover.ratio) props.payload.cover.ratio = '2.35:1';
  return props.payload.cover;
});
const blocks = computed<any[]>(() => { if (!Array.isArray(props.payload.blocks)) props.payload.blocks = []; return props.payload.blocks; });
const imageBlocks = computed(() => blocks.value.map((block, index) => ({ block, index })).filter(({ block }) => block.type === 'image'));
const statusLabel = (s: string) => ({ planned: '待处理', generating: '生成中', ready: '已就绪', failed: '失败' } as Record<string, string>)[s] ?? '待处理';
const imageSourceLabel = (b: any) => ({ original: '原图', redrawn: '重绘', generated: '生成图', uploaded: '上传图' } as Record<string, string>)[b.source] ?? '未定';
const esc = (s: any) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const blocksToHtml = (list: any[]): string => list.map((b) => {
  switch (b.type) {
    case 'heading': return b.level === 3 ? `<h3>${esc(b.text)}</h3>` : `<h2>${esc(b.text)}</h2>`;
    case 'quote': return `<blockquote><p>${esc(b.text)}</p></blockquote>`;
    case 'list': return `<ol>${(b.items ?? []).map((it: string) => `<li>${esc(it)}</li>`).join('')}</ol>`;
    case 'divider': return '<hr>';
    case 'image': return b.image_url ? `<img src="${esc(b.image_url)}" alt="${esc(b.caption ?? '')}">` : '';
    default: return `<p>${esc(b.text)}</p>`;
  }
}).join('') || '<p></p>';
const htmlToTextBlocks = (html: string): any[] => {
  if (!import.meta.client) return [];
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const out: any[] = [];
  doc.body.childNodes.forEach((node) => {
    const el = node as HTMLElement; const tag = el.tagName?.toLowerCase(); const text = (el.textContent ?? '').trim();
    if (tag === 'h2' || tag === 'h1') { if (text) out.push({ type: 'heading', level: 2, text }); }
    else if (tag === 'h3' || tag === 'h4') { if (text) out.push({ type: 'heading', level: 3, text }); }
    else if (tag === 'blockquote') { if (text) out.push({ type: 'quote', text }); }
    else if (tag === 'ul' || tag === 'ol') { const items = Array.from(el.querySelectorAll('li')).map((li) => (li.textContent ?? '').trim()).filter(Boolean); if (items.length) out.push({ type: 'list', items }); }
    else if (tag === 'hr') out.push({ type: 'divider' });
    else if (tag === 'img') { /* 图片块按原位置保留 */ }
    else if (text) out.push({ type: 'paragraph', text });
  });
  return out;
};
const mergeBlocks = (oldBlocks: any[], textBlocks: any[]): any[] => {
  const queue = [...textBlocks];
  const merged = oldBlocks.map((b) => (b.type === 'image' ? b : queue.shift() ?? b)).filter(Boolean);
  return [...merged, ...queue];
};
let lastHtml = String(props.payload.html ?? '').trim() || blocksToHtml(blocks.value);
const editor = useEditor({
  content: lastHtml,
  extensions: [StarterKit.configure({ heading: { levels: [2, 3] } }), Image.configure({ inline: false }), TextAlign.configure({ types: ['heading', 'paragraph'] })],
  editorProps: { attributes: { class: 'rich-content' } },
  onUpdate: () => {
    const ed = editor.value; if (!ed) return;
    const html = ed.getHTML(); if (html === lastHtml) return;
    lastHtml = html; props.payload.html = html;
    props.payload.blocks = mergeBlocks(blocks.value, htmlToTextBlocks(html));
    emit('change');
  },
});
watch(() => props.payload, (p) => {
  const html = String(p?.html ?? '').trim() || blocksToHtml(Array.isArray(p?.blocks) ? p.blocks : []);
  if (editor.value && html !== lastHtml && !editor.value.isFocused) { lastHtml = html; editor.value.commands.setContent(html, { emitUpdate: false }); }
});
onBeforeUnmount(() => editor.value?.destroy());
const chain = () => editor.value?.chain().focus();
const toolCls = (active?: boolean) => ['inline-flex items-center rounded-[8px] px-2 py-1 text-muted hover:bg-selected/60', active ? 'bg-selected text-accent' : ''].join(' ');
const tools = computed(() => {
  const ed = editor.value;
  const on = (name: any, attrs?: any) => () => !!ed?.isActive(name, attrs);
  return [
    { key: 'h2', label: '二级标题', icon: Heading2, active: on('heading', { level: 2 }), run: () => chain()?.toggleHeading({ level: 2 }).run() },
    { key: 'h3', label: '三级标题', icon: Heading3, active: on('heading', { level: 3 }), run: () => chain()?.toggleHeading({ level: 3 }).run() },
    { key: 'bold', label: '加粗', icon: Bold, active: on('bold'), run: () => chain()?.toggleBold().run() },
    { key: 'italic', label: '斜体', icon: Italic, active: on('italic'), run: () => chain()?.toggleItalic().run() },
    { key: 'underline', label: '下划线', icon: UnderlineIcon, active: on('underline'), run: () => chain()?.toggleUnderline().run() },
    { key: 'strike', label: '删除线', icon: Strikethrough, active: on('strike'), run: () => chain()?.toggleStrike().run() },
    { key: 'quote', label: '引用', icon: Quote, active: on('blockquote'), run: () => chain()?.toggleBlockquote().run() },
    { key: 'ul', label: '无序列表', icon: List, active: on('bulletList'), run: () => chain()?.toggleBulletList().run() },
    { key: 'ol', label: '有序列表', icon: ListOrdered, active: on('orderedList'), run: () => chain()?.toggleOrderedList().run() },
    { key: 'left', label: '左对齐', icon: AlignLeft, active: on({ textAlign: 'left' }), run: () => chain()?.setTextAlign('left').run() },
    { key: 'center', label: '居中', icon: AlignCenter, active: on({ textAlign: 'center' }), run: () => chain()?.setTextAlign('center').run() },
    { key: 'hr', label: '分隔线', icon: Minus, run: () => chain()?.setHorizontalRule().run() },
    { key: 'link', label: '链接', icon: Link2, active: on('link'), run: () => { const url = window.prompt('链接地址（公众号外链不可点）', ed?.getAttributes('link').href ?? 'https://'); if (url === null) return; if (!url.trim()) chain()?.unsetLink().run(); else chain()?.setLink({ href: url.trim() }).run(); } },
    { key: 'undo', label: '撤销', icon: Undo2, run: () => chain()?.undo().run() },
    { key: 'redo', label: '重做', icon: Redo2, run: () => chain()?.redo().run() },
  ];
});
const copyWechatHtml = async () => {
  const ed = editor.value; if (!ed) return;
  const styles: Record<string, string> = {
    h2: 'font-size:19px;margin:32px 0 10px;padding-left:10px;border-left:4px solid #c96f4a;color:#c96f4a;line-height:1.5',
    h3: 'font-size:17px;margin:26px 0 8px;color:#2b2620;line-height:1.5',
    p: 'margin:0 0 16px;font-size:16px;line-height:1.9;color:#2b2b2b',
    blockquote: 'margin:20px 0;padding:12px 16px;background:#f3ead9;border-left:3px solid #c96f4a;color:#555;line-height:1.8',
    ul: 'margin:0 0 16px;padding-left:22px;line-height:1.9', ol: 'margin:0 0 16px;padding-left:22px;line-height:1.9',
    li: 'margin:0 0 8px;font-size:16px;line-height:1.9',
    img: 'max-width:100%;border-radius:8px;display:block;margin:20px auto',
    hr: 'border:none;border-top:1px solid #e5e0d8;margin:28px 0', a: 'color:#c96f4a;text-decoration:none',
  };
  const doc = new DOMParser().parseFromString(ed.getHTML(), 'text/html');
  doc.body.querySelectorAll('*').forEach((el) => {
    const tag = el.tagName.toLowerCase();
    if (styles[tag]) el.setAttribute('style', styles[tag]);
    el.removeAttribute('class');
    Array.from(el.attributes).filter((a) => a.name.startsWith('data-')).forEach((a) => el.removeAttribute(a.name));
  });
  const html = `<section style="font-family:-apple-system,'PingFang SC','Microsoft YaHei',sans-serif">${doc.body.innerHTML}</section>`;
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'text/html': new Blob([html], { type: 'text/html' }), 'text/plain': new Blob([ed.getText()], { type: 'text/plain' }) })]);
    notify('已复制，去公众号后台粘贴即可');
  } catch { await navigator.clipboard.writeText(html); notify('富文本复制被浏览器拦截，已复制 HTML 源码'); }
};
const imageAction = (i: number, action: 'keep' | 'redraw' | 'generate', mode?: string) => {
  const block = blocks.value[i];
  emit('image-action', { block_index: i, action, mode, image_url: action === 'keep' ? block.image_url : undefined, prompt: block.prompt || block.caption || undefined });
};
const coverAction = (action: 'generate', mode?: string) => emit('image-action', { block_index: 'cover', action, mode, prompt: cover.value.prompt || props.payload.title || undefined });
const readUpload = (file: File, done: (dataUrl: string) => void) => {
  if (file.size > 1500000) { notify('图片超过 1.5MB，请压缩后再上传替换'); return; }
  const reader = new FileReader(); reader.onload = () => done(String(reader.result ?? '')); reader.readAsDataURL(file);
};
const uploadCover = (ev: Event) => { const f = (ev.target as HTMLInputElement).files?.[0]; if (f) readUpload(f, (u) => emit('image-action', { block_index: 'cover', action: 'upload', image_url: u })); };
const uploadImage = (i: number, ev: Event) => { const f = (ev.target as HTMLInputElement).files?.[0]; const b = blocks.value[i]; if (f) readUpload(f, (u) => emit('image-action', { block_index: i, action: 'upload', image_url: u, prompt: b.prompt || undefined })); };
const insertImageFile = (ev: Event) => { const f = (ev.target as HTMLInputElement).files?.[0]; if (f) readUpload(f, (u) => chain()?.setImage({ src: u }).run()); };
</script>

<style scoped>
.rich-body :deep(.rich-content) { min-height: 420px; max-height: 70vh; overflow-y: auto; padding: 20px 22px; font-size: 16px; line-height: 1.9; outline: none; }
.rich-body :deep(.rich-content h2) { font-size: 19px; margin: 28px 0 10px; padding-left: 10px; border-left: 4px solid #c96f4a; color: #c96f4a; line-height: 1.5; }
.rich-body :deep(.rich-content h3) { font-size: 17px; margin: 22px 0 8px; line-height: 1.5; }
.rich-body :deep(.rich-content p) { margin: 0 0 16px; }
.rich-body :deep(.rich-content blockquote) { margin: 20px 0; padding: 12px 16px; background: rgb(127 127 127 / 0.08); border-left: 3px solid #c96f4a; }
.rich-body :deep(.rich-content ul), .rich-body :deep(.rich-content ol) { margin: 0 0 16px; padding-left: 22px; }
.rich-body :deep(.rich-content img) { max-width: 100%; border-radius: 8px; display: block; margin: 20px auto; }
.rich-body :deep(.rich-content hr) { border: none; border-top: 1px solid rgb(127 127 127 / 0.25); margin: 28px 0; }
.rich-body :deep(.rich-content a) { color: #c96f4a; }
</style>
