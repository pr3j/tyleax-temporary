"""
Tyleax Core - AI Engine (Stage 9)

Orchestrates one round trip: check usage limits, assemble the
user-selected context, call the right provider adapter, and persist
both the attempt and its outcome - always, whether it succeeded,
failed, or was blocked before ever reaching the network. Runs as a job
(job_type `ai.sendMessage`) for the same reason a workflow run does
(Stage 8): an LLM call can take many seconds, and the RPC dispatch loop
must never block on one - see core/jobs/manager.py.

Every path through send_message() leaves a real record behind. A
blocked request never touches the network but still gets a usage-log
row (status='blocked') and a visible assistant-role message explaining
why, so "why didn't anything happen" always has a real answer in the
conversation itself, not just a toast that already vanished.
"""

from __future__ import annotations

import json
import logging
from typing import Any

from core.ai import context_builder, usage
from core.ai.providers.base import ProviderConfig, ProviderError, ProviderMessage
from core.ai.providers.registry import get_adapter
from core.database.db import Database
from core.security.credentials import CredentialStore

_credential_store: CredentialStore | None = None
_logger = logging.getLogger("tyleax.ai")


def set_credential_store(store: CredentialStore) -> None:
    global _credential_store
    _credential_store = store


def get_credential_store() -> CredentialStore:
    if _credential_store is None:
        raise RuntimeError("CredentialStore was never initialized - main.py must call set_credential_store().")
    return _credential_store


def row_to_provider_dict(row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "name": row["name"],
        "provider_type": row["provider_type"],
        "api_base_url": row["api_base_url"],
        "model": row["model"],
        "temperature": row["temperature"],
        "max_tokens": row["max_tokens"],
        "timeout_seconds": row["timeout_seconds"],
        "organization_id": row["organization_id"],
        "custom_headers": json.loads(row["custom_headers"]) if row["custom_headers"] else {},
        "enabled": bool(row["enabled"]),
        "max_tokens_per_request": row["max_tokens_per_request"],
        "max_requests_per_hour": row["max_requests_per_hour"],
        "max_requests_per_day": row["max_requests_per_day"],
        "daily_spending_limit_cents": row["daily_spending_limit_cents"],
        "monthly_spending_limit_cents": row["monthly_spending_limit_cents"],
        "max_context_size": row["max_context_size"],
        "max_attachment_size_bytes": row["max_attachment_size_bytes"],
        "input_cost_per_1k_cents": row["input_cost_per_1k_cents"],
        "output_cost_per_1k_cents": row["output_cost_per_1k_cents"],
    }


def send_message_job(db: Database, params: dict[str, Any], report_progress) -> dict[str, Any]:
    """The job handler registered as job_type 'ai.sendMessage'."""
    report_progress(0, 1, "Preparing request…")
    result = send_message(
        db,
        conversation_id=params["conversationId"],
        provider_id=params["providerId"],
        user_content=params["content"],
        context_items=params.get("contextItems") or [],
    )
    report_progress(1, 1, result.get("status", "done"))
    return result


