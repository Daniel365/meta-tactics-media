import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  ImageStoreService, isPrivateHost, isStoredImageUrl, isTransferableImageUrl,
  rewriteImageUrls, sniffImageType,
} from './image-store.service';

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('fake-png-body')]);
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('fake-jpg-body')]);
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'image-store-spec-'));

test('嗅探与地址判定：图片类型、已转存、内网拦截', () => {
  assert.equal(sniffImageType(PNG)?.ext, 'png');
  assert.equal(sniffImageType(JPG)?.ext, 'jpg');
  assert.equal(sniffImageType(Buffer.from('<svg onload=1>')), null);
  assert.equal(isStoredImageUrl(`/api/images/${'a'.repeat(64)}.png`), true);
  assert.equal(isStoredImageUrl('/api/images/../secret.png'), false);
  assert.equal(isPrivateHost('127.0.0.1'), true);
  assert.equal(isPrivateHost('192.168.1.8'), true);
  assert.equal(isPrivateHost('172.20.0.1'), true);
  assert.equal(isPrivateHost('localhost'), true);
  assert.equal(isPrivateHost('mmbiz.qpic.cn'), false);
  assert.equal(isTransferableImageUrl('https://mmbiz.qpic.cn/x/0?wx_fmt=jpeg'), true);
  assert.equal(isTransferableImageUrl('http://127.0.0.1:3101/api/x'), false);
  assert.equal(isTransferableImageUrl('javascript:alert(1)'), false);
});

test('转存：成功落盘给稳定地址，失败/超限/内网保留外链不抛错', async () => {
  const dir = tmpDir();
  const svc = new ImageStoreService();
  const fetch_one = async (url: string) => {
    if (url.includes('good')) return PNG;
    if (url.includes('big')) return Buffer.concat([PNG, Buffer.alloc(64)]);
    throw new Error('HTTP 403');
  };
  const got = await svc.transfer([
    'https://mmbiz.qpic.cn/good/0',
    'https://mmbiz.qpic.cn/good/0',
    'https://mmbiz.qpic.cn/dead/0',
    'https://mmbiz.qpic.cn/big/0',
    'http://192.168.1.8/evil.png',
    `/api/images/${'b'.repeat(64)}.jpg`,
  ], { dir, fetch_one, max_bytes: 32 });
  assert.equal(got.total_count, 5);
  assert.equal(got.transferred_count, 1);
  assert.equal(got.already_stored_count, 1);
  assert.equal(got.kept_external_count, 3);
  const stored = got.map['https://mmbiz.qpic.cn/good/0'];
  assert.match(stored, /^\/api\/images\/[a-f0-9]{64}\.png$/);
  assert.equal(fs.existsSync(path.join(dir, path.basename(stored))), true);
  assert.equal(got.map['https://mmbiz.qpic.cn/dead/0'], undefined);
});

test('转存：单篇上限截断，超额保留外链', async () => {
  const dir = tmpDir();
  const svc = new ImageStoreService();
  const got = await svc.transfer(
    ['https://img.example.com/1.png', 'https://img.example.com/2.png', 'https://img.example.com/3.png'],
    { dir, max_count: 2, fetch_one: async () => JPG },
  );
  assert.equal(got.transferred_count, 2);
  assert.equal(got.kept_external_count, 1);
  // 同内容去重：两张同字节只落一个文件、同一地址
  assert.equal(got.map['https://img.example.com/1.png'], got.map['https://img.example.com/2.png']);
  assert.equal(fs.readdirSync(dir).length, 1);
});

test('改写：blocks 资产换转存地址并保留 original_url，未转存不动', () => {
  const blocks = [
    { type: 'paragraph', text: '正文' },
    { type: 'image', asset: { url: 'https://mmbiz.qpic.cn/a/0', source: 'manual_paste' }, caption: null },
    { type: 'image', asset: { url: 'https://mmbiz.qpic.cn/dead/0', source: 'manual_paste' }, caption: null },
  ];
  const stored = `/api/images/${'c'.repeat(64)}.jpg`;
  const out = rewriteImageUrls(blocks, { 'https://mmbiz.qpic.cn/a/0': stored }) as any[];
  assert.equal(out[1].asset.url, stored);
  assert.equal(out[1].asset.original_url, 'https://mmbiz.qpic.cn/a/0');
  assert.equal(out[2].asset.url, 'https://mmbiz.qpic.cn/dead/0');
  assert.equal(out[2].asset.original_url, undefined);
  assert.equal(blocks[1].asset.url, 'https://mmbiz.qpic.cn/a/0');
});
