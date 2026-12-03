"""RPC methods under `provider.*`, `conversation.*`, `prompt.*`, and
`ai.*` - Stage 9's AI Workspace. API keys are accepted here (create/
update) and handed straight to the credential store; every response
this module returns includes `hasApiKey` (a boolean) and never the
key itself - see core/security/credentials.py and core/ai/engine.py."""

from __future__ import annotations

import json
from typing import Any

from core.ai import prompts as prompts_module
from core.ai import usage as usage_module
from core.ai.engine import get_credential_store, row_to_provider_dict
from core.ai.providers.base import ProviderConfig, ProviderError, ProviderMessage
from core.ai.providers.registry import ADAPTERS, get_adapter
from core.database.db import Database
from core.engine.errors import CoreError, InvalidParamsError, NotFoundError
from core.jobs.manager import JobManager

_job_manager: JobManager | None = None


def set_job_manager(manager: JobManager) -> None:
    global _job_manager
    _job_manager = manager


def _require_job_manager() -> JobManager:
    if _job_manager is None:
        raise CoreError(
            "The background job engine isn't ready yet.",
            reason="JobManager was never initialized.",
            suggestion="Restart Tyleax.",
            retryable=True,
        )
    return _job_manager


# -- provider.* -------------------------------------------------------------

_PROVIDER_COLUMNS = (
    "temperature", "max_tokens", "timeout_seconds", "retry_count", "organization_id",
    "max_tokens_per_request", "max_requests_per_hour", "max_requests_per_day",
    "daily_spending_limit_cents", "monthly_spending_limit_cents", "max_context_size",
    "max_attachment_size_bytes", "input_cost_per_1k_cents", "output_cost_per_1k_cents",
)
_PROVIDER_PARAM_KEYS = (
    "temperature", "maxTokens", "timeoutSeconds", "retryCount", "organizationId",
    "maxTokensPerRequest", "maxRequestsPerHour", "maxRequestsPerDay",
    "dailySpendingLimitCents", "monthlySpendingLimitCents", "maxContextSize",
    "maxAttachmentSizeBytes", "inputCostPer1kCents", "outputCostPer1kCents",
)


def _provider_row_to_dict(row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "name": row["name"],
        "providerType": row["provider_type"],
        "apiBaseUrl": row["api_base_url"],
        "model": row["model"],
        "hasApiKey": bool(row["has_api_key"]),
        "temperature": row["temperature"],
        "maxTokens": row["max_tokens"],
        "timeoutSeconds": row["timeout_seconds"],
        "retryCount": row["retry_count"],
        "organizationId": row["organization_id"],
        "customHeaders": json.loads(row["custom_headers"]) if row["custom_headers"] else {},
        "enabled": bool(row["enabled"]),
        "maxTokensPerRequest": row["max_tokens_per_request"],
        "maxRequestsPerHour": row["max_requests_per_hour"],
        "maxRequestsPerDay": row["max_requests_per_day"],
        "dailySpendingLimitCents": row["daily_spending_limit_cents"],
        "monthlySpendingLimitCents": row["monthly_spending_limit_cents"],
        "maxContextSize": row["max_context_size"],
        "maxAttachmentSizeBytes": row["max_attachment_size_bytes"],
        "inputCostPer1kCents": row["input_cost_per_1k_cents"],
        "outputCostPer1kCents": row["output_cost_per_1k_cents"],
        "createdAt": row["created_at"],
        "updatedAt": row["updated_at"],
    }


