"""
Tyleax Core - AI Usage Tracking & Limits (Stage 9)

Part 10: "One of the most important design goals is preventing
accidental costs... The request is blocked. The reason is shown
clearly. No additional charges occur unless the user changes the
limits." Every check in `check_limits` runs BEFORE a request reaches
a provider adapter - a blocked request never touches the network, so
it's structurally impossible for a limit to be enforced only after
the money's already spent. A blocked attempt is still logged
(status='blocked'), so "why was I blocked just now" always has a real
answer in the Cost Dashboard, not just a toast that vanishes.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any

from core.database.db import Database


class UsageLimitError(Exception):
    """A configured limit would be exceeded. `reason` is the exact,
    human-readable explanation Part 10 asks to always show."""

    def __init__(self, reason: str):
        super().__init__(reason)
        self.reason = reason


def estimate_tokens(text: str) -> int:
    """A simple, clearly-approximate heuristic (~4 characters per
    token for English text) - not a real tokenizer. Real tokenization
    is provider- and model-specific (tiktoken for OpenAI, a different
    vocabulary for Anthropic/Google); pulling in one just to estimate
    a number used for a soft pre-flight check isn't worth a new
    dependency. Precise counts always come from the provider's own
    response `usage` field instead - this function is never used to
    record what a request actually cost, only to guess whether it's
    worth sending at all."""
    return max(1, len(text) // 4)


def estimate_cost_cents(provider: dict[str, Any], input_tokens: int, output_tokens: int) -> float | None:
    """None means "cost tracking isn't configured for this provider" -
    never a guessed number. See ai_providers.input/output_cost_per_1k_cents,
    which the user fills in themselves rather than Tyleax shipping a
    pricing table that would silently go stale."""
    input_rate = provider.get("input_cost_per_1k_cents")
    output_rate = provider.get("output_cost_per_1k_cents")
    if input_rate is None and output_rate is None:
        return None
    cost = 0.0
    if input_rate is not None:
        cost += (input_tokens / 1000) * input_rate
    if output_rate is not None:
        cost += (output_tokens / 1000) * output_rate
    return cost


def check_limits(db: Database, provider: dict[str, Any], estimated_request_tokens: int) -> None:
    """Raises UsageLimitError if sending one more request right now
    would exceed anything configured on this provider profile."""
    provider_id = provider["id"]
    now = datetime.now(timezone.utc)

    max_tokens_per_request = provider.get("max_tokens_per_request")
    if max_tokens_per_request and estimated_request_tokens > max_tokens_per_request:
        raise UsageLimitError(
            f"This request is an estimated {estimated_request_tokens} tokens, over this "
            f"provider's {max_tokens_per_request}-token limit per request."
        )

    max_per_hour = provider.get("max_requests_per_hour")
    if max_per_hour:
        since = (now - timedelta(hours=1)).strftime("%Y-%m-%dT%H:%M:%S.%fZ")
        if _count_requests_since(db, provider_id, since) >= max_per_hour:
            raise UsageLimitError(f"Hourly request limit reached ({max_per_hour} per hour).")

    max_per_day = provider.get("max_requests_per_day")
    if max_per_day:
        since = (now - timedelta(days=1)).strftime("%Y-%m-%dT%H:%M:%S.%fZ")
        if _count_requests_since(db, provider_id, since) >= max_per_day:
            raise UsageLimitError(f"Daily request limit reached ({max_per_day} per day).")

    daily_limit = provider.get("daily_spending_limit_cents")
    if daily_limit is not None:
        since = now.strftime("%Y-%m-%dT00:00:00.000Z")
        spent = _sum_cost_since(db, provider_id, since)
        if spent >= daily_limit:
            raise UsageLimitError(f"Daily spending limit reached (${daily_limit / 100:.2f}).")

    monthly_limit = provider.get("monthly_spending_limit_cents")
    if monthly_limit is not None:
        since = now.strftime("%Y-%m-01T00:00:00.000Z")
        spent = _sum_cost_since(db, provider_id, since)
        if spent >= monthly_limit:
            raise UsageLimitError(f"Monthly spending limit reached (${monthly_limit / 100:.2f}).")


def _count_requests_since(db: Database, provider_id: str, since_iso: str) -> int:
    row = db.query_one(
        "SELECT COUNT(*) AS n FROM ai_usage_log WHERE provider_id = ? AND status != 'blocked' AND created_at >= ?",
        (provider_id, since_iso),
    )
    return row["n"] if row else 0


def _sum_cost_since(db: Database, provider_id: str, since_iso: str) -> float:
    row = db.query_one(
        "SELECT COALESCE(SUM(estimated_cost_cents), 0) AS total FROM ai_usage_log "
        "WHERE provider_id = ? AND status = 'success' AND created_at >= ?",
        (provider_id, since_iso),
    )
    return row["total"] if row else 0.0


def log_usage(
    db: Database,
    *,
    provider_id: str | None,
    conversation_id: str | None,
    status: str,
    input_tokens: int = 0,
    output_tokens: int = 0,
    estimated_cost_cents: float | None = None,
    block_reason: str | None = None,
    error_message: str | None = None,
) -> None:
    db.execute(
        "INSERT INTO ai_usage_log "
        "(id, provider_id, conversation_id, status, input_tokens, output_tokens, "
        " estimated_cost_cents, block_reason, error_message) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (
            Database.new_id(), provider_id, conversation_id, status, input_tokens, output_tokens,
            estimated_cost_cents, block_reason, error_message,
        ),
    )


def get_summary(db: Database, provider_id: str | None = None) -> dict[str, Any]:
    """Cost Dashboard data: requests today, tokens used, estimated
    cost today, and a per-provider/model breakdown of the same."""
    today_start = datetime.now(timezone.utc).strftime("%Y-%m-%dT00:00:00.000Z")

    where_sql = "WHERE created_at >= ? AND status = 'success'"
    params: list[Any] = [today_start]
    if provider_id:
        where_sql += " AND provider_id = ?"
        params.append(provider_id)

    today_row = db.query_one(
        f"SELECT COUNT(*) AS requests, COALESCE(SUM(input_tokens), 0) AS input_tokens, "
        f"COALESCE(SUM(output_tokens), 0) AS output_tokens, "
        f"COALESCE(SUM(estimated_cost_cents), 0) AS cost_cents "
        f"FROM ai_usage_log {where_sql}",
        tuple(params),
    )

    breakdown_where = "WHERE u.created_at >= ? AND u.status = 'success'"
    breakdown_params: list[Any] = [today_start]
    if provider_id:
        breakdown_where += " AND u.provider_id = ?"
        breakdown_params.append(provider_id)

    by_provider = db.query(
        f"SELECT p.id AS provider_id, p.name AS provider_name, p.model AS model, "
        f"COUNT(*) AS requests, COALESCE(SUM(u.input_tokens + u.output_tokens), 0) AS tokens, "
        f"COALESCE(SUM(u.estimated_cost_cents), 0) AS cost_cents "
        f"FROM ai_usage_log u JOIN ai_providers p ON p.id = u.provider_id "
        f"{breakdown_where} GROUP BY p.id ORDER BY cost_cents DESC",
        tuple(breakdown_params),
    )

    return {
        "requestsToday": today_row["requests"] if today_row else 0,
        "inputTokensToday": today_row["input_tokens"] if today_row else 0,
        "outputTokensToday": today_row["output_tokens"] if today_row else 0,
        "estimatedCostCentsToday": today_row["cost_cents"] if today_row else 0.0,
        "byProvider": [dict(r) for r in by_provider],
    }
