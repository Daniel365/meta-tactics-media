"""AgentLoop：OpenAI-compatible tool calling 多轮编排（FastAPI 无状态推理层）。

对齐 docs/RESEARCH_TOOL_CALLING.md §2/§3.4 与 docs/RESEARCH_SAGA_MCP.md：
- 只读工具并行、写工具串行（写工具一律经 BFF MCP 门面回呼 NestJS，Python 不直写业务库）。
- sag2_multi_hop_search 是唯一的本地只读工具（SQLite FTS5），其余全回呼 BFF。
- confirmRequired 走 need_confirm → approvalId → 用户确认 → 一次性消费 → 续跑。
- 每个 call 必有 outcome；校验失败/超时/未知工具以结构化错误回灌，让模型自纠一次。
- 同一 (name, args_hash) 连续两次错误即熔断；MAX_TURNS 上限。
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import time
import uuid
from dataclasses import dataclass, field
from typing import Any

from ..config import get_settings
from ..mcp.client import BffMcpClient, McpError
from ..retrieval.sag2 import get_retriever
from ..tools.registry import (
    ToolValidationError, get_tool, openai_tools, parse_tool_arguments,
)
from .llm import LlmError, ModelToolCall, OpenAiCompatibleClient, get_llm_client

MAX_TURNS_DEFAULT = 6
TOOL_TIMEOUT_S = 20
READ_ONLY_TOOLS = {
    "searchTopics", "setFilter", "navigate", "refresh", "copyUrl",
    "sag2_multi_hop_search", "getWorkspaceSettings",
}


@dataclass
class StepTrace:
    tool_call_id: str
    name: str
    ok: bool
    error_kind: str = ""
    error: str = ""
    hint: str = ""
    need_confirm: bool = False
    approval_id: str = ""
    data: Any = None
    ms: int = 0
    # NestJS Harness 把 toolCalls 回填进 SagaCoordinator 需要原始参数；
    # 无此字段时 BFF 只能拿 name/data，无法还原可执行的 tool_call。
    arguments: dict[str, Any] = field(default_factory=dict)


@dataclass
class LoopResult:
    answer: str = ""
    steps: list[StepTrace] = field(default_factory=list)
    stop_reason: str = "done"          # done / max_turns / need_confirm / circuit_break
    pending_approval_id: str = ""
    pending_tool: str = ""
    turns: int = 0


def _args_hash(name: str, args: dict[str, Any]) -> str:
    raw = json.dumps({"name": name, "args": args}, ensure_ascii=False, sort_keys=True)
    return hashlib.sha256(raw.encode()).hexdigest()[:16]


class AgentLoop:
    def __init__(
        self,
        llm: OpenAiCompatibleClient | None = None,
        mcp: BffMcpClient | None = None,
        max_turns: int | None = None,
    ):
        settings = get_settings()
        self.llm = llm or get_llm_client()
        self.mcp = mcp or BffMcpClient(settings)
        self.max_turns = max_turns or MAX_TURNS_DEFAULT
        self.tools = openai_tools()

    def _system_prompt(self) -> dict[str, Any]:
        return {
            "role": "system",
            "content": (
                "你是元弈梦媒的操作副驾。用 tool calling 完成用户意图，不要编造 id 或结果。"
                "只读工具可一次调用多个；写工具（collect/generateDraft/produceVideo）需用户确认，"
                "先调用会返回 need_confirm，等用户确认后再续跑。"
                "需要检索用户习惯/历史成稿/热点证据链时，先调 sag2_multi_hop_search。"
                "参数用 ASCII key 和枚举 code，中文只出现在展示文本里。"
            ),
        }

    async def run(
        self,
        messages: list[dict[str, Any]],
        *,
        user_ticket: str,
        user_id: str,
        max_turns: int | None = None,
        temperature: float = 0.7,
        on_step=None,
    ) -> LoopResult:
        # on_step(trace)：每步工具执行完立刻回调，供 SSE 真增量推送（不再跑完回放）
        convo: list[dict[str, Any]] = [self._system_prompt(), *dicts(messages)]
        result = LoopResult()
        error_streak: dict[str, int] = {}
        limit = max_turns or self.max_turns

        for turn in range(limit):
            result.turns = turn + 1
            try:
                reply = await self.llm.chat(
                    convo, tools=self.tools, tool_choice="auto", temperature=temperature,
                )
            except LlmError as exc:
                result.answer = f"模型推理失败：{exc}"
                result.stop_reason = "llm_error"
                return result

            if not reply.has_tool_calls:
                result.answer = reply.content
                result.stop_reason = "done"
                return result

            # assistant(tool_calls) 原样保留，再逐条回填 role:tool，保证上下文一致
            convo.append({
                "role": "assistant",
                "content": reply.content or "",
                "tool_calls": [c.to_message() for c in reply.tool_calls],
            })

            calls = reply.tool_calls
            # 只读并行、写串行：按工具风险分批
            read_calls = [c for c in calls if self._is_read(c.name)]
            write_calls = [c for c in calls if not self._is_read(c.name)]
            outcomes: list[tuple[ModelToolCall, StepTrace]] = []
            if read_calls:
                outcomes.extend(await asyncio.gather(
                    *(self._execute(c, user_ticket, user_id, error_streak) for c in read_calls)
                ))
            for c in write_calls:
                outcomes.append(await self._execute(c, user_ticket, user_id, error_streak))

            need_confirm_call: ModelToolCall | None = None
            for call, trace in outcomes:
                result.steps.append(trace)
                if on_step is not None:
                    try:
                        on_step(trace)
                    except Exception:
                        pass  # 推送失败不影响推理主链路
                convo.append({
                    "role": "tool",
                    "tool_call_id": call.id,
                    "content": json.dumps(self._outcome_payload(trace), ensure_ascii=False),
                })
                if trace.need_confirm and need_confirm_call is None:
                    need_confirm_call = call

            if need_confirm_call is not None:
                trace = next(t for c, t in outcomes if c.id == need_confirm_call.id)
                result.stop_reason = "need_confirm"
                result.pending_approval_id = trace.approval_id
                result.pending_tool = need_confirm_call.name
                return result

            # 熔断：同一 (name,args_hash) 连续两次错误（错误回灌后模型仍重复）→ 强制终止
            if any(v >= 2 for v in error_streak.values()):
                result.answer = "同一工具连续两次失败，已熔断以避免空转。请调整需求或更换参数。"
                result.stop_reason = "circuit_break"
                return result

        result.stop_reason = "max_turns"
        result.answer = "已达到最大推理轮次，先返回当前进展。"
        return result

    async def _execute(
        self,
        call: ModelToolCall,
        user_ticket: str,
        user_id: str,
        error_streak: dict[str, int],
    ) -> tuple[ModelToolCall, StepTrace]:
        t0 = int(time.time() * 1000)
        sig = _args_hash(call.name, call.arguments)
        trace = StepTrace(tool_call_id=call.id, name=call.name, ok=True)

        # 白名单 + 参数校验（中文别名归一化在工具执行器入口，这里只做结构校验）
        try:
            args = parse_tool_arguments(call.name, call.raw_arguments or json.dumps(call.arguments))
        except ToolValidationError as exc:
            trace.ok = False
            trace.error_kind = "validation"
            trace.error = str(exc)
            trace.hint = "请修正参数后重试（数字用整数、枚举用 code）"
        except Exception as exc:  # noqa: BLE001
            trace.ok = False
            trace.error_kind = "unknown_tool"
            trace.error = str(exc)
        else:
            # 回填原始参数：NestJS Harness 靠它把 toolCalls 还原成 SagaCoordinator 可执行的 tool_call。
            trace.arguments = args
            try:
                data = await asyncio.wait_for(
                    self._dispatch(call.name, args, user_ticket, user_id),
                    timeout=TOOL_TIMEOUT_S,
                )
                if isinstance(data, StepTrace):
                    trace = data
                else:
                    trace.data = data
            except asyncio.TimeoutError:
                trace.ok = False
                trace.error_kind = "timeout"
                trace.error = f"工具 {call.name} 超时（{TOOL_TIMEOUT_S}s）"
            except McpError as exc:
                trace.ok = False
                trace.error_kind = "execution"
                trace.error = str(exc)
                trace.hint = "下游 MCP 门面拒绝或失败，请检查权限/审批" if not exc.retryable else "可重试"
            except Exception as exc:  # noqa: BLE001
                trace.ok = False
                trace.error_kind = "execution"
                trace.error = str(exc)

        if trace.ok:
            error_streak[sig] = 0
        else:
            error_streak[sig] = error_streak.get(sig, 0) + 1
        trace.ms = int(time.time() * 1000) - t0
        return call, trace

    async def _dispatch(self, name: str, args: dict[str, Any], user_ticket: str, user_id: str) -> Any:
        # SAG2 检索：本地只读，不回呼 BFF
        if name == "sag2_multi_hop_search":
            return get_retriever().search(
                str(args.get("query", "")),
                top_k=int(args.get("top_k", 5)),
                max_hops=int(args.get("max_hops", 2)),
            )
        tool = get_tool(name)
        confirm_required = bool(tool and tool.get("confirmRequired"))
        # 写工具：applyResult 阶段由前端二次确认携带 approvalId 后重放，这里首次调用只申请令牌
        if confirm_required and args.get("_approvalId") is None and args.get("_confirmed") is not True:
            approval_id = await self.mcp.request_approval(name, args, user_ticket)
            t = StepTrace(tool_call_id="", name=name, ok=False)
            t.arguments = args
            t.need_confirm = True
            t.approval_id = approval_id
            t.error_kind = "confirm_required"
            t.error = "需要用户二次确认，确认后携带 approvalId 续跑"
            t.data = {"summary": f"即将执行 {name}", "approvalId": approval_id, "params": args}
            return t
        result = await self.mcp.call_tool(
            name,
            {k: v for k, v in args.items() if not k.startswith("_")},
            user_ticket,
            approval_id=args.get("_approvalId"),
            user_confirmed=args.get("_confirmed") is True,
        )
        if not result.ok:
            return {"_error": result.error, "_step_status": result.step_status}
        return result.data

    @staticmethod
    def _outcome_payload(trace: StepTrace) -> dict[str, Any]:
        payload: dict[str, Any] = {"ok": trace.ok}
        if trace.ok:
            payload["data"] = trace.data
        else:
            payload["error"] = {"kind": trace.error_kind, "message": trace.error}
            if trace.hint:
                payload["hint"] = trace.hint
            if trace.need_confirm:
                payload["needConfirm"] = True
                payload["approvalId"] = trace.approval_id
        return payload

    @staticmethod
    def _is_read(name: str) -> bool:
        return name in READ_ONLY_TOOLS or name == "sag2_multi_hop_search"


def dicts(messages: list[Any]) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for m in messages:
        if isinstance(m, dict):
            out.append(m)
        elif hasattr(m, "model_dump"):
            out.append(m.model_dump(exclude_none=True))
        else:
            out.append({"role": "user", "content": str(m)})
    return out


_LOOP: AgentLoop | None = None


def get_agent_loop() -> AgentLoop:
    global _LOOP
    if _LOOP is None:
        _LOOP = AgentLoop()
    return _LOOP