def provider_create(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    name = (params.get("name") or "").strip()
    provider_type = params.get("providerType")
    api_base_url = (params.get("apiBaseUrl") or "").strip()
    model = (params.get("model") or "").strip()
    if not name or not api_base_url or not model:
        raise InvalidParamsError("provider.create", '"name", "apiBaseUrl", and "model" are required')
    if provider_type not in ADAPTERS:
        raise InvalidParamsError(
            "provider.create", f'Unknown providerType "{provider_type}". Supported: {", ".join(sorted(ADAPTERS))}.'
        )

    provider_id = Database.new_id()
    api_key = params.get("apiKey")
    db.execute(
        "INSERT INTO ai_providers "
        "(id, name, provider_type, api_base_url, model, has_api_key, enabled, custom_headers, "
        " temperature, max_tokens, timeout_seconds, retry_count, organization_id, "
        " max_tokens_per_request, max_requests_per_hour, max_requests_per_day, "
        " daily_spending_limit_cents, monthly_spending_limit_cents, max_context_size, "
        " max_attachment_size_bytes, input_cost_per_1k_cents, output_cost_per_1k_cents) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (
            provider_id, name, provider_type, api_base_url, model, int(bool(api_key)),
            int(bool(params.get("enabled", True))), json.dumps(params.get("customHeaders") or {}),
            params.get("temperature", 0.7), params.get("maxTokens", 1024), params.get("timeoutSeconds", 60),
            params.get("retryCount", 1), params.get("organizationId"),
            params.get("maxTokensPerRequest"), params.get("maxRequestsPerHour"), params.get("maxRequestsPerDay"),
            params.get("dailySpendingLimitCents"), params.get("monthlySpendingLimitCents"),
            params.get("maxContextSize"), params.get("maxAttachmentSizeBytes"),
            params.get("inputCostPer1kCents"), params.get("outputCostPer1kCents"),
        ),
    )
    if api_key:
        get_credential_store().set_secret(provider_id, api_key)

    return _provider_row_to_dict(db.query_one("SELECT * FROM ai_providers WHERE id = ?", (provider_id,)))


