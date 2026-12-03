"""
Tyleax Core - AI Provider Adapters, shared types (Stage 9)

Part 10: "Tyleax does not include its own language model. Instead, users
connect whichever provider they prefer" - OpenAI, Anthropic, DeepSeek,
Grok, Google, OpenRouter, Ollama, LM Studio, or any custom OpenAI-
compatible endpoint. Most of that list (OpenAI, DeepSeek, Grok,
OpenRouter, Ollama, LM Studio, custom) genuinely share one wire format
- the OpenAI chat-completions shape - so they're one adapter,
`openai_compatible.py`, distinguished only by which base URL and model
a provider profile points at. Anthropic's `/v1/messages` shape is
different enough (system prompt as a separate field, content blocks,
`x-api-key`/`anthropic-version` headers) to need its own adapter.
Google/Gemini is a third real shape this abstraction supports adding -
not built this stage; see architecture.md.

Every adapter is a plain function, matching the ACTIONS/METHODS pattern
used everywhere else in this codebase rather than a class hierarchy:

    send(config: ProviderConfig, messages: list[ProviderMessage]) -> ProviderResponse

An adapter never returns partial success - either it returns a
ProviderResponse with real token counts pulled from the provider's own
response body (never estimated by counting characters), or it raises
one of the errors below. `retryable` marks the ones worth an automatic
retry (timeouts, connection resets, 429/5xx) as distinct from ones
that never will resolve on their own (bad key, malformed request).
"""

from __future__ import annotations

import json
import urllib.error
import urllib.request
from dataclasses import dataclass, field
from typing import Any


@dataclass
class ProviderMessage:
    role: str  # "user" | "assistant" | "system"
    content: str


@dataclass
class ProviderConfig:
    provider_type: str
    api_base_url: str
    api_key: str | None
    model: str
    temperature: float = 0.7
    max_tokens: int = 1024
    timeout_seconds: int = 60
    organization_id: str | None = None
    custom_headers: dict[str, str] = field(default_factory=dict)


@dataclass
class ProviderResponse:
    content: str
    input_tokens: int | None
    output_tokens: int | None
    model: str
    raw: dict[str, Any]


class ProviderError(Exception):
    """Base for every provider call failure. Carries enough detail for
    the usage log to record *why* a request failed without the caller
    needing to re-inspect the exception type."""

    def __init__(self, message: str, *, retryable: bool = False):
        super().__init__(message)
        self.message = message
        self.retryable = retryable


class ProviderAuthError(ProviderError):
    def __init__(self, message: str = "Authentication failed - check the API key on this provider profile."):
        super().__init__(message, retryable=False)


class ProviderRateLimitError(ProviderError):
    def __init__(self, message: str = "The provider itself rate-limited this request."):
        super().__init__(message, retryable=True)


class ProviderConnectionError(ProviderError):
    def __init__(self, message: str = "Could not reach the provider - check the endpoint and your connection."):
        super().__init__(message, retryable=True)


class ProviderTimeoutError(ProviderError):
    def __init__(self, message: str = "The provider didn't respond in time."):
        super().__init__(message, retryable=True)


class ProviderResponseError(ProviderError):
    def __init__(self, message: str = "The provider returned a response Tyleax didn't understand."):
        super().__init__(message, retryable=False)


class ProviderServerError(ProviderError):
    def __init__(self, message: str = "The provider had a server-side problem handling this request."):
        super().__init__(message, retryable=True)


def post_json(url: str, headers: dict[str, str], body: dict[str, Any], timeout_seconds: int) -> dict[str, Any]:
    """The one place either adapter actually touches the network.
    Every failure mode below has been hit for real against the local
    mock server the test suite runs (see tests/test_ai.py) - this
    isn't a theoretical mapping of HTTP codes to exceptions."""
    request = urllib.request.Request(
        url, data=json.dumps(body).encode("utf-8"), headers=headers, method="POST"
    )
    try:
        with urllib.request.urlopen(request, timeout=timeout_seconds) as response:
            return json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        detail = _read_error_detail(exc)
        if exc.code in (401, 403):
            raise ProviderAuthError(detail or "Authentication failed.") from exc
        if exc.code == 429:
            raise ProviderRateLimitError(detail or "Rate limited by the provider.") from exc
        # 5xx is the provider's own server having a bad moment - this
        # module's docstring already names 5xx as retryable alongside
        # timeouts and connection resets, but nothing here actually
        # checked the status code for it, so every 5xx fell through to
        # ProviderResponseError's retryable=False. engine.py surfaces
        # that flag straight to the UI, so a transient 502/503 from the
        # user's own provider was shown as a permanent failure rather
        # than one worth retrying.
        if 500 <= exc.code < 600:
            raise ProviderServerError(detail or f"Provider returned HTTP {exc.code}.") from exc
        raise ProviderResponseError(detail or f"Provider returned HTTP {exc.code}.") from exc
    except urllib.error.URLError as exc:
        if "timed out" in str(exc.reason).lower():
            raise ProviderTimeoutError() from exc
        raise ProviderConnectionError(str(exc.reason)) from exc
    except TimeoutError as exc:
        raise ProviderTimeoutError() from exc
    except json.JSONDecodeError as exc:
        raise ProviderResponseError(f"Provider response wasn't valid JSON: {exc}") from exc


def _read_error_detail(exc: urllib.error.HTTPError) -> str | None:
    try:
        body = json.loads(exc.read().decode("utf-8"))
        if isinstance(body, dict):
            error = body.get("error")
            if isinstance(error, dict):
                return error.get("message")
            if isinstance(error, str):
                return error
        return None
    except Exception:  # noqa: BLE001 - a malformed error body just means "no detail available"
        return None
