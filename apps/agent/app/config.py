"""配置：显式 Settings 对象，避免深泉那种 import-time 快照坑。

优先级：环境变量 > .env 文件 > 默认值。密钥类缺失时 fail-closed（启动时校验）。
"""
from __future__ import annotations

import os
from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path


def _env(name: str, default: str = "") -> str:
    return os.environ.get(name, default).strip()


def _env_int(name: str, default: int) -> int:
    try:
        return int(_env(name, str(default)))
    except ValueError:
        return default


@dataclass(frozen=True)
class Settings:
    # 服务身份
    service_name: str = field(default_factory=lambda: _env("AI_SERVICE_NAME", "metadream-ai-agent"))
    env: str = field(default_factory=lambda: _env("APP_ENV", "dev"))
    api_prefix: str = field(default_factory=lambda: _env("AI_API_PREFIX", "/api"))

    # 双鉴权密钥（与 NestJS BFF 共享；生产缺失即 fail-closed）
    backend_api_key: str = field(default_factory=lambda: _env("BACKEND_API_KEY", ""))
    user_ticket_secret: str = field(default_factory=lambda: _env("SERVICE_USER_TICKET_SECRET", ""))
    signature_window_seconds: int = field(default_factory=lambda: _env_int("SIGNATURE_WINDOW_SECONDS", 300))
    ticket_max_ttl_seconds: int = field(default_factory=lambda: _env_int("USER_TICKET_MAX_TTL", 300))
    ticket_clock_skew_seconds: int = field(default_factory=lambda: _env_int("USER_TICKET_CLOCK_SKEW", 60))

    # 模型通道（OpenAI-compatible）
    model_base_url: str = field(default_factory=lambda: _env("OPENAI_BASE_URL", ""))
    model_api_key: str = field(default_factory=lambda: _env("OPENAI_API_KEY", ""))
    model_name: str = field(default_factory=lambda: _env("OPENAI_MODEL", "doubao-seed-2-1-pro-260915"))
    model_timeout_seconds: float = field(default_factory=lambda: float(_env("AI_MODEL_TIMEOUT", "30")))

    # SAG2 / 检索
    retrieval_db_path: str = field(default_factory=lambda: _env("RETRIEVAL_DB_PATH", "data/retrieval.sqlite3"))
    retrieval_max_hops: int = field(default_factory=lambda: _env_int("RETRIEVAL_MAX_HOPS", 2))
    retrieval_top_k: int = field(default_factory=lambda: _env_int("RETRIEVAL_TOP_K", 10))

    # 工具执行网关（NestJS MCP 门面地址）
    bff_base_url: str = field(default_factory=lambda: _env("BFF_BASE_URL", "http://127.0.0.1:3101"))
    mcp_path: str = field(default_factory=lambda: _env("MCP_PATH", "/mcp"))

    @property
    def strict_auth(self) -> bool:
        """生产必须配齐两个密钥；dev 可缺省（便于本地冒烟）。"""
        return self.env.lower() in ("prod", "production")

    def validate(self) -> list[str]:
        """返回启动校验错误列表；非空应拒绝启动（fail-closed）。"""
        errors: list[str] = []
        if self.strict_auth:
            if not self.backend_api_key:
                errors.append("BACKEND_API_KEY 未配置")
            if not self.user_ticket_secret:
                errors.append("SERVICE_USER_TICKET_SECRET 未配置")
        return errors


@lru_cache()
def get_settings() -> Settings:
    return Settings()
