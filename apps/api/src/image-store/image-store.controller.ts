import { Controller, Get, NotFoundException, Param, Res } from '@nestjs/common';
import type { Response } from 'express';
import * as fs from 'node:fs';
import { ImageStoreService } from './image-store.service';

/**
 * 转存图片直链：GET /api/images/<sha256>.<ext>
 * 内容哈希命名不可枚举、文件不可变，长缓存；与封面代理同口径不校验工作台
 * （同一张公开作品图可跨工作台复用，带 sid 校验会整片破图）。
 */
@Controller('images')
export class ImageStoreController {
  constructor(private readonly svc: ImageStoreService) {}

  @Get(':name')
  serve(@Param('name') name: string, @Res() res: Response) {
    const hit = this.svc.resolveStored(name);
    if (!hit) throw new NotFoundException('图片不存在');
    res.setHeader('content-type', hit.content_type);
    res.setHeader('content-length', fs.statSync(hit.file).size);
    res.setHeader('cache-control', 'public, max-age=31536000, immutable');
    res.setHeader('x-content-type-options', 'nosniff');
    fs.createReadStream(hit.file).pipe(res);
  }
}
