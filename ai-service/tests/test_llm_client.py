"""LLM client tests. The network call (`llm_client._urlopen`) is always stubbed."""

import io
import json
import socket
import threading
import time
import urllib.error

import pytest

from app import config
from app.rag import llm_client
from app.rag.llm_client import (
    FakeLLM,
    LLMConfigError,
    LLMResponseError,
    LLMTimeoutError,
    LLMUnavailableError,
    LlamaServerClient,
)

MESSAGES = [{"role": "system", "content": "rules"}, {"role": "user", "content": "question"}]


class FakeResponse:
    def __init__(self, body: bytes, status: int = 200):
        self._body, self.status = body, status

    def read(self) -> bytes:
        return self._body

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


def reply_json(text="Meiosis produces gametes [S1].", finish="stop"):
    return json.dumps({
        "choices": [{"message": {"role": "assistant", "content": text}, "finish_reason": finish}],
        "usage": {"prompt_tokens": 120, "completion_tokens": 9},
    }).encode()


@pytest.fixture
def capture(monkeypatch):
    """Stub the network: record requests and return a canned llama-server reply."""
    sent = []

    def fake_urlopen(request, timeout):
        sent.append({"request": request, "timeout": timeout})
        return FakeResponse(reply_json())

    monkeypatch.setattr(llm_client, "_urlopen", fake_urlopen)
    return sent


def stub_raise(monkeypatch, exc):
    def fake_urlopen(request, timeout):
        raise exc

    monkeypatch.setattr(llm_client, "_urlopen", fake_urlopen)


# --- request formatting ---------------------------------------------------------

def test_request_format(capture):
    LlamaServerClient().generate(MESSAGES)

    request = capture[0]["request"]
    assert request.full_url == "http://127.0.0.1:8090/v1/chat/completions"
    assert request.get_method() == "POST"
    assert request.get_header("Content-type") == "application/json"
    assert json.loads(request.data) == {
        "messages": MESSAGES, "max_tokens": config.LLM_MAX_TOKENS, "temperature": 0.0, "seed": 42, "stream": False,
    }
    assert capture[0]["timeout"] == config.LLM_TIMEOUT_S


def test_explicit_settings_override_config(capture):
    LlamaServerClient(base_url="http://localhost:9000/", timeout_s=5).generate(MESSAGES, max_tokens=50, temperature=0.2)

    body = json.loads(capture[0]["request"].data)
    assert capture[0]["request"].full_url == "http://localhost:9000/v1/chat/completions"
    assert (body["max_tokens"], body["temperature"], capture[0]["timeout"]) == (50, 0.2, 5)


def test_settings_come_from_config(capture, monkeypatch):
    monkeypatch.setattr(config, "LLM_URL", "http://127.0.0.1:7777")
    monkeypatch.setattr(config, "LLM_MAX_TOKENS", 99)
    monkeypatch.setattr(config, "LLM_TIMEOUT_S", 12.0)

    LlamaServerClient().generate(MESSAGES)

    assert capture[0]["request"].full_url.startswith("http://127.0.0.1:7777/")
    assert json.loads(capture[0]["request"].data)["max_tokens"] == 99
    assert capture[0]["timeout"] == 12.0


def test_reply_is_parsed(capture):
    reply = LlamaServerClient().generate(MESSAGES)

    assert reply.text == "Meiosis produces gametes [S1]."
    assert (reply.prompt_tokens, reply.completion_tokens, reply.finish_reason) == (120, 9, "stop")
    assert reply.seconds >= 0


def test_reply_text_is_stripped_and_usage_is_optional(monkeypatch):
    body = json.dumps({"choices": [{"message": {"content": "  answer [S1]\n"}}]}).encode()
    monkeypatch.setattr(llm_client, "_urlopen", lambda request, timeout: FakeResponse(body))

    reply = LlamaServerClient().generate(MESSAGES)

    assert reply.text == "answer [S1]"
    assert (reply.prompt_tokens, reply.completion_tokens, reply.finish_reason) == (None, None, None)


