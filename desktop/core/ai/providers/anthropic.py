"""
Tyleax Core - Anthropic Provider Adapter (Stage 9)

Anthropic's `/v1/messages` shape is genuinely different from the
OpenAI-style adapter, not just a different base URL: the system prompt
is its own top-level field rather than a message with role "system",
authentication is `x-api-key` (not a Bearer token), and a required
`anthropic-version` header pins the wire format. Content comes back as
a list of typed blocks rather than a single string, since a real
response can mix text with other block types.
"""

from __future__ import annotations

from core.ai.providers.base import (
    ProviderConfig,
    ProviderMessage,
    ProviderResponse,
    ProviderResponseError,
    post_json,
)

ANTHROPIC_VERSION = "2023-06-01"


def send(config: ProviderConfig, messages: list[ProviderMessage]) -> ProviderResponse:
    url = config.api_base_url.rstrip("/") + "/v1/messages"

    headers = {
        "Content-Type": "application/json",
        "anthropic-version": ANTHROPIC_VERSION,
    }
    if config.api_key:
        headers["x-api-key"] = config.api_key
    headers.update(config.custom_headers or {})

    system_prompt = "\n\n".join(m.content for m in messages if m.role == "system")
    conversation = [{"role": m.role, "content": m.content} for m in messages if m.role != "system"]

    body: dict = {
        "model": config.model,
        "messages": conversation,
        "max_tokens": config.max_tokens,
        "temperature": config.temperature,
    }
    if system_prompt:
        body["system"] = system_prompt

    payload = post_json(url, headers, body, config.timeout_seconds)

    try:
        blocks = payload["content"]
        content = "".join(block.get("text", "") for block in blocks if block.get("type") == "text")
    except (KeyError, TypeError) as exc:
        raise ProviderResponseError(f"Unexpected response shape from {url}: {exc}") from exc

    usage = payload.get("usage") or {}
    return ProviderResponse(
        content=content,
        input_tokens=usage.get("input_tokens"),
        output_tokens=usage.get("output_tokens"),
        model=payload.get("model", config.model),
        raw=payload,
    )
