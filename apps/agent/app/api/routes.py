"""FastAPI 路由：chat（JSON/SSE）、confirm、health、retrieval 索引。

入站鉴权：用户票据（Bearer）+ 服务级 HMAC 双校验，与 NestJS 逐字节一致。
Python 只做无状态推理；所有写操作由 AgentLoop → BFF MCP 门面回呼 NestJS。
"""
from __future__ import annotations

import asyncio
import json
import time
from typing import Any

from fastapi import APIRouter, Header, HTTPException, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from ..config import get_settings
from ..retrieval.sag2 import get_retriever
from ..schemas.agentic import ChatRequest, Envelope, HarnessDecideRequest
from ..security.signer import verify_request, verify_user_ticket
from ..services.agentic import LoopResult, get_agent_loop

router = APIRouter()


# ---------- 入站双鉴权 ----------

def _auth(
    authorization: str | None,
    x_timestamp: str | None,
    x_nonce: str | None,
    x_signature: str | None,
    method: str,
    path: str,
    body: bytes,
) -> str:
    """返回 user_uuid；鉴权失败抛 401/503。dev 环境票据缺省时返回空串。"""
    settings = get_settings()
    if settings.strict_auth:
        sig = verify_request(
            settings.backend_api_key, method, path, x_timestamp, x_nonce, x_signature,
            body=body, window_seconds=settings.signature_window_seconds,
        )
        if not sig.ok:
            raise HTTPException(sig.status_code, sig.reason)
    ticket = ""
    if authorization and authorization.lower().startswith("bearer "):
        ticket = authorization[7:].strip()
    if settings.strict_auth:
        v = verify_user_ticket(
            ticket, settings.user_ticket_secret,
            max_ttl_seconds=settings.ticket_max_ttl_seconds,
            clock_skew_seconds=settings.ticket_clock_skew_seconds,
        )
        if not v.ok:
            raise HTTPException(v.status_code, v.reason)
        return v.user_uuid
    # dev：票据可选，但也验（配了密钥就验），方便本地冒烟
    if ticket and settings.user_ticket_secret:
        v = verify_user_ticket(ticket, settings.user_ticket_secret)
        if not v.ok:
            raise HTTPException(v.status_code, v.reason)
        return v.user_uuid
    return ticket.split(".")[1] if ticket.count(".") == 3 else ""


# ---------- chat ----------

@router.post("/ai/chat")
async def chat(
    request: Request,
    payload: ChatRequest,
    authorization: str | None = Header(default=None),
    x_timestamp: str | None = Header(default=None),
    x_nonce: str | None = Header(default=None),
    x_signature: str | None = Header(default=None),
):
    settings = get_settings()
    body = await request.body()
    user_id = _auth(authorization, x_timestamp, x_nonce, x_signature, "POST", settings.api_prefix + "/ai/chat", body)
    ticket = (authorization or "")[7:].strip()
    loop = get_agent_loop()
    if payload.stream:
        # 真增量 SSE：loop 每完成一步就推一步，跑完推 done（定版：请求级流走 SSE，
        # 业务事件走 3101 socket；此前是跑完回放的伪流）
        queue: asyncio.Queue = asyncio.Queue()

        async def _run():
            try:
                result = await loop.run(
                    payload.messages, user_ticket=ticket, user_id=user_id,
                    max_turns=payload.max_rounds, temperature=payload.temperature,
                    on_step=lambda trace: queue.put_nowait(("step", trace.__dict__)),
                )
                envelope = Envelope(
                    success=result.stop_reason in ("done", "need_confirm"),
                    message=result.stop_reason,
                    data={
                        "answer": result.answer,
                        "steps": [s.__dict__ for s in result.steps],
                        "stopReason": result.stop_reason,
                        "pendingApprovalId": result.pending_approval_id,
                        "pendingTool": result.pending_tool,
                        "turns": result.turns,
                    },
                )
                if result.pending_approval_id:
                    queue.put_nowait(("confirm_required", {
                        "approvalId": result.pending_approval_id, "tool": result.pending_tool,
                    }))
                queue.put_nowait(("done", envelope.model_dump()))
            except Exception as exc:  # 推 error 事件，不让连接无声断开
                queue.put_nowait(("error", {"message": str(exc)}))
            finally:
                queue.put_nowait(None)

        async def gen():
            task = asyncio.create_task(_run())
            try:
                while True:
                    item = await queue.get()
                    if item is None:
                        break
                    event, data = item
                    yield f"event: {event}\ndata: " + json.dumps(data, ensure_ascii=False) + "\n\n"
            finally:
                task.cancel()

        return StreamingResponse(gen(), media_type="text/event-stream")
    result: LoopResult = await loop.run(
        payload.messages, user_ticket=ticket, user_id=user_id,
        max_turns=payload.max_rounds, temperature=payload.temperature,
    )
    envelope = Envelope(
        success=result.stop_reason in ("done", "need_confirm"),
        message=result.stop_reason,
        data={
            "answer": result.answer,
            "steps": [s.__dict__ for s in result.steps],
            "stopReason": result.stop_reason,
            "pendingApprovalId": result.pending_approval_id,
            "pendingTool": result.pending_tool,
            "turns": result.turns,
        },
    )
    return envelope.model_dump()