def send_message(
    db: Database,
    *,
    conversation_id: str,
    provider_id: str,
    user_content: str,
    context_items: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    provider_row = db.query_one("SELECT * FROM ai_providers WHERE id = ?", (provider_id,))
    if provider_row is None or not provider_row["enabled"]:
        reason = "This provider is disabled or no longer exists."
        _record_message(db, conversation_id, "user", user_content, context_items)
        _record_message(db, conversation_id, "assistant", "", None, error=reason)
        return {"status": "blocked", "reason": reason}

    provider = row_to_provider_dict(provider_row)
    context_items = context_items or []
    context_text = context_builder.build_context_text(db, context_items)
    full_user_content = f"{context_text}\n\n---\n\n{user_content}" if context_text else user_content

    # Every check below has to be sized against the *whole* request that's
    # actually about to go out - history included - not just this turn's
    # new content. A chat-completions request bills (and can be rejected)
    # on the full `messages` array every provider adapter sends, and that
    # array is history_rows plus this turn (see openai_compatible.py /
    # anthropic.py). Checking only full_user_content let both the
    # max_context_size guard and the input-token fallback below quietly
    # under-measure a long-running conversation: a small new message could
    # still push a many-turn conversation over a model's real context
    # window unblocked, and - the more consequential gap - providers that
    # don't return a `usage` object (common for self-hosted/local
    # OpenAI-compatible servers, which this app explicitly supports) would
    # have their logged cost quietly shrink to "just this message" while
    # the actual bill kept growing with the whole conversation, silently
    # undermining the daily/monthly spending limits this module exists to
    # enforce. history_rows is fetched here, before the user's turn is
    # recorded, specifically so nothing needs excluding from it yet.
    history_rows = db.query(
        "SELECT role, content FROM ai_messages WHERE conversation_id = ? "
        "AND error IS NULL AND content != '' ORDER BY created_at ASC",
        (conversation_id,),
    )
    provider_messages = [ProviderMessage(role=r["role"], content=r["content"]) for r in history_rows]
    provider_messages.append(ProviderMessage(role="user", content=full_user_content))
    full_request_text = "".join(m.content for m in provider_messages)

    max_context = provider.get("max_context_size")
    if max_context and len(full_request_text) > max_context:
        reason = (
            f"This request is {len(full_request_text)} characters, over this provider's "
            f"{max_context}-character context limit."
        )
        return _blocked(db, conversation_id, provider_id, user_content, context_items, reason)

    estimated_tokens = usage.estimate_tokens(full_request_text)
    try:
        usage.check_limits(db, provider, estimated_tokens)
    except usage.UsageLimitError as exc:
        return _blocked(db, conversation_id, provider_id, user_content, context_items, exc.reason)

    # The user's turn is recorded regardless of what happens next -
    # asking something is real, even if the answer never arrives.
    _record_message(db, conversation_id, "user", user_content, context_items)

    api_key = get_credential_store().get_secret(provider_id)
    config = ProviderConfig(
        provider_type=provider["provider_type"],
        api_base_url=provider["api_base_url"],
        api_key=api_key,
        model=provider["model"],
        temperature=provider["temperature"],
        max_tokens=provider["max_tokens"],
        timeout_seconds=provider["timeout_seconds"],
        organization_id=provider["organization_id"],
        custom_headers=provider["custom_headers"],
    )

    try:
        adapter = get_adapter(provider["provider_type"])
        response = adapter(config, provider_messages)
    except ProviderError as exc:
        usage.log_usage(db, provider_id=provider_id, conversation_id=conversation_id, status="error", error_message=exc.message)
        _record_message(db, conversation_id, "assistant", "", None, error=exc.message)
        return {"status": "error", "error": exc.message, "retryable": exc.retryable}
    except Exception as exc:  # noqa: BLE001 - an adapter bug must not crash the job, just this turn
        _logger.error("Unexpected error calling provider %s: %s", provider["name"], exc, exc_info=True)
        message = f"Unexpected error: {exc}"
        usage.log_usage(db, provider_id=provider_id, conversation_id=conversation_id, status="error", error_message=message)
        _record_message(db, conversation_id, "assistant", "", None, error=message)
        return {"status": "error", "error": message, "retryable": False}

    input_tokens = response.input_tokens if response.input_tokens is not None else estimated_tokens
    output_tokens = response.output_tokens if response.output_tokens is not None else usage.estimate_tokens(response.content)
    cost_cents = usage.estimate_cost_cents(provider, input_tokens, output_tokens)

    usage.log_usage(
        db, provider_id=provider_id, conversation_id=conversation_id, status="success",
        input_tokens=input_tokens, output_tokens=output_tokens, estimated_cost_cents=cost_cents,
    )
    assistant_message_id = _record_message(
        db, conversation_id, "assistant", response.content, None,
        input_tokens=response.input_tokens, output_tokens=response.output_tokens,
    )
    db.execute(
        "UPDATE ai_conversations SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?",
        (conversation_id,),
    )
    return {"status": "success", "messageId": assistant_message_id, "content": response.content}


def _blocked(
    db: Database, conversation_id: str, provider_id: str, user_content: str,
    context_items: list[dict[str, Any]], reason: str,
) -> dict[str, Any]:
    usage.log_usage(db, provider_id=provider_id, conversation_id=conversation_id, status="blocked", block_reason=reason)
    _record_message(db, conversation_id, "user", user_content, context_items)
    _record_message(db, conversation_id, "assistant", "", None, error=reason)
    return {"status": "blocked", "reason": reason}


def _record_message(
    db: Database, conversation_id: str, role: str, content: str,
    context_items: list[dict[str, Any]] | None,
    *, input_tokens: int | None = None, output_tokens: int | None = None, error: str | None = None,
) -> str:
    message_id = Database.new_id()
    db.execute(
        "INSERT INTO ai_messages "
        "(id, conversation_id, role, content, context_items, input_tokens, output_tokens, error) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        (
            message_id, conversation_id, role, content,
            json.dumps(context_items) if context_items else None,
            input_tokens, output_tokens, error,
        ),
    )
    return message_id