@pytest.mark.parametrize("bad", [[], [{"role": "hacker", "content": "x"}], [{"role": "user", "content": 5}], ["text"]])
def test_invalid_messages_are_rejected_before_any_network_call(capture, bad):
    with pytest.raises(LLMConfigError):
        LlamaServerClient().generate(bad)
    assert capture == []


# --- local-only safety ----------------------------------------------------------

@pytest.mark.parametrize("url", ["https://api.openai.com", "http://api.anthropic.com", "http://192.168.1.5:8090",
                                 "https://127.0.0.1:8090", "ftp://localhost", "http://127.0.0.1.evil.com"])
def test_non_local_urls_are_refused(url):
    with pytest.raises(LLMConfigError, match="on this machine"):
        LlamaServerClient(base_url=url)


@pytest.mark.parametrize("url", ["http://127.0.0.1:8090", "http://localhost:8090", "http://[::1]:8090"])
def test_local_urls_are_allowed(url):
    LlamaServerClient(base_url=url)


def test_invalid_timeout_is_refused():
    with pytest.raises(LLMConfigError, match="timeout"):
        LlamaServerClient(timeout_s=0)


# --- errors ---------------------------------------------------------------------

def test_connection_refused_is_unavailable(monkeypatch):
    stub_raise(monkeypatch, urllib.error.URLError(ConnectionRefusedError(111, "Connection refused")))

    with pytest.raises(LLMUnavailableError, match="Cannot reach the local LLM"):
        LlamaServerClient().generate(MESSAGES)


def test_http_503_is_unavailable(monkeypatch):
    stub_raise(monkeypatch, urllib.error.HTTPError("u", 503, "Loading model", {}, io.BytesIO(b"")))

    with pytest.raises(LLMUnavailableError, match="503"):
        LlamaServerClient().generate(MESSAGES)


@pytest.mark.parametrize("status", [400, 404, 500])
def test_other_http_errors_are_bad_responses(monkeypatch, status):
    stub_raise(monkeypatch, urllib.error.HTTPError("u", status, "error", {}, io.BytesIO(b"")))

    with pytest.raises(LLMResponseError, match=str(status)):
        LlamaServerClient().generate(MESSAGES)


@pytest.mark.parametrize("exc", [
    socket.timeout("timed out"),
    TimeoutError("timed out"),
    urllib.error.URLError(socket.timeout("timed out")),
])
def test_timeouts_raise_timeout_error(monkeypatch, exc):
    stub_raise(monkeypatch, exc)

    with pytest.raises(LLMTimeoutError, match="did not answer within 180 s"):
        LlamaServerClient().generate(MESSAGES)


def test_connection_reset_is_unavailable(monkeypatch):
    stub_raise(monkeypatch, ConnectionResetError(104, "Connection reset by peer"))

    with pytest.raises(LLMUnavailableError, match="Connection to the local LLM failed"):
        LlamaServerClient().generate(MESSAGES)


@pytest.mark.parametrize("body", [
    b"not json",
    b"\xff\xfe",
    b"{}",
    json.dumps({"choices": []}).encode(),
    json.dumps({"choices": [{"message": {}}]}).encode(),
    json.dumps({"choices": [{"message": {"content": None}}]}).encode(),
    json.dumps({"choices": [{"message": {"content": ["list"]}}]}).encode(),
    json.dumps(["not", "an", "object"]).encode(),
])
def test_malformed_replies_raise_response_error(monkeypatch, body):
    monkeypatch.setattr(llm_client, "_urlopen", lambda request, timeout: FakeResponse(body))

    with pytest.raises(LLMResponseError):
        LlamaServerClient().generate(MESSAGES)


def test_error_codes_match_api_conventions():
    assert (LLMUnavailableError.code, LLMTimeoutError.code, LLMResponseError.code) == (
        "llm_unavailable", "llm_timeout", "llm_bad_response")


