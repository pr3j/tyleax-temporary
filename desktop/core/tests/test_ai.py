"""
Stage 9 tests: AI provider adapters (against a real local HTTP server,
not a mocked Python call), the credential store, the context builder,
usage limits and cost estimation, prompt variable substitution, the
end-to-end send_message engine, and the provider./conversation./
prompt./ai.* RPC methods.

The mock server is a genuine `http.server` instance on a loopback port
- adapters make real HTTP requests over real sockets, so a bug in
header construction, JSON encoding, or status-code handling would
actually surface here, the same way it would against a real provider.
"""

from __future__ import annotations

import http.server
import json
import logging
import shutil
import sqlite3
import stat
import sys
import threading
import time
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent))

from core.ai import context_builder, prompts as prompts_module, usage
from core.ai.engine import get_credential_store, send_message, set_credential_store
from core.ai.providers import anthropic, openai_compatible
from core.ai.providers.base import (
    ProviderAuthError,
    ProviderConfig,
    ProviderMessage,
    ProviderRateLimitError,
    ProviderResponseError,
    ProviderServerError,
)
from core.database.db import Database
from core.engine.errors import CoreError
from core.engine.methods import ai as ai_methods
from core.jobs.manager import JobManager
from core.security.credentials import CredentialStore

LIBERATION = Path("/usr/share/fonts/truetype/liberation")
SANS = LIBERATION / "LiberationSans-Regular.ttf"


def _skip_if_unavailable():
    if not SANS.exists():
        pytest.skip("Real system fonts not available in this environment")


class _CollectingLogger:
    def info(self, *a, **k):
        pass

    def warning(self, *a, **k):
        pass

    def error(self, *a, **k):
        pass


def _wait_for(predicate, timeout: float = 5.0) -> bool:
    deadline = time.time() + timeout
    while time.time() < deadline:
        if predicate():
            return True
        time.sleep(0.02)
    return False


# -- A real local HTTP server standing in for a provider -------------------


class _Script:
    """What the mock server should do for the next request(s). Reset
    per test via the fixture."""

    status = 200
    body: dict = {}
    delay_seconds = 0.0
    requests: list[dict] = []


class _MockHandler(http.server.BaseHTTPRequestHandler):
    def do_POST(self):  # noqa: N802 - required name from BaseHTTPRequestHandler
        length = int(self.headers.get("Content-Length", 0))
        raw_body = self.rfile.read(length) if length else b""
        _Script.requests.append(
            {
                "path": self.path,
                "headers": {k.lower(): v for k, v in self.headers.items()},
                "body": json.loads(raw_body) if raw_body else None,
            }
        )
        if _Script.delay_seconds:
            time.sleep(_Script.delay_seconds)
        self.send_response(_Script.status)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(json.dumps(_Script.body).encode("utf-8"))

    def log_message(self, format, *args):  # noqa: A002 - silence default access logging
        pass


