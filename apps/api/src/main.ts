import 'reflect-metadata';
// 本机 homebrew node 内置 CA 链不全，显式挂系统证书链。
// 采集与封面已统一走 genesis-gateway（本机 HTTP），但这里仍保留：
// 任何对外的 HTTPS 调用（如模型 API）都可能撞上同样的 UNABLE_TO_GET_ISSUER_CERT_LOCALLY。
process.env.NODE_EXTRA_CA_CERTS ||= '/etc/ssl/cert.pem';
import * as fs from 'node:fs';
import * as path from 'node:path';

/**
 * 轻量 .env 加载：apps/api/.env 覆盖进程已有环境变量。
 *
 * ⚠️ 必须在所有业务模块之前执行。
 *
 * TypeScript 的 import 会被提升到文件顶部，编译成 CJS 后 `require("./app.module")`
 * 出现在 loadEnv() 之前——app.module 会连带加载全部 service，它们的构造函数
 * 在 env 还没写进 process.env 时就跑完了。表现是日志显示「自建网关 on」
 * （读的是别的信号）、但进程里 GATEWAY_KEY 长度为 0、每次调用都 401。
 * 所以这里用 require 动态加载，把加载时机压到 loadEnv() 之后。
 */
function loadEnv() {
  const file = path.resolve(__dirname, '../.env');
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
  }
}
loadEnv();

// 业务模块在 env 就位后才 require，见上面的注释。
/* eslint-disable @typescript-eslint/no-var-requires */
const { NestFactory } = require('@nestjs/core');
const { ValidationPipe, Logger } = require('@nestjs/common');
const cookieParser = require('cookie-parser');
const express = require('express');
const { AppModule } = require('./app.module');
const { RealtimeService } = require('./realtime/realtime.service');

async function bootstrap() {
  const app = await NestFactory.create(AppModule, {
    logger: ['error', 'warn', 'log'],
    // 手动注册 body parser：语音转写 base64 音频需 20mb（Nest 内置默认 100kb 会 413），
    // 同时保留 rawBody 供 MCP JSON-RPC 验签（签名覆盖原始 HTTP body 字节）。
    bodyParser: false,
  });
  const httpAdapter = app.getHttpAdapter().getInstance();
  httpAdapter.use(express.json({
    limit: '20mb',
    verify: (req: any, _res: any, buf: Buffer) => { req.rawBody = Buffer.from(buf); },
  }));
  httpAdapter.use(express.urlencoded({ extended: true, limit: '20mb' }));
  app.setGlobalPrefix('api');
  app.use(cookieParser());
  app.enableCors({
    origin: [/^http:\/\/localhost:\d+$/, /^http:\/\/127\.0\.0\.1:\d+$/],
    credentials: true,
  });
  app.useGlobalPipes(new ValidationPipe({ whitelist: false, transform: true }));
  const port = Number(process.env.PORT ?? 3101);
  // Socket.IO 挂同一 HTTP server（/socket.io，namespace /user /admin /ticket），不新增端口
  app.get(RealtimeService).attach(app.getHttpServer());
  await app.listen(port);
  new Logger('API').log(`listening on http://localhost:${port}/api`);
}
bootstrap();
