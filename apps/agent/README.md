# MetaDream AI Agent（FastAPI）

元弈梦媒的无状态 AI 推理微服务。职责边界见 `/Applications/MyMedia/project/media-work/docs/AI_AGENT_LANDING_PLAN.md`。

## 铁律

1. **Python 不直写业务库**。一切写操作（collect / generateDraft / produceVideo / saveDraft …）经 `BffMcpClient` 回呼 NestJS 的 MCP 门面，由 NestJS 做幂等 / 审批 / 权限 / 熔断 / 审计 / 落库。
2. **NestJS 是业务状态唯一写者**，Saga 持久循环（BullMQ + Redis）在 NestJS 侧；本服务只做无状态推理 + tool calling 编排。
3. **双鉴权**：入站校验用户票据 + HMAC 服务签名（与 TS `backendSigner.ts` / `userTicket.ts` 逐字节一致）；出站回呼同样双签。
4. **confirmRequired 是应用层流程**：模型照常出 call，服务端返回 `need_confirm` + 一次性 approvalId，用户确认后消费令牌续跑。

## 目录

```
app/
  config.py             Settings（import-time 无快照，生产缺密钥 fail-closed）
  main.py               FastAPI 入口
  schemas/agentic.py    Pydantic 契约镜像（对齐 TS schema.ts）
  tools/registry.py     20 工具白名单：schema / 校验 / 分发 / 中文别名
  mcp/client.py         JSON-RPC 门面：tools/call + approval.create/consume + 幂等键
  retrieval/sag2.py     SAG2 零向量多跳检索（SQLite FTS5 + BM25 + 本地 rerank）
  services/llm.py       OpenAI-compatible 客户端（tool_calls / SSE delta 累积）
  services/agentic.py   AgentLoop：多轮 / 只读并行写串行 / 错误回灌 / 熔断
  security/signer.py    双鉴权签名与验签
  api/routes.py         /ai/chat、/ai/confirm、/ai/harness/decide、/retrieval/*
```

## 本地运行

```bash
cd apps/agent
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt

APP_ENV=dev \
OPENAI_BASE_URL=https://your-llm-gateway/v1 \
OPENAI_API_KEY=xxx \
OPENAI_MODEL=doubao-seed-2-1-pro-260915 \
BFF_BASE_URL=http://127.0.0.1:3101 \
BACKEND_API_KEY=shared-secret \
.venv/bin/python -m uvicorn app.main:app --host 127.0.0.1 --port 3103
```

Python 3.9 需 `eval_type_backport`（已在 requirements）。jieba 可选：缺失时 SAG2 中文分词降级为 CJK 单字 + ASCII 词，仍可运行。

## 接口

- `POST /api/ai/chat` — 多轮 tool calling（`stream:true` 走 SSE：step / confirm_required / done 事件）
- `POST /api/ai/confirm` — 一次性令牌消费后续跑写工具
- `POST /api/ai/harness/decide` — NestJS BullMQ Harness 单步决策（max_turns=1，Python 无状态）
- `POST /api/retrieval/index` / `GET /api/retrieval/search` — SAG2 索引与检索
- `GET /api/health` — 健康检查

## 环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `APP_ENV` | `dev` | `prod`/`production` 时缺密钥 fail-closed |
| `AI_API_PREFIX` | `/api` | 路由前缀（与 NestJS BFF 一致） |
| `BACKEND_API_KEY` | — | 服务级 HMAC 密钥（与 NestJS 共享） |
| `SERVICE_USER_TICKET_SECRET` | — | 用户票据密钥（与 NestJS 共享） |
| `SIGNATURE_WINDOW_SECONDS` | `300` | 签名时间窗 ±s |
| `USER_TICKET_MAX_TTL` | `300` | 票据最大 TTL（调研建议 120s） |
| `OPENAI_BASE_URL` / `OPENAI_API_KEY` / `OPENAI_MODEL` | — | 模型通道 |
| `BFF_BASE_URL` / `MCP_PATH` | `http://127.0.0.1:3101` / `/mcp` | NestJS MCP 门面（端口登记见根目录 PORTS.md） |
| `RETRIEVAL_DB_PATH` / `RETRIEVAL_MAX_HOPS` / `RETRIEVAL_TOP_K` | `data/retrieval.sqlite3` / `2` / `10` | SAG2 |

## 冒烟状态（2026-12-14）

- `import app.main` 通过，20 工具注册，7 路由挂载。
- SAG2 FTS5 索引 + 多跳检索端到端通过（单跳/扩展跳决策正确）。
- HTTP 全链路：health / retrieval/index / retrieval/search 正常返回；chat 无模型通道时优雅降级为 `llm_error`，不抛异常。
- 未测：需真实 LLM 通道 + NestJS BFF 的 tool calling 全链路（待接入网关后 E2E）。