@pytest.fixture
def mock_server():
    _Script.status = 200
    _Script.body = {}
    _Script.delay_seconds = 0.0
    _Script.requests = []
    server = http.server.HTTPServer(("127.0.0.1", 0), _MockHandler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    yield f"http://127.0.0.1:{port}", _Script
    server.shutdown()
    thread.join(timeout=2)


@pytest.fixture
def db(tmp_path) -> Database:
    database = Database(tmp_path / "tyleax-test.db")
    yield database
    database.close()


@pytest.fixture
def credential_store(tmp_path) -> CredentialStore:
    store = CredentialStore(tmp_path / "creds")
    set_credential_store(store)
    return store


@pytest.fixture
def manager(db) -> JobManager:
    m = JobManager(db, _CollectingLogger(), max_workers=2)
    m.start_dispatch_loop()
    yield m
    m.shutdown()


def _make_provider_row(db: Database, provider_type: str, api_base_url: str, **overrides) -> dict:
    provider_id = Database.new_id()
    defaults = dict(
        id=provider_id, name="Test Provider", provider_type=provider_type, api_base_url=api_base_url,
        model="test-model", has_api_key=0, temperature=0.7, max_tokens=1024, timeout_seconds=5, retry_count=1,
        organization_id=None, custom_headers="{}", enabled=1, max_tokens_per_request=None,
        max_requests_per_hour=None, max_requests_per_day=None, daily_spending_limit_cents=None,
        monthly_spending_limit_cents=None, max_context_size=None, max_attachment_size_bytes=None,
        input_cost_per_1k_cents=None, output_cost_per_1k_cents=None,
    )
    defaults.update(overrides)
    columns = ", ".join(defaults.keys())
    placeholders = ", ".join("?" for _ in defaults)
    db.execute(f"INSERT INTO ai_providers ({columns}) VALUES ({placeholders})", tuple(defaults.values()))
    return dict(db.query_one("SELECT * FROM ai_providers WHERE id = ?", (provider_id,)))


# -- Provider adapters, against the real mock server ------------------------


def test_openai_compatible_success(mock_server):
    url, script = mock_server
    script.body = {
        "model": "gpt-test",
        "choices": [{"message": {"role": "assistant", "content": "Hello there"}}],
        "usage": {"prompt_tokens": 12, "completion_tokens": 4},
    }
    config = ProviderConfig(provider_type="openai_compatible", api_base_url=url, api_key="sk-test", model="gpt-test")
    response = openai_compatible.send(config, [ProviderMessage(role="user", content="Hi")])

    assert response.content == "Hello there"
    assert response.input_tokens == 12
    assert response.output_tokens == 4
    assert script.requests[0]["path"] == "/chat/completions"
    assert script.requests[0]["headers"]["authorization"] == "Bearer sk-test"
    assert script.requests[0]["body"]["messages"] == [{"role": "user", "content": "Hi"}]


def test_openai_compatible_auth_error(mock_server):
    url, script = mock_server
    script.status = 401
    script.body = {"error": {"message": "Invalid API key"}}
    config = ProviderConfig(provider_type="openai_compatible", api_base_url=url, api_key="bad-key", model="gpt-test")
    with pytest.raises(ProviderAuthError, match="Invalid API key"):
        openai_compatible.send(config, [ProviderMessage(role="user", content="Hi")])


def test_openai_compatible_rate_limit(mock_server):
    url, script = mock_server
    script.status = 429
    script.body = {"error": {"message": "Too many requests"}}
    config = ProviderConfig(provider_type="openai_compatible", api_base_url=url, api_key="k", model="gpt-test")
    with pytest.raises(ProviderRateLimitError):
        openai_compatible.send(config, [ProviderMessage(role="user", content="Hi")])


def test_openai_compatible_malformed_response(mock_server):
    url, script = mock_server
    script.body = {"unexpected": "shape"}
    config = ProviderConfig(provider_type="openai_compatible", api_base_url=url, api_key="k", model="gpt-test")
    with pytest.raises(ProviderResponseError):
        openai_compatible.send(config, [ProviderMessage(role="user", content="Hi")])


def test_openai_compatible_server_error_is_retryable(mock_server):
    """Regression test: this module's own docstring names 5xx alongside
    timeouts and connection resets as retryable, but the HTTPError
    handling only ever special-cased 401/403/429 - every 5xx fell
    through to ProviderResponseError, whose retryable is False.
    engine.py surfaces that flag straight to the UI (`{"status": "error",
    ..., "retryable": exc.retryable}`), so a transient 502/503 from the
    user's own provider was shown as a permanent failure rather than one
    worth retrying."""
    url, script = mock_server
    script.status = 503
    script.body = {"error": {"message": "Service temporarily unavailable"}}
    config = ProviderConfig(provider_type="openai_compatible", api_base_url=url, api_key="k", model="gpt-test")
    with pytest.raises(ProviderServerError) as excinfo:
        openai_compatible.send(config, [ProviderMessage(role="user", content="Hi")])
    assert excinfo.value.retryable is True


def test_openai_compatible_custom_headers_and_organization(mock_server):
    url, script = mock_server
    script.body = {"choices": [{"message": {"content": "ok"}}], "usage": {}}
    config = ProviderConfig(
        provider_type="openai_compatible", api_base_url=url, api_key="k", model="gpt-test",
        organization_id="org-123", custom_headers={"X-Custom": "yes"},
    )
    openai_compatible.send(config, [ProviderMessage(role="user", content="Hi")])
    headers = script.requests[0]["headers"]
    assert headers["openai-organization"] == "org-123"
    assert headers["x-custom"] == "yes"


def test_anthropic_success_separates_system_prompt(mock_server):
    url, script = mock_server
    script.body = {
        "model": "claude-test",
        "content": [{"type": "text", "text": "Hi back"}],
        "usage": {"input_tokens": 10, "output_tokens": 3},
    }
    config = ProviderConfig(provider_type="anthropic", api_base_url=url, api_key="ak-test", model="claude-test")
    messages = [ProviderMessage(role="system", content="Be brief."), ProviderMessage(role="user", content="Hi")]
    response = anthropic.send(config, messages)

    assert response.content == "Hi back"
    assert response.input_tokens == 10
    sent = script.requests[0]
    assert sent["path"] == "/v1/messages"
    assert sent["headers"]["x-api-key"] == "ak-test"
    assert sent["headers"]["anthropic-version"]
    assert sent["body"]["system"] == "Be brief."
    assert sent["body"]["messages"] == [{"role": "user", "content": "Hi"}]  # system message excluded here


def test_anthropic_multiple_text_blocks_concatenated(mock_server):
    url, script = mock_server
    script.body = {"content": [{"type": "text", "text": "Part one. "}, {"type": "text", "text": "Part two."}], "usage": {}}
    config = ProviderConfig(provider_type="anthropic", api_base_url=url, api_key="k", model="claude-test")
    response = anthropic.send(config, [ProviderMessage(role="user", content="Hi")])
    assert response.content == "Part one. Part two."


def test_connection_error_for_unreachable_server():
    config = ProviderConfig(
        provider_type="openai_compatible", api_base_url="http://127.0.0.1:1", api_key="k", model="x",
        timeout_seconds=2,
    )
    with pytest.raises(Exception):  # ProviderConnectionError or ProviderTimeoutError, either is correct here
        openai_compatible.send(config, [ProviderMessage(role="user", content="Hi")])


# -- Credential store -----------------------------------------------------


def test_credential_store_round_trip_and_no_plaintext_leak(tmp_path):
    store = CredentialStore(tmp_path)
    store.set_secret("provider-a", "sk-real-secret")
    assert store.get_secret("provider-a") == "sk-real-secret"

    if store.backend_name() == "encrypted-file":
        raw = (tmp_path / "credentials.enc").read_text()
        assert "sk-real-secret" not in raw
        perms = stat.S_IMODE((tmp_path / "credentials.enc").stat().st_mode)
        assert perms == 0o600

    store.delete_secret("provider-a")
    assert store.get_secret("provider-a") is None


def test_credential_store_reports_a_backend_name(tmp_path):
    store = CredentialStore(tmp_path)
    assert store.backend_name() in ("os-keychain", "encrypted-file")


def test_credential_store_key_file_never_briefly_world_readable(tmp_path, monkeypatch):
    """Regression test: both the fallback store and its key file used to
    be written with write_bytes()/write_text() and only chmod'd to 0600
    afterward - a real window (confirmed: 0o644, the OS default) where
    the file existed more permissively before being locked down, worse
    for the key file since that's the actual secret. Fixes this by
    creating the file via os.open() with the mode set at creation, never
    write-then-chmod. This checks the implementation actually does that,
    not just the end state - patches os.chmod to fail if ever called
    after creation, since a real timing window can't be caught by
    asserting the final permission bits alone."""
    import os

    original_chmod = os.chmod

    def _fail_if_called(*args, **kwargs):
        raise AssertionError("os.chmod() was called - permissions were set after creation, not atomically")

    monkeypatch.setattr(os, "chmod", _fail_if_called)
    store = CredentialStore(tmp_path)
    if store.backend_name() != "encrypted-file":
        monkeypatch.setattr(os, "chmod", original_chmod)
        pytest.skip("OS keychain is active in this environment; the file-based fallback path isn't exercised")

    store.set_secret("provider-a", "sk-real-secret")

    key_perms = stat.S_IMODE((tmp_path / ".credential_key").stat().st_mode)
    store_perms = stat.S_IMODE((tmp_path / "credentials.enc").stat().st_mode)
    assert key_perms == 0o600
    assert store_perms == 0o600


# -- Context builder --------------------------------------------------------


@pytest.fixture
def scanned_library(db: Database, tmp_path):
    _skip_if_unavailable()
    from core.engine.methods import library as library_methods
    from core.fonts import scanner

    lib_root = tmp_path / "lib"
    lib_root.mkdir()
    shutil.copy2(SANS, lib_root / SANS.name)
    library = library_methods.create(db, {"name": "Test", "rootPath": str(lib_root)})["library"]
    scanner.scan_library(db, library["id"], logging.getLogger("test"))
    font = db.query_one("SELECT id FROM fonts WHERE library_id = ?", (library["id"],))
    return library["id"], font["id"]


def test_context_builder_renders_only_selected_items(db, scanned_library):
    _library_id, font_id = scanned_library
    text = context_builder.build_context_text(db, [{"type": "font", "id": font_id}])
    assert "LiberationSans-Regular.ttf" in text


def test_context_builder_empty_selection_is_empty_string(db):
    assert context_builder.build_context_text(db, []) == ""


def test_context_builder_unknown_type_is_skipped_not_an_error(db):
    text = context_builder.build_context_text(db, [{"type": "not-a-real-type", "id": "x"}])
    assert text == ""


def test_context_builder_renders_project_and_journal(db):
    db.execute("INSERT INTO projects (id, name, description) VALUES ('p1', 'Rebrand', 'A rebrand project')")
    db.execute("INSERT INTO journal_entries (id, title, body) VALUES ('j1', 'Kickoff notes', 'We decided on serif.')")
    text = context_builder.build_context_text(db, [{"type": "project", "id": "p1"}, {"type": "journal", "id": "j1"}])
    assert "Rebrand" in text
    assert "We decided on serif." in text


# -- Usage limits & cost estimation -----------------------------------------


def test_estimate_tokens_is_a_rough_heuristic():
    assert usage.estimate_tokens("") >= 1
    assert usage.estimate_tokens("a" * 400) == 100


def test_estimate_cost_is_none_when_not_configured():
    assert usage.estimate_cost_cents({"input_cost_per_1k_cents": None, "output_cost_per_1k_cents": None}, 1000, 1000) is None


def test_estimate_cost_computes_from_configured_rates():
    provider = {"input_cost_per_1k_cents": 10.0, "output_cost_per_1k_cents": 30.0}
    cost = usage.estimate_cost_cents(provider, input_tokens=2000, output_tokens=1000)
    assert cost == pytest.approx(2 * 10.0 + 1 * 30.0)


def test_check_limits_blocks_over_hourly_request_limit(db):
    provider = _make_provider_row(db, "openai_compatible", "http://x", max_requests_per_hour=2)
    for _ in range(2):
        usage.log_usage(db, provider_id=provider["id"], conversation_id=None, status="success")
    with pytest.raises(usage.UsageLimitError, match="Hourly"):
        usage.check_limits(db, provider, estimated_request_tokens=10)


def test_check_limits_blocks_over_daily_spending_limit(db):
    provider = _make_provider_row(db, "openai_compatible", "http://x", daily_spending_limit_cents=100)
    usage.log_usage(db, provider_id=provider["id"], conversation_id=None, status="success", estimated_cost_cents=150)
    with pytest.raises(usage.UsageLimitError, match="Daily spending"):
        usage.check_limits(db, provider, estimated_request_tokens=10)


def test_check_limits_blocks_over_max_tokens_per_request(db):
    provider = _make_provider_row(db, "openai_compatible", "http://x", max_tokens_per_request=50)
    with pytest.raises(usage.UsageLimitError, match="tokens"):
        usage.check_limits(db, provider, estimated_request_tokens=500)


def test_check_limits_passes_when_nothing_configured(db):
    provider = _make_provider_row(db, "openai_compatible", "http://x")
    usage.check_limits(db, provider, estimated_request_tokens=999999)  # should not raise


def test_blocked_attempts_are_still_logged(db):
    provider = _make_provider_row(db, "openai_compatible", "http://x", max_tokens_per_request=1)
    with pytest.raises(usage.UsageLimitError):
        usage.check_limits(db, provider, estimated_request_tokens=999)
    # check_limits itself doesn't log - the engine does, on the way to
    # blocking a real send_message() call. Verified separately below in
    # test_send_message_blocked_by_limit_leaves_a_visible_record.


# -- Prompt variable substitution -------------------------------------------


def test_extract_variables_finds_each_distinct_placeholder():
    assert prompts_module.extract_variables("Hello {{name}}, welcome to {{projectName}}!") == ["name", "projectName"]
    assert prompts_module.extract_variables("No variables here.") == []


def test_render_prompt_fills_in_supplied_variables():
    rendered = prompts_module.render_prompt("Hello {{name}}!", {"name": "Ava"})
    assert rendered == "Hello Ava!"


def test_render_prompt_leaves_missing_variables_visible():
    rendered = prompts_module.render_prompt("Hello {{name}}!", {})
    assert rendered == "Hello {{name}}!"


def test_seed_builtin_prompts_is_idempotent(db):
    first = prompts_module.seed_builtin_prompts(db)
    assert first > 0
    second = prompts_module.seed_builtin_prompts(db)
    assert second == 0  # nothing re-inserted the second time


def test_seed_builtin_prompts_respects_deletion(db):
    prompts_module.seed_builtin_prompts(db)
    row = db.query_one("SELECT id FROM ai_prompts WHERE name = 'Summarize Notes'")
    ai_methods.prompt_delete(db, {"id": row["id"]})
    prompts_module.seed_builtin_prompts(db)
    assert db.query_one("SELECT id FROM ai_prompts WHERE name = 'Summarize Notes'") is None


# -- End-to-end send_message (engine), against the mock server ------------


def test_send_message_success_persists_both_sides_and_usage(db, credential_store, mock_server):
    url, script = mock_server
    script.body = {"choices": [{"message": {"content": "Here's my answer."}}], "usage": {"prompt_tokens": 20, "completion_tokens": 6}}
    provider = _make_provider_row(db, "openai_compatible", url, has_api_key=1)
    credential_store.set_secret(provider["id"], "sk-test")
    db.execute("INSERT INTO ai_conversations (id, title, provider_id) VALUES ('c1', 'Chat', ?)", (provider["id"],))

    result = send_message(db, conversation_id="c1", provider_id=provider["id"], user_content="What font pairs with Georgia?")

    assert result["status"] == "success"
    messages = db.query("SELECT * FROM ai_messages WHERE conversation_id = 'c1' ORDER BY created_at ASC")
    assert [m["role"] for m in messages] == ["user", "assistant"]
    assert messages[1]["content"] == "Here's my answer."
    assert messages[1]["output_tokens"] == 6

    usage_row = db.query_one("SELECT * FROM ai_usage_log WHERE provider_id = ?", (provider["id"],))
    assert usage_row["status"] == "success"
    assert usage_row["input_tokens"] == 20


def test_send_message_blocked_by_limit_leaves_a_visible_record(db, credential_store):
    provider = _make_provider_row(db, "openai_compatible", "http://127.0.0.1:1", max_tokens_per_request=1)
    db.execute("INSERT INTO ai_conversations (id, title, provider_id) VALUES ('c2', 'Chat', ?)", (provider["id"],))

    result = send_message(db, conversation_id="c2", provider_id=provider["id"], user_content="A fairly long question here")

    assert result["status"] == "blocked"
    usage_row = db.query_one("SELECT * FROM ai_usage_log WHERE provider_id = ?", (provider["id"],))
    assert usage_row["status"] == "blocked"
    assistant_message = db.query_one(
        "SELECT * FROM ai_messages WHERE conversation_id = 'c2' AND role = 'assistant'"
    )
    assert assistant_message["error"]  # the reason is visible in the conversation, not just a log row


def test_send_message_provider_error_is_recorded_not_raised(db, credential_store, mock_server):
    url, script = mock_server
    script.status = 401
    script.body = {"error": {"message": "bad key"}}
    provider = _make_provider_row(db, "openai_compatible", url, has_api_key=1)
    db.execute("INSERT INTO ai_conversations (id, title, provider_id) VALUES ('c3', 'Chat', ?)", (provider["id"],))

    result = send_message(db, conversation_id="c3", provider_id=provider["id"], user_content="Hi")

    assert result["status"] == "error"
    usage_row = db.query_one("SELECT * FROM ai_usage_log WHERE provider_id = ?", (provider["id"],))
    assert usage_row["status"] == "error"


def test_send_message_only_includes_selected_context(db, credential_store, mock_server, scanned_library):
    _library_id, font_id = scanned_library
    url, script = mock_server
    script.body = {"choices": [{"message": {"content": "ok"}}], "usage": {}}
    provider = _make_provider_row(db, "openai_compatible", url, has_api_key=1)
    db.execute("INSERT INTO ai_conversations (id, title, provider_id) VALUES ('c4', 'Chat', ?)", (provider["id"],))

    send_message(
        db, conversation_id="c4", provider_id=provider["id"], user_content="Thoughts?",
        context_items=[{"type": "font", "id": font_id}],
    )

    sent_content = script.requests[0]["body"]["messages"][-1]["content"]
    assert "LiberationSans-Regular.ttf" in sent_content
    assert "Thoughts?" in sent_content


def test_send_message_token_fallback_accounts_for_full_conversation_history(db, credential_store, mock_server):
    """Regression test: when a provider's response omits `usage` (common
    for self-hosted/local OpenAI-compatible servers, which this app
    explicitly supports), the token/cost estimate logged for a turn must
    be sized against the whole request actually sent to the provider -
    prior conversation history included, since every adapter resends the
    full message list each turn - not just that turn's new message.
    Before the fix, a multi-turn conversation's logged cost silently
    shrank to "just the newest message" every turn, which would let a
    long-running conversation quietly blow past a daily/monthly spending
    limit this module exists to enforce."""
    url, script = mock_server
    provider = _make_provider_row(db, "openai_compatible", url, has_api_key=1)
    db.execute("INSERT INTO ai_conversations (id, title, provider_id) VALUES ('c-hist', 'Chat', ?)", (provider["id"],))

    script.body = {"choices": [{"message": {"content": "First answer, reasonably long as replies go."}}], "usage": {}}
    send_message(db, conversation_id="c-hist", provider_id=provider["id"], user_content="First question, also fairly long.")

    script.body = {"choices": [{"message": {"content": "Second answer."}}], "usage": {}}
    send_message(db, conversation_id="c-hist", provider_id=provider["id"], user_content="Second question.")

    # What actually went out over the wire for turn 2 (history + new turn):
    sent_messages = script.requests[-1]["body"]["messages"]
    full_text_sent = "".join(m["content"] for m in sent_messages)
    expected_tokens = usage.estimate_tokens(full_text_sent)

    usage_rows = db.query(
        "SELECT input_tokens FROM ai_usage_log WHERE conversation_id = 'c-hist' AND status = 'success' "
        "ORDER BY created_at ASC"
    )
    assert len(usage_rows) == 2

    # Sanity check that this assertion is actually meaningful: turn 2's
    # own new content alone estimates far smaller than the whole
    # conversation sent with it.
    assert usage.estimate_tokens("Second question.") < expected_tokens
    assert usage_rows[1]["input_tokens"] == expected_tokens


# -- RPC methods: provider.* -------------------------------------------------


def test_provider_create_never_returns_the_api_key(db, credential_store):
    created = ai_methods.provider_create(
        db, {"name": "OpenAI", "providerType": "openai_compatible", "apiBaseUrl": "https://api.example.com/v1",
             "model": "gpt-test", "apiKey": "sk-secret"},
    )
    assert created["hasApiKey"] is True
    assert "apiKey" not in created
    assert "sk-secret" not in json.dumps(created)
    assert credential_store.get_secret(created["id"]) == "sk-secret"


def test_provider_update_without_api_key_field_leaves_existing_key_untouched(db, credential_store):
    created = ai_methods.provider_create(
        db, {"name": "P", "providerType": "openai_compatible", "apiBaseUrl": "https://x", "model": "m", "apiKey": "sk-original"},
    )
    ai_methods.provider_update(db, {"id": created["id"], "name": "P", "providerType": "openai_compatible", "apiBaseUrl": "https://x", "model": "m", "temperature": 0.2})
    assert credential_store.get_secret(created["id"]) == "sk-original"


def test_provider_update_with_empty_api_key_clears_it(db, credential_store):
    created = ai_methods.provider_create(
        db, {"name": "P", "providerType": "openai_compatible", "apiBaseUrl": "https://x", "model": "m", "apiKey": "sk-original"},
    )
    updated = ai_methods.provider_update(
        db, {"id": created["id"], "name": "P", "providerType": "openai_compatible", "apiBaseUrl": "https://x", "model": "m", "apiKey": ""},
    )
    assert updated["hasApiKey"] is False
    assert credential_store.get_secret(created["id"]) is None


def test_provider_update_limits_missing_means_keep_and_null_means_clear(db, credential_store):
    """The provider form sends an explicit null for a limit the person blanked out. A MISSING field means 'leave it
    as it was' - so JSON dropping an `undefined` used to leave the old limit (and spending cap) in force."""
    base = {"name": "P", "providerType": "openai_compatible", "apiBaseUrl": "https://x", "model": "m"}
    created = ai_methods.provider_create(
        db, {**base, "maxRequestsPerHour": 10, "maxRequestsPerDay": 100, "dailySpendingLimitCents": 500,
             "inputCostPer1kCents": 0.3, "outputCostPer1kCents": 1.2},
    )
    assert created["maxRequestsPerHour"] == 10 and created["dailySpendingLimitCents"] == 500

    kept = ai_methods.provider_update(db, {"id": created["id"], **base, "temperature": 0.2})      # fields absent -> unchanged
    assert kept["maxRequestsPerHour"] == 10 and kept["dailySpendingLimitCents"] == 500

    cleared = ai_methods.provider_update(
        db, {"id": created["id"], **base, "maxRequestsPerHour": None, "dailySpendingLimitCents": None, "inputCostPer1kCents": None},
    )
    assert cleared["maxRequestsPerHour"] is None
    assert cleared["dailySpendingLimitCents"] is None
    assert cleared["inputCostPer1kCents"] is None
    assert cleared["maxRequestsPerDay"] == 100          # a field that was not mentioned is untouched
    assert cleared["outputCostPer1kCents"] == 1.2


def test_provider_create_rejects_unknown_provider_type(db, credential_store):
    with pytest.raises(CoreError):
        ai_methods.provider_create(db, {"name": "X", "providerType": "not-a-real-type", "apiBaseUrl": "https://x", "model": "m"})


def test_provider_crud_roundtrip(db, credential_store):
    created = ai_methods.provider_create(
        db, {"name": "Anthropic", "providerType": "anthropic", "apiBaseUrl": "https://api.anthropic.com", "model": "claude-x"},
    )
    fetched = ai_methods.provider_get(db, {"id": created["id"]})
    assert fetched["name"] == "Anthropic"

    listed = ai_methods.provider_list(db, {})
    assert any(p["id"] == created["id"] for p in listed["providers"])

    ai_methods.provider_delete(db, {"id": created["id"]})
    with pytest.raises(CoreError):
        ai_methods.provider_get(db, {"id": created["id"]})


def test_provider_test_connection_reports_failure_cleanly(db, credential_store, mock_server):
    url, script = mock_server
    script.status = 401
    script.body = {"error": {"message": "no key"}}
    created = ai_methods.provider_create(db, {"name": "P", "providerType": "openai_compatible", "apiBaseUrl": url, "model": "m"})
    result = ai_methods.provider_test_connection(db, {"id": created["id"]})
    assert result["ok"] is False
    assert "no key" in result["error"]


# -- RPC methods: conversation.* --------------------------------------------


def test_conversation_crud_tags_and_links(db, credential_store):
    provider = ai_methods.provider_create(db, {"name": "P", "providerType": "openai_compatible", "apiBaseUrl": "https://x", "model": "m"})
    conv = ai_methods.conversation_create(db, {"title": "Untitled", "providerId": provider["id"]})

    updated = ai_methods.conversation_update(db, {"id": conv["id"], "title": "Font ideas", "favorite": True, "tags": ["branding", "urgent"]})
    assert updated["title"] == "Font ideas"
    assert updated["favorite"] is True
    assert set(updated["tags"]) == {"branding", "urgent"}

    db.execute("INSERT INTO projects (id, name) VALUES ('proj1', 'Rebrand')")
    linked = ai_methods.conversation_link(db, {"id": conv["id"], "entityType": "project", "entityId": "proj1"})
    assert len(linked["links"]) == 1

    fetched = ai_methods.conversation_get(db, {"id": conv["id"]})
    assert fetched["messages"] == []

    ai_methods.conversation_delete(db, {"id": conv["id"]})
    with pytest.raises(CoreError):
        ai_methods.conversation_get(db, {"id": conv["id"]})


def test_conversation_send_message_queues_a_job(db, credential_store, manager, mock_server):
    ai_methods.set_job_manager(manager)
    manager.register("ai.sendMessage", lambda _db, params, _report: {"status": "success", "content": "queued ok"})

    url, _script = mock_server
    provider = ai_methods.provider_create(db, {"name": "P", "providerType": "openai_compatible", "apiBaseUrl": url, "model": "m"})
    conv = ai_methods.conversation_create(db, {"title": "Chat", "providerId": provider["id"]})

    result = ai_methods.conversation_send_message(db, {"id": conv["id"], "content": "Hello"})
    assert "jobId" in result


def test_conversation_export_markdown_and_json_round_trip(db, credential_store):
    conv = ai_methods.conversation_create(db, {"title": "Exportable"})
    db.execute(
        "INSERT INTO ai_messages (id, conversation_id, role, content) VALUES ('m1', ?, 'user', 'Hello there')",
        (conv["id"],),
    )
    markdown = ai_methods.conversation_export_markdown(db, {"id": conv["id"]})["markdown"]
    assert "Exportable" in markdown
    assert "Hello there" in markdown

    exported = ai_methods.conversation_export_json(db, {"id": conv["id"]})["conversation"]
    assert "id" not in exported
    imported = ai_methods.conversation_import_json(db, {"conversation": exported})
    assert imported["messages"][0]["content"] == "Hello there"
    assert imported["id"] != conv["id"]


# -- RPC methods: prompt.* ---------------------------------------------------


def test_prompt_crud_and_variable_extraction(db, credential_store):
    created = ai_methods.prompt_create(db, {"name": "My Prompt", "promptText": "Describe {{topic}} briefly."})
    assert created["variables"] == ["topic"]

    rendered = ai_methods.prompt_render(db, {"id": created["id"], "variables": {"topic": "kerning"}})
    assert rendered["rendered"] == "Describe kerning briefly."

    updated = ai_methods.prompt_update(db, {"id": created["id"], "promptText": "Explain {{topic}} and {{audience}}."})
    assert set(updated["variables"]) == {"topic", "audience"}

    ai_methods.prompt_delete(db, {"id": created["id"]})
    assert not any(p["id"] == created["id"] for p in ai_methods.prompt_list(db, {})["prompts"])


# -- RPC methods: ai.* --------------------------------------------------------


def test_get_usage_summary_reflects_logged_requests(db, credential_store):
    provider = ai_methods.provider_create(db, {"name": "P", "providerType": "openai_compatible", "apiBaseUrl": "https://x", "model": "m"})
    usage.log_usage(db, provider_id=provider["id"], conversation_id=None, status="success", input_tokens=100, output_tokens=50, estimated_cost_cents=5.0)

    summary = ai_methods.get_usage_summary(db, {"providerId": provider["id"]})
    assert summary["requestsToday"] == 1
    assert summary["inputTokensToday"] == 100
    assert summary["estimatedCostCentsToday"] == 5.0


def test_get_context_sources_lists_available_items(db):
    db.execute("INSERT INTO projects (id, name) VALUES ('p1', 'My Project')")
    sources = ai_methods.get_context_sources(db, {})
    assert any(p["label"] == "My Project" for p in sources["projects"])


def test_get_provider_types_lists_both_adapters(db):
    types = ai_methods.get_provider_types(db, {})["providerTypes"]
    assert "openai_compatible" in types
    assert "anthropic" in types


# -- Schema: Stage 9 tables appear for a pre-existing database --------------


def test_pre_stage9_database_gains_ai_tables_on_open(tmp_path):
    db_path = tmp_path / "old.db"
    conn = sqlite3.connect(str(db_path))
    conn.executescript(
        """
        CREATE TABLE schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        INSERT INTO schema_meta VALUES ('schema_version', '6');
        """
    )
    conn.commit()
    conn.close()

    database = Database(db_path)
    try:
        from core.database.db import CURRENT_SCHEMA_VERSION

        assert database.schema_version() == CURRENT_SCHEMA_VERSION
        database.execute("INSERT INTO ai_providers (id, name, provider_type, api_base_url, model) VALUES ('x', 'X', 'openai_compatible', 'https://x', 'm')")
        assert database.query_one("SELECT * FROM ai_providers WHERE id = 'x'") is not None
    finally:
        database.close()

def test_v11_migration_widens_provider_type_check_and_keeps_fks(tmp_path):
    """Databases created before Stage 9's local provider types shipped
    kept the old provider_type CHECK (openai_compatible/anthropic/google
    only), so every attempt to save an 'ollama' or 'lmstudio' provider
    died with a raw IntegrityError the UI surfaced as a generic
    core-engine failure. Opening such a database must rebuild
    ai_providers with the widened constraint AND keep ai_conversations'
    foreign key to it intact (it must not be rewritten to a dropped
    table, and ON DELETE SET NULL must still fire)."""
    from core.database.db import CURRENT_SCHEMA_VERSION, Database

    db_path = tmp_path / "old-v10.db"
    conn = sqlite3.connect(str(db_path))
    conn.executescript(
        """
        CREATE TABLE schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        INSERT INTO schema_meta VALUES ('schema_version', '10');
        CREATE TABLE ai_providers (
            id                            TEXT PRIMARY KEY,
            name                          TEXT NOT NULL,
            provider_type                 TEXT NOT NULL
                                          CHECK (provider_type IN ('openai_compatible', 'anthropic', 'google')),
            api_base_url                  TEXT NOT NULL,
            model                         TEXT NOT NULL,
            has_api_key                   INTEGER NOT NULL DEFAULT 0,
            temperature                   REAL NOT NULL DEFAULT 0.7,
            max_tokens                    INTEGER NOT NULL DEFAULT 1024,
            timeout_seconds               INTEGER NOT NULL DEFAULT 60,
            retry_count                   INTEGER NOT NULL DEFAULT 1,
            organization_id               TEXT,
            custom_headers                TEXT,
            enabled                       INTEGER NOT NULL DEFAULT 1,
            max_tokens_per_request        INTEGER,
            max_requests_per_hour         INTEGER,
            max_requests_per_day          INTEGER,
            daily_spending_limit_cents    INTEGER,
            monthly_spending_limit_cents  INTEGER,
            max_context_size              INTEGER,
            max_attachment_size_bytes     INTEGER,
            input_cost_per_1k_cents       REAL,
            output_cost_per_1k_cents      REAL,
            created_at                    TEXT NOT NULL,
            updated_at                    TEXT NOT NULL
        );
        CREATE TABLE ai_conversations (
            id          TEXT PRIMARY KEY,
            title       TEXT NOT NULL,
            favorite    INTEGER NOT NULL DEFAULT 0,
            pinned      INTEGER NOT NULL DEFAULT 0,
            provider_id TEXT REFERENCES ai_providers(id) ON DELETE SET NULL,
            created_at  TEXT NOT NULL,
            updated_at  TEXT NOT NULL
        );
        INSERT INTO ai_providers (id, name, provider_type, api_base_url, model, created_at, updated_at)
            VALUES ('p-old', 'Existing', 'openai_compatible', 'https://x', 'm', 'x', 'x');
        INSERT INTO ai_conversations (id, title, provider_id, created_at, updated_at)
            VALUES ('c1', 'Old chat', 'p-old', 'x', 'x');
        """
    )
    conn.commit()
    conn.close()

    db = Database(db_path)
    try:
        assert db.schema_version() == CURRENT_SCHEMA_VERSION
        table_sql = db.query_one(
            "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'ai_providers'"
        )["sql"]
        assert "'ollama'" in table_sql and "'lmstudio'" in table_sql

        # Existing rows survived the rebuild.
        assert db.query_one("SELECT model FROM ai_providers WHERE id = 'p-old'")["model"] == "m"
        assert db.query_one("SELECT provider_id FROM ai_conversations WHERE id = 'c1'")["provider_id"] == "p-old"

        # Both new provider types insert cleanly now.
        db.execute("INSERT INTO ai_providers (id, name, provider_type, api_base_url, model) VALUES ('l1', 'Local', 'lmstudio', 'http://localhost:1234/v1', 'm')")
        db.execute("INSERT INTO ai_providers (id, name, provider_type, api_base_url, model) VALUES ('o1', 'Ollama', 'ollama', 'http://localhost:11434/v1', 'm')")

        # The foreign key still works and ON DELETE SET NULL still fires.
        db.execute("INSERT INTO ai_conversations (id, title, provider_id, created_at, updated_at) VALUES ('c2', 'New chat', 'l1', 'x', 'x')")
        db.execute("DELETE FROM ai_providers WHERE id = 'l1'")
        assert db.query_one("SELECT provider_id FROM ai_conversations WHERE id = 'c2'")["provider_id"] is None

        # No dangling references anywhere.
        assert db.query_one("PRAGMA foreign_key_check") is None
    finally:
        db.close()
