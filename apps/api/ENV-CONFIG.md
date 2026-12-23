# 元弈梦媒配置维护口径

所有运行时配置统一在后台（3102）「配置中心」专门页维护；`.env` 只留引导项，
以及运行时项的回落默认值（可选，不填则用代码默认值）。

## 优先级与来源

`页面覆盖（DB） > 环境变量（env 回落） > 代码默认值`

配置中心每项明示来源：`页面覆盖 / 环境变量 <变量名> / 默认值`。
在页面保存即覆盖 env；清空（动态配置）或重置（env 型配置）即回落 env。
敏感项加密落库（AES-256-GCM，主密钥 `CONFIG_MASTER_KEY`），后台只回掩码、只写不读明文。

## 引导项（只能放 .env，改后重启）

| 变量 | 说明 |
|---|---|
| `PORT` | 后端端口，默认 3101 |
| `DATABASE_PATH` | SQLite 文件位置（打开 DB 前就需要） |
| `CONFIG_MASTER_KEY` | 敏感配置加密主密钥；改动使已加密配置无法解密 |
| `SECRET_ENCRYPTION_KEY` | BYOK 等用户密钥加密主密钥；改动使存量密文无法解密 |
| `APP_ENV` | dev / production |
| `ADMIN_INITIAL_PASSWORD` | 仅首次初始化管理员时使用 |
| `NODE_EXTRA_CA_CERTS` | Node 出站 HTTPS 证书链，启动期生效 |

配置中心底部只读明示这些项是否已配置，不回显值。

## 运行时配置（配置中心维护，env 仅回落）

- 动态配置（点分键，版本化可回滚）：支付（专页）、邀请分佣、站点、积分/会员、
  功能开关、安全、网关、风控，以及原散落 env 直读迁入的
  模型 Codex、本机 Agent、Python Harness、内部通道密钥/白名单/Scope、
  采集自动抓取/种子、转写、Python/yt-dlp/插件、发布媒体密钥/前台端口、
  即梦/MuseTalk、GitHub Token、邮件 SMTP 与找回密码限流（`mail.*`，
  env 回落 `SMTP_ENABLED/HOST/PORT/SECURE/USER/PASS/FROM`，密码加密脱敏）、
  后台站点域名（`site.admin_domain`，拼管理员找回链接）等。schema 注册表见
  `src/config-center/config-schemas.ts`，每项 `env` 字段即回落变量名。
- env 型配置（旧注册表分组）：模型网关（OPENAI_*）、指纹浏览器、
  网关旧地址/密钥（GATEWAY_*，动态 `gateway.*` 优先）、采集日预算、
  自动采集调度。注册表见 `src/system/config.registry.ts`。
- 标「改后需重启」的项为构造期/启动期读取（如转写 worker、插件目录、
  启动自动采集），其余保存后热生效。

## 新增配置项

1. 动态配置：往 `CONFIG_SCHEMAS` 加一行（key/component/label/desc/type/
   defaultValue，敏感加 `secret: true`，有旧 env 加 `env: 'XXX'`），
   读取方用 `DynamicConfigService` 或 `runtime-config` 桥现读，不要直读 `process.env`。
2. env 型配置：往 `CONFIG_ITEMS` 加一行，读取方走 `ConfigService.get()`。
