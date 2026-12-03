"""
Tyleax Core - Provider Registry (Stage 9)

Maps a provider profile's `provider_type` to the adapter that actually
speaks its wire format. Adding Google/Gemini later (see
architecture.md - deliberately not built this stage) means writing
one more module with a `send(config, messages) -> ProviderResponse`
function and adding one line here; nothing else in the AI engine
changes.
"""

from __future__ import annotations

from typing import Callable

from core.ai.providers import anthropic, openai_compatible
from core.ai.providers.base import ProviderConfig, ProviderMessage, ProviderResponse

SendFn = Callable[[ProviderConfig, list[ProviderMessage]], ProviderResponse]

ADAPTERS: dict[str, SendFn] = {
    "openai_compatible": openai_compatible.send,
    "anthropic": anthropic.send,
    # Local servers - Ollama and LM Studio both speak the OpenAI wire
    # format, so they reuse that adapter; they're their own provider
    # types so the UI can preset the right endpoint and make clear the
    # API key is optional.
    "ollama": openai_compatible.send,
    "lmstudio": openai_compatible.send,
}


def get_adapter(provider_type: str) -> SendFn:
    adapter = ADAPTERS.get(provider_type)
    if adapter is None:
        raise ValueError(
            f'Unknown provider type "{provider_type}". Supported: {", ".join(sorted(ADAPTERS))}.'
        )
    return adapter
