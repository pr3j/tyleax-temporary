"""
Tyleax Core - OpenAI-compatible Provider Adapter (Stage 9)

Covers the majority of Part 10's provider list with one adapter: OpenAI,
DeepSeek, Grok, OpenRouter, Ollama, LM Studio, and any custom endpoint
all speak the same `/chat/completions` request/response shape - a
provider profile only needs to point `api_base_url` and `model` at the
right place. Nothing here is OpenAI-specific beyond the wire format
itself.
"""

from __future__ import annotations

from core.ai.providers.base import (
    ProviderConfig,
    ProviderMessage,
    ProviderResponse,
    ProviderResponseError,
    post_json,
)


def send(config: ProviderConfig, messages: list[ProviderMessage]) -> ProviderResponse:
    url = config.api_base_url.rstrip("/") + "/chat/completions"

    headers = {"Content-Type": "application/json"}
    if config.api_key:
        headers["Authorization"] = f"Bearer {config.api_key}"
    if config.organization_id:
        headers["OpenAI-Organization"] = config.organization_id
    headers.update(config.custom_headers or {})

    body = {
        "model": config.model,
        "messages": [{"role": m.role, "content": m.content} for m in messages],
        "temperature": config.temperature,
        "max_tokens": config.max_tokens,
    }

    payload = post_json(url, headers, body, config.timeout_seconds)

    try:
        choice = payload["choices"][0]
        content = choice["message"]["content"]
    except (KeyError, IndexError, TypeError) as exc:
        raise ProviderResponseError(f"Unexpected response shape from {url}: {exc}") from exc

    usage = payload.get("usage") or {}
    return ProviderResponse(
        content=content,
        input_tokens=usage.get("prompt_tokens"),
        output_tokens=usage.get("completion_tokens"),
        model=payload.get("model", config.model),
        raw=payload,
    )