# --- one request at a time --------------------------------------------------------

def test_requests_are_sent_one_at_a_time(monkeypatch):
    active, peak = [0], [0]
    lock = threading.Lock()

    def slow_urlopen(request, timeout):
        with lock:
            active[0] += 1
            peak[0] = max(peak[0], active[0])
        time.sleep(0.05)
        with lock:
            active[0] -= 1
        return FakeResponse(reply_json())

    monkeypatch.setattr(llm_client, "_urlopen", slow_urlopen)
    clients = [LlamaServerClient(), LlamaServerClient()]  # the lock is shared between instances
    threads = [threading.Thread(target=clients[i % 2].generate, args=(MESSAGES,)) for i in range(4)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()

    assert peak[0] == 1


# --- health -----------------------------------------------------------------------

def test_health_true_when_server_ok(monkeypatch):
    monkeypatch.setattr(llm_client, "_urlopen", lambda url, timeout: FakeResponse(b'{"status":"ok"}'))

    assert LlamaServerClient().health() is True


def test_health_false_when_server_down(monkeypatch):
    stub_raise(monkeypatch, urllib.error.URLError(ConnectionRefusedError(111, "refused")))

    assert LlamaServerClient().health() is False


# --- FakeLLM and the safety fixture -----------------------------------------------

def test_fake_llm_returns_scripted_replies_and_records_calls():
    fake = FakeLLM(replies=["first [S1]", "second [S2]"])

    texts = [fake.generate(MESSAGES, max_tokens=10).text for _ in range(3)]

    assert texts == ["first [S1]", "second [S2]", "second [S2]"]  # last reply repeats
    assert len(fake.calls) == 3
    assert fake.calls[0] == {"messages": MESSAGES, "max_tokens": 10, "temperature": None}


def test_fake_llm_is_deterministic():
    assert FakeLLM().generate(MESSAGES) == FakeLLM().generate(MESSAGES)


def test_fake_llm_can_raise_configured_error():
    fake = FakeLLM(error=LLMTimeoutError("slow"))

    with pytest.raises(LLMTimeoutError):
        fake.generate(MESSAGES)
    assert len(fake.calls) == 1


def test_fake_llm_validates_messages_like_the_real_client():
    with pytest.raises(LLMConfigError):
        FakeLLM().generate([{"role": "user"}])


def test_real_llm_calls_are_blocked_in_ordinary_tests():
    # conftest.block_real_llm_calls replaces _urlopen; nothing reaches the network.
    with pytest.raises(AssertionError, match="real LLM server"):
        LlamaServerClient().generate(MESSAGES)
    with pytest.raises(AssertionError, match="real LLM server"):  # loud, not silently "down"
        LlamaServerClient().health()


def test_queued_request_gives_up_after_timeout_instead_of_waiting_forever(monkeypatch):
    # Integration fix (7e): a request waiting for the busy llama-server must not exceed timeout_s.
    release = threading.Event()

    def busy_urlopen(request, timeout):
        release.wait(5)
        return FakeResponse(reply_json())

    monkeypatch.setattr(llm_client, "_urlopen", busy_urlopen)
    first = threading.Thread(target=LlamaServerClient(timeout_s=5).generate, args=(MESSAGES,))
    first.start()
    time.sleep(0.05)  # let the first request take the slot

    start = time.perf_counter()
    with pytest.raises(LLMUnavailableError, match="busy"):
        LlamaServerClient(timeout_s=0.2).generate(MESSAGES)
    waited = time.perf_counter() - start

    release.set()
    first.join()
    assert 0.15 < waited < 1.0


def test_lock_is_released_after_errors(monkeypatch):
    stub_raise(monkeypatch, urllib.error.URLError(ConnectionRefusedError(111, "refused")))
    for _ in range(2):  # a leaked lock would make the second call wait and fail with "busy"
        with pytest.raises(LLMUnavailableError, match="Cannot reach"):
            LlamaServerClient(timeout_s=0.2).generate(MESSAGES)
