import { Controller, Get, Param, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import * as fs from 'node:fs';
import { PublishService } from './publish.service';

/**
 * 匿名媒体直链：/api/publish/media/:token
 *
 * 为什么单独开公开路由：MultiPost 的平台 inject 函数在创作者平台页面上下文里 fetch(file.url)，
 * 不携带元弈梦媒的 sid cookie；全局 CORS 只放行 localhost，平台页来源也过不了。
 * 因此这里用 HMAC 签名 + 30 分钟有效期做访问控制，并手动设置 `Access-Control-Allow-Origin: *`。
 * WorkspaceGuard 只匹配 /api/workspaces/*，本路由天然绕过成员校验（也不需要）。
 */
@Controller('publish')
export class PublishPublicController {
  constructor(private readonly svc: PublishService) {}

  @Get('media/:token')
  media(@Param('token') token: string, @Req() req: Request, @Res() res: Response) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Range');
    res.setHeader('Access-Control-Expose-Headers', 'Content-Range, Content-Length, Accept-Ranges');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.setHeader('Cache-Control', 'no-store');

    const { file, contentType } = this.svc.resolveMedia(token);
    const stat = fs.statSync(file);
    res.setHeader('accept-ranges', 'bytes');
    res.setHeader('content-type', contentType);

    if (req.method === 'HEAD') {
      res.status(200);
      res.setHeader('content-length', stat.size);
      res.end();
      return;
    }
    const range = req.headers.range;
    if (range) {
      const m = String(range).match(/bytes=(\d*)-(\d*)/);
      if (m) {
        let start = m[1] ? Number(m[1]) : 0;
        let end = m[2] ? Number(m[2]) : stat.size - 1;
        if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start > end || start >= stat.size) {
          res.status(416).setHeader('content-range', `bytes */${stat.size}`).end();
          return;
        }
        end = Math.min(end, stat.size - 1);
        res.status(206);
        res.setHeader('content-range', `bytes ${start}-${end}/${stat.size}`);
        res.setHeader('content-length', end - start + 1);
        fs.createReadStream(file, { start, end }).pipe(res);
        return;
      }
    }
    res.status(200);
    res.setHeader('content-length', stat.size);
    fs.createReadStream(file).pipe(res);
  }
}