def provider_update(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    provider_id = params.get("id")
    if not provider_id:
        raise InvalidParamsError("provider.update", '"id" is required')
    existing = db.query_one("SELECT * FROM ai_providers WHERE id = ?", (provider_id,))
    if existing is None:
        raise NotFoundError("Provider", provider_id)

    name = (params.get("name") or existing["name"]).strip()
    provider_type = params.get("providerType", existing["provider_type"])
    api_base_url = (params.get("apiBaseUrl") or existing["api_base_url"]).strip()
    model = (params.get("model") or existing["model"]).strip()
    if provider_type not in ADAPTERS:
        raise InvalidParamsError("provider.update", f'Unknown providerType "{provider_type}".')

    # apiKey is only touched if the caller explicitly sent the field -
    # a save that only changes, say, the temperature must never require
    # resending the actual key, and must never accidentally clear it.
    has_api_key = bool(existing["has_api_key"])
    if "apiKey" in params:
        api_key = params.get("apiKey")
        if api_key:
            get_credential_store().set_secret(provider_id, api_key)
            has_api_key = True
        else:
            get_credential_store().delete_secret(provider_id)
            has_api_key = False

    custom_headers = json.dumps(params["customHeaders"]) if "customHeaders" in params else existing["custom_headers"]

    values = [params.get(pk, existing[col]) for pk, col in zip(_PROVIDER_PARAM_KEYS, _PROVIDER_COLUMNS)]

    db.execute(
        "UPDATE ai_providers SET name=?, provider_type=?, api_base_url=?, model=?, has_api_key=?, "
        "enabled=?, custom_headers=?, temperature=?, max_tokens=?, timeout_seconds=?, retry_count=?, "
        "organization_id=?, max_tokens_per_request=?, max_requests_per_hour=?, max_requests_per_day=?, "
        "daily_spending_limit_cents=?, monthly_spending_limit_cents=?, max_context_size=?, "
        "max_attachment_size_bytes=?, input_cost_per_1k_cents=?, output_cost_per_1k_cents=?, "
        "updated_at=strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id=?",
        (
            name, provider_type, api_base_url, model, int(has_api_key),
            int(bool(params.get("enabled", existing["enabled"]))), custom_headers,
            *values,
            provider_id,
        ),
    )
    return _provider_row_to_dict(db.query_one("SELECT * FROM ai_providers WHERE id = ?", (provider_id,)))


def provider_list(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    rows = db.query("SELECT * FROM ai_providers ORDER BY created_at DESC")
    return {"providers": [_provider_row_to_dict(r) for r in rows]}


def provider_get(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    provider_id = params.get("id")
    if not provider_id:
        raise InvalidParamsError("provider.get", '"id" is required')
    row = db.query_one("SELECT * FROM ai_providers WHERE id = ?", (provider_id,))
    if row is None:
        raise NotFoundError("Provider", provider_id)
    return _provider_row_to_dict(row)


def provider_delete(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    provider_id = params.get("id")
    if not provider_id:
        raise InvalidParamsError("provider.delete", '"id" is required')
    get_credential_store().delete_secret(provider_id)
    db.execute("DELETE FROM ai_providers WHERE id = ?", (provider_id,))
    return {"id": provider_id}


def provider_test_connection(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    """A real, minimal call to the provider. Part 10 doesn't name this
    directly, but "switching providers should require only a few
    clicks" implies confirming a profile actually works before relying
    on it inside a real conversation - this is what Provider Profiles'
    own save screen calls."""
    provider_id = params.get("id")
    if not provider_id:
        raise InvalidParamsError("provider.testConnection", '"id" is required')
    row = db.query_one("SELECT * FROM ai_providers WHERE id = ?", (provider_id,))
    if row is None:
        raise NotFoundError("Provider", provider_id)
    provider = row_to_provider_dict(row)

    config = ProviderConfig(
        provider_type=provider["provider_type"],
        api_base_url=provider["api_base_url"],
        api_key=get_credential_store().get_secret(provider_id),
        model=provider["model"],
        temperature=provider["temperature"],
        max_tokens=16,
        timeout_seconds=provider["timeout_seconds"],
        organization_id=provider["organization_id"],
        custom_headers=provider["custom_headers"],
    )
    try:
        response = get_adapter(provider["provider_type"])(config, [ProviderMessage(role="user", content="Say OK.")])
        return {"ok": True, "model": response.model, "sample": response.content[:80]}
    except ProviderError as exc:
        return {"ok": False, "error": exc.message}


# -- conversation.* -----------------------------------------------------


def _conversation_row_to_dict(db: Database, row) -> dict[str, Any]:
    tags = [t["tag_name"] for t in db.query(
        "SELECT tag_name FROM ai_conversation_tags WHERE conversation_id = ?", (row["id"],)
    )]
    links = [
        {"type": link["entity_type"], "id": link["entity_id"], "linkId": link["id"]}
        for link in db.query(
            "SELECT id, entity_type, entity_id FROM ai_conversation_links WHERE conversation_id = ?", (row["id"],)
        )
    ]
    message_count = db.query_one(
        "SELECT COUNT(*) AS n FROM ai_messages WHERE conversation_id = ?", (row["id"],)
    )["n"]
    return {
        "id": row["id"],
        "title": row["title"],
        "favorite": bool(row["favorite"]),
        "pinned": bool(row["pinned"]),
        "providerId": row["provider_id"],
        "tags": tags,
        "links": links,
        "messageCount": message_count,
        "createdAt": row["created_at"],
        "updatedAt": row["updated_at"],
    }


def _message_row_to_dict(row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "role": row["role"],
        "content": row["content"],
        "contextItems": json.loads(row["context_items"]) if row["context_items"] else [],
        "inputTokens": row["input_tokens"],
        "outputTokens": row["output_tokens"],
        "error": row["error"],
        "createdAt": row["created_at"],
    }


def conversation_create(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    title = (params.get("title") or "New conversation").strip()
    conversation_id = Database.new_id()
    db.execute(
        "INSERT INTO ai_conversations (id, title, provider_id) VALUES (?, ?, ?)",
        (conversation_id, title, params.get("providerId")),
    )
    return _conversation_row_to_dict(db, db.query_one("SELECT * FROM ai_conversations WHERE id = ?", (conversation_id,)))


def conversation_list(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    rows = db.query("SELECT * FROM ai_conversations ORDER BY pinned DESC, updated_at DESC")
    return {"conversations": [_conversation_row_to_dict(db, r) for r in rows]}


def conversation_get(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    conversation_id = params.get("id")
    if not conversation_id:
        raise InvalidParamsError("conversation.get", '"id" is required')
    row = db.query_one("SELECT * FROM ai_conversations WHERE id = ?", (conversation_id,))
    if row is None:
        raise NotFoundError("Conversation", conversation_id)
    messages = db.query(
        "SELECT * FROM ai_messages WHERE conversation_id = ? ORDER BY created_at ASC", (conversation_id,)
    )
    result = _conversation_row_to_dict(db, row)
    result["messages"] = [_message_row_to_dict(m) for m in messages]
    return result


def conversation_update(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    conversation_id = params.get("id")
    if not conversation_id:
        raise InvalidParamsError("conversation.update", '"id" is required')
    existing = db.query_one("SELECT * FROM ai_conversations WHERE id = ?", (conversation_id,))
    if existing is None:
        raise NotFoundError("Conversation", conversation_id)

    db.execute(
        "UPDATE ai_conversations SET title=?, favorite=?, pinned=?, "
        "updated_at=strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id=?",
        (
            params.get("title", existing["title"]),
            int(bool(params.get("favorite", existing["favorite"]))),
            int(bool(params.get("pinned", existing["pinned"]))),
            conversation_id,
        ),
    )
    if "tags" in params:
        db.execute("DELETE FROM ai_conversation_tags WHERE conversation_id = ?", (conversation_id,))
        for tag in params.get("tags") or []:
            db.execute(
                "INSERT OR IGNORE INTO ai_conversation_tags (conversation_id, tag_name) VALUES (?, ?)",
                (conversation_id, tag),
            )
    return _conversation_row_to_dict(db, db.query_one("SELECT * FROM ai_conversations WHERE id = ?", (conversation_id,)))


def conversation_delete(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    conversation_id = params.get("id")
    if not conversation_id:
        raise InvalidParamsError("conversation.delete", '"id" is required')
    db.execute("DELETE FROM ai_conversations WHERE id = ?", (conversation_id,))
    return {"id": conversation_id}


def conversation_link(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    conversation_id = params.get("id")
    entity_type = params.get("entityType")
    entity_id = params.get("entityId")
    if not conversation_id or not entity_type or not entity_id:
        raise InvalidParamsError("conversation.link", '"id", "entityType", and "entityId" are required')
    if db.query_one("SELECT id FROM ai_conversations WHERE id = ?", (conversation_id,)) is None:
        raise NotFoundError("Conversation", conversation_id)
    db.execute(
        "INSERT INTO ai_conversation_links (id, conversation_id, entity_type, entity_id) VALUES (?, ?, ?, ?)",
        (Database.new_id(), conversation_id, entity_type, entity_id),
    )
    return _conversation_row_to_dict(db, db.query_one("SELECT * FROM ai_conversations WHERE id = ?", (conversation_id,)))


def conversation_unlink(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    link_id = params.get("linkId")
    if not link_id:
        raise InvalidParamsError("conversation.unlink", '"linkId" is required')
    db.execute("DELETE FROM ai_conversation_links WHERE id = ?", (link_id,))
    return {"id": link_id}


def conversation_send_message(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    conversation_id = params.get("id")
    content = params.get("content")
    if not conversation_id or not content:
        raise InvalidParamsError("conversation.sendMessage", '"id" and "content" are required')

    conversation = db.query_one("SELECT * FROM ai_conversations WHERE id = ?", (conversation_id,))
    if conversation is None:
        raise NotFoundError("Conversation", conversation_id)

    provider_id = params.get("providerId") or conversation["provider_id"]
    if not provider_id:
        raise InvalidParamsError(
            "conversation.sendMessage", "No providerId given and this conversation has no default provider."
        )
    if db.query_one("SELECT id FROM ai_providers WHERE id = ?", (provider_id,)) is None:
        raise NotFoundError("Provider", provider_id)

    job_id = _require_job_manager().start(
        "ai.sendMessage",
        {
            "conversationId": conversation_id,
            "providerId": provider_id,
            "content": content,
            "contextItems": params.get("contextItems") or [],
        },
    )
    return {"jobId": job_id}


def conversation_export_markdown(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    conversation_id = params.get("id")
    if not conversation_id:
        raise InvalidParamsError("conversation.exportMarkdown", '"id" is required')
    row = db.query_one("SELECT * FROM ai_conversations WHERE id = ?", (conversation_id,))
    if row is None:
        raise NotFoundError("Conversation", conversation_id)
    messages = db.query(
        "SELECT * FROM ai_messages WHERE conversation_id = ? ORDER BY created_at ASC", (conversation_id,)
    )
    lines = [f"# {row['title']}", ""]
    for message in messages:
        if message["error"]:
            lines.append(f"**{message['role']}** _(error: {message['error']})_\n")
        else:
            lines.append(f"**{message['role']}:** {message['content']}\n")
    return {"markdown": "\n".join(lines)}


def conversation_export_json(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    conversation_id = params.get("id")
    if not conversation_id:
        raise InvalidParamsError("conversation.exportJSON", '"id" is required')
    result = conversation_get(db, {"id": conversation_id})
    result.pop("id", None)
    for message in result["messages"]:
        message.pop("id", None)
    return {"conversation": result}


def conversation_import_json(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    data = params.get("conversation")
    if not isinstance(data, dict):
        raise InvalidParamsError("conversation.importJSON", '"conversation" is required')
    created = conversation_create(db, {"title": data.get("title", "Imported conversation")})
    for message in data.get("messages", []):
        db.execute(
            "INSERT INTO ai_messages "
            "(id, conversation_id, role, content, context_items, input_tokens, output_tokens, error) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (
                Database.new_id(), created["id"], message.get("role", "user"), message.get("content", ""),
                json.dumps(message["contextItems"]) if message.get("contextItems") else None,
                message.get("inputTokens"), message.get("outputTokens"), message.get("error"),
            ),
        )
    return conversation_get(db, {"id": created["id"]})


# -- prompt.* -------------------------------------------------------------


def _prompt_row_to_dict(row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "name": row["name"],
        "category": row["category"],
        "promptText": row["prompt_text"],
        "variables": json.loads(row["variables"]) if row["variables"] else [],
        "isBuiltin": bool(row["is_builtin"]),
        "createdAt": row["created_at"],
    }


def prompt_create(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    name = (params.get("name") or "").strip()
    prompt_text = params.get("promptText")
    if not name or not prompt_text:
        raise InvalidParamsError("prompt.create", '"name" and "promptText" are required')
    variables = prompts_module.extract_variables(prompt_text)
    prompt_id = Database.new_id()
    db.execute(
        "INSERT INTO ai_prompts (id, name, category, prompt_text, variables, is_builtin) VALUES (?, ?, ?, ?, ?, 0)",
        (prompt_id, name, params.get("category"), prompt_text, json.dumps(variables)),
    )
    return _prompt_row_to_dict(db.query_one("SELECT * FROM ai_prompts WHERE id = ?", (prompt_id,)))


def prompt_list(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    rows = db.query("SELECT * FROM ai_prompts ORDER BY is_builtin DESC, name ASC")
    return {"prompts": [_prompt_row_to_dict(r) for r in rows]}


def prompt_update(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    prompt_id = params.get("id")
    if not prompt_id:
        raise InvalidParamsError("prompt.update", '"id" is required')
    existing = db.query_one("SELECT * FROM ai_prompts WHERE id = ?", (prompt_id,))
    if existing is None:
        raise NotFoundError("Prompt", prompt_id)

    prompt_text = params.get("promptText", existing["prompt_text"])
    variables = prompts_module.extract_variables(prompt_text)
    db.execute(
        "UPDATE ai_prompts SET name=?, category=?, prompt_text=?, variables=? WHERE id=?",
        (
            params.get("name", existing["name"]), params.get("category", existing["category"]),
            prompt_text, json.dumps(variables), prompt_id,
        ),
    )
    return _prompt_row_to_dict(db.query_one("SELECT * FROM ai_prompts WHERE id = ?", (prompt_id,)))


def prompt_delete(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    prompt_id = params.get("id")
    if not prompt_id:
        raise InvalidParamsError("prompt.delete", '"id" is required')
    row = db.query_one("SELECT * FROM ai_prompts WHERE id = ?", (prompt_id,))
    if row is None:
        raise NotFoundError("Prompt", prompt_id)

    if row["is_builtin"]:
        # Remembered so seed_builtin_prompts() never resurrects this on
        # a later startup - deleting a built-in prompt is a real,
        # respected choice, not something silently undone.
        setting_row = db.query_one("SELECT value FROM settings WHERE key = 'ai.deletedBuiltinPrompts'")
        deleted = json.loads(setting_row["value"]) if setting_row and setting_row["value"] else []
        if row["name"] not in deleted:
            deleted.append(row["name"])
        db.execute(
            "INSERT INTO settings (key, value) VALUES ('ai.deletedBuiltinPrompts', ?) "
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            (json.dumps(deleted),),
        )
    db.execute("DELETE FROM ai_prompts WHERE id = ?", (prompt_id,))
    return {"id": prompt_id}


def prompt_render(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    prompt_id = params.get("id")
    if not prompt_id:
        raise InvalidParamsError("prompt.render", '"id" is required')
    row = db.query_one("SELECT * FROM ai_prompts WHERE id = ?", (prompt_id,))
    if row is None:
        raise NotFoundError("Prompt", prompt_id)
    rendered = prompts_module.render_prompt(row["prompt_text"], params.get("variables") or {})
    return {"rendered": rendered}


# -- ai.* introspection & usage ---------------------------------------------


def get_usage_summary(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    provider_id = params.get("providerId")
    summary = usage_module.get_summary(db, provider_id)
    summary["dailyBudgetRemainingCents"] = None
    if provider_id:
        provider_row = db.query_one("SELECT daily_spending_limit_cents FROM ai_providers WHERE id = ?", (provider_id,))
        if provider_row and provider_row["daily_spending_limit_cents"] is not None:
            summary["dailyBudgetRemainingCents"] = max(
                0.0, provider_row["daily_spending_limit_cents"] - summary["estimatedCostCentsToday"]
            )
    return summary


def get_provider_types(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    return {"providerTypes": sorted(ADAPTERS.keys())}


def get_context_sources(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    """What's available to attach via the Context Builder - Part 10's
    checkbox list (fonts, projects, moodboards, brand systems,
    comparisons, templates, journal entries), capped to a recent set
    rather than every row in the library at once."""
    return {
        "fonts": [
            {"id": r["id"], "label": f"{r['family_name'] or 'Unknown'} - {r['file_name']}"}
            for r in db.query(
                "SELECT f.id, f.file_name, fam.name AS family_name FROM fonts f "
                "LEFT JOIN families fam ON fam.id = f.family_id ORDER BY f.indexed_at DESC LIMIT 200"
            )
        ],
        "projects": [
            {"id": r["id"], "label": r["name"]}
            for r in db.query("SELECT id, name FROM projects ORDER BY updated_at DESC LIMIT 100")
        ],
        "moodboards": [
            {"id": r["id"], "label": r["name"]}
            for r in db.query("SELECT id, name FROM moodboard_boards ORDER BY updated_at DESC LIMIT 100")
        ],
        "brandSystems": [
            {"id": r["id"], "label": r["name"]}
            for r in db.query("SELECT id, name FROM brand_systems ORDER BY updated_at DESC LIMIT 100")
        ],
        "comparisons": [
            {"id": r["id"], "label": r["name"]}
            for r in db.query("SELECT id, name FROM comparisons ORDER BY updated_at DESC LIMIT 100")
        ],
        "templates": [
            {"id": r["id"], "label": r["name"]}
            for r in db.query("SELECT id, name FROM templates ORDER BY created_at DESC LIMIT 100")
        ],
        "journal": [
            {"id": r["id"], "label": r["title"]}
            for r in db.query("SELECT id, title FROM journal_entries ORDER BY updated_at DESC LIMIT 100")
        ],
    }


METHODS = {
    "provider.create": provider_create,
    "provider.update": provider_update,
    "provider.list": provider_list,
    "provider.get": provider_get,
    "provider.delete": provider_delete,
    "provider.testConnection": provider_test_connection,
    "conversation.create": conversation_create,
    "conversation.list": conversation_list,
    "conversation.get": conversation_get,
    "conversation.update": conversation_update,
    "conversation.delete": conversation_delete,
    "conversation.link": conversation_link,
    "conversation.unlink": conversation_unlink,
    "conversation.sendMessage": conversation_send_message,
    "conversation.exportMarkdown": conversation_export_markdown,
    "conversation.exportJSON": conversation_export_json,
    "conversation.importJSON": conversation_import_json,
    "prompt.create": prompt_create,
    "prompt.list": prompt_list,
    "prompt.update": prompt_update,
    "prompt.delete": prompt_delete,
    "prompt.render": prompt_render,
    "ai.getUsageSummary": get_usage_summary,
    "ai.getProviderTypes": get_provider_types,
    "ai.getContextSources": get_context_sources,
}