# ---------- confirm：一次性令牌消费后续跑 ----------

class ConfirmRequest(BaseModel):
    approvalId: str
    params: dict[str, Any] = Field(default_factory=dict)
    messages: list[dict[str, Any]] = Field(default_factory=list)
    confirmed: bool = True


@router.post("/ai/confirm")
async def confirm(
    payload: ConfirmRequest,
    authorization: str | None = Header(default=None),
    x_timestamp: str | None = Header(default=None),
    x_nonce: str | None = Header(default=None),
    x_signature: str | None = Header(default=None),
):
    settings = get_settings()
    user_id = _auth(authorization, x_timestamp, x_nonce, x_signature, "POST", settings.api_prefix + "/ai/confirm", b"")
    if not payload.confirmed:
        return Envelope(success=True, message="cancelled", data={"answer": "已取消该操作"}).model_dump()
    ticket = (authorization or "")[7:].strip()
    loop = get_agent_loop()
    # 把 approvalId 作为续跑参数注入，AgentLoop → MCP approval.consume 原子消费
    resume_messages = list(payload.messages)
    resume_messages.append({
        "role": "user",
        "content": f"[用户已确认 approvalId={payload.approvalId}，请续跑 {payload.params.get('tool', '写工具')}]",
    })
    result = await loop.run(resume_messages, user_ticket=ticket, user_id=user_id)
    return Envelope(
        success=result.stop_reason in ("done", "need_confirm"),
        message=result.stop_reason,
        data={
            "answer": result.answer,
            "steps": [s.__dict__ for s in result.steps],
            "stopReason": result.stop_reason,
            "pendingApprovalId": result.pending_approval_id,
        },
    ).model_dump()


# ---------- Harness 单步决策：NestJS BullMQ 循环调用，Python 无状态 ----------

@router.post("/ai/harness/decide")
async def harness_decide(
    payload: HarnessDecideRequest,
    authorization: str | None = Header(default=None),
    x_timestamp: str | None = Header(default=None),
    x_nonce: str | None = Header(default=None),
    x_signature: str | None = Header(default=None),
):
    settings = get_settings()
    user_id = _auth(authorization, x_timestamp, x_nonce, x_signature, "POST", settings.api_prefix + "/ai/harness/decide", b"")
    ticket = (authorization or "")[7:].strip()
    loop = get_agent_loop()
    messages = [
        {"role": "system", "content": f"目标：{payload.goal}。当前视图：{json.dumps(payload.view, ensure_ascii=False)}"},
        *payload.history,
    ]
    result = await loop.run(messages, user_ticket=ticket, user_id=user_id, max_turns=1)
    return Envelope(success=True, message=result.stop_reason, data={
        "planId": payload.planId,
        "toolCalls": [s.__dict__ for s in result.steps if s.name != "sag2_multi_hop_search"],
        "answer": result.answer,
        "stopReason": result.stop_reason,
        "pendingApprovalId": result.pending_approval_id,
    }).model_dump()


# ---------- health / retrieval ----------

@router.get("/health")
async def health():
    settings = get_settings()
    return {
        "ok": True,
        "service": settings.service_name,
        "env": settings.env,
        "modelConfigured": bool(settings.model_base_url),
        "retrievalDb": settings.retrieval_db_path,
    }


class IndexDoc(BaseModel):
    doc_id: str
    text: str
    partition: str = "hotspot"
    title: str = ""
    meta: dict[str, Any] = Field(default_factory=dict)


@router.post("/retrieval/index")
async def index_docs(docs: list[IndexDoc]):
    n = get_retriever().index_many([d.model_dump() for d in docs])
    return {"indexed": n}


@router.get("/retrieval/search")
async def retrieval_search(q: str, top_k: int = 5, max_hops: int = 2):
    return get_retriever().search(q, top_k=top_k, max_hops=max_hops)
