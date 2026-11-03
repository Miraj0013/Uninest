"""Talk to the local LLM (llama.cpp `llama-server`) over HTTP on this machine.

- `LLMClient` is the interface the RAG pipeline depends on.
- `LlamaServerClient` calls llama-server's chat endpoint
  (`POST /v1/chat/completions`) with the standard library only. It refuses
  any URL that is not on this computer, so no external AI API can be used.
- `FakeLLM` returns scripted replies for tests.

llama-server runs with one slot (`-np 1`), so requests are sent one at a time.
"""

import json
import socket
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Sequence
from dataclasses import dataclass, field
from typing import Protocol

from app import config

LOCAL_HOSTS = {"127.0.0.1", "localhost", "::1"}
ROLES = {"system", "user", "assistant"}

# Indirection so tests can replace the network call (and conftest can block it).
_urlopen = urllib.request.urlopen


class LLMError(Exception):
    """Base class for LLM problems; `code` matches the API error codes."""

    code = "llm_error"


class LLMConfigError(LLMError):
    code = "llm_config_error"


class LLMUnavailableError(LLMError):
    code = "llm_unavailable"


class LLMTimeoutError(LLMError):
    code = "llm_timeout"


class LLMResponseError(LLMError):
    code = "llm_bad_response"


@dataclass
class LLMReply:
    text: str
    prompt_tokens: int | None = None
    completion_tokens: int | None = None
    finish_reason: str | None = None  # "stop" or "length" (hit max_tokens)
    seconds: float = 0.0


class LLMClient(Protocol):
    def generate(self, messages: Sequence[dict], max_tokens: int | None = None,
                 temperature: float | None = None) -> LLMReply: ...


def _validate_messages(messages: Sequence[dict]) -> list[dict]:
    if not messages:
        raise LLMConfigError("At least one message is required.")
    clean = []
    for message in messages:
        if not isinstance(message, dict) or message.get("role") not in ROLES or not isinstance(message.get("content"), str):
            raise LLMConfigError(f"Invalid chat message: {message!r:.100}")
        clean.append({"role": message["role"], "content": message["content"]})
    return clean


def _is_timeout(exc: BaseException) -> bool:
    return isinstance(exc, (TimeoutError, socket.timeout))


class LlamaServerClient:
    """Client for a llama-server running on this machine."""

    _lock = threading.Lock()  # shared: there is one llama-server with one slot

    def __init__(self, base_url: str | None = None, timeout_s: float | None = None):
        self.base_url = (base_url or config.LLM_URL).rstrip("/")
        self.timeout_s = config.LLM_TIMEOUT_S if timeout_s is None else timeout_s
        parsed = urllib.parse.urlparse(self.base_url)
        if parsed.scheme != "http" or parsed.hostname not in LOCAL_HOSTS:
            raise LLMConfigError(
                f"LLM URL must be http on this machine ({', '.join(sorted(LOCAL_HOSTS))}); got {self.base_url!r}."
            )
        if self.timeout_s <= 0:
            raise LLMConfigError("timeout_s must be positive.")

    def generate(self, messages: Sequence[dict], max_tokens: int | None = None,
                 temperature: float | None = None) -> LLMReply:
        body = {
            "messages": _validate_messages(messages),
            "max_tokens": config.LLM_MAX_TOKENS if max_tokens is None else max_tokens,
            "temperature": config.LLM_TEMPERATURE if temperature is None else temperature,
            "seed": 42,  # with temperature 0 this makes answers repeatable
            "stream": False,
        }
        request = urllib.request.Request(
            f"{self.base_url}/v1/chat/completions", data=json.dumps(body).encode("utf-8"),
            headers={"Content-Type": "application/json"}, method="POST",
        )
        # Wait for our turn at most timeout_s; otherwise queued requests could wait forever.
        if not self._lock.acquire(timeout=self.timeout_s):
            raise LLMUnavailableError("The local LLM is busy with another request.")
        try:
            start = time.perf_counter()
            raw = self._send(request)
            seconds = time.perf_counter() - start
        finally:
            self._lock.release()
        return self._parse(raw, seconds)

    def health(self) -> bool:
        """True if llama-server answers /health with 200 (model loaded)."""
        try:
            with _urlopen(f"{self.base_url}/health", timeout=2) as response:
                return response.status == 200
        except (urllib.error.URLError, OSError):
            return False

    def _send(self, request: urllib.request.Request) -> bytes:
        try:
            with _urlopen(request, timeout=self.timeout_s) as response:
                return response.read()
        except urllib.error.HTTPError as exc:
            if exc.code == 503:  # llama-server: model still loading or busy
                raise LLMUnavailableError("The local LLM is loading or busy (HTTP 503).") from exc
            raise LLMResponseError(f"The local LLM returned HTTP {exc.code}.") from exc
        except urllib.error.URLError as exc:
            if _is_timeout(exc.reason):
                raise LLMTimeoutError(f"The local LLM did not answer within {self.timeout_s:.0f} s.") from exc
            raise LLMUnavailableError(f"Cannot reach the local LLM at {self.base_url} ({exc.reason}).") from exc
        except OSError as exc:  # includes TimeoutError / socket.timeout while reading
            if _is_timeout(exc):
                raise LLMTimeoutError(f"The local LLM did not answer within {self.timeout_s:.0f} s.") from exc
            raise LLMUnavailableError(f"Connection to the local LLM failed ({exc}).") from exc

    @staticmethod
    def _parse(raw: bytes, seconds: float) -> LLMReply:
        try:
            data = json.loads(raw)
            choice = data["choices"][0]
            text = choice["message"]["content"]
        except (json.JSONDecodeError, UnicodeDecodeError, KeyError, IndexError, TypeError) as exc:
            raise LLMResponseError("The local LLM returned an unexpected response format.") from exc
        if not isinstance(text, str):
            raise LLMResponseError("The local LLM returned a non-text answer.")
        usage = data.get("usage") if isinstance(data.get("usage"), dict) else {}
        return LLMReply(
            text=text.strip(),
            prompt_tokens=usage.get("prompt_tokens"),
            completion_tokens=usage.get("completion_tokens"),
            finish_reason=choice.get("finish_reason"),
            seconds=round(seconds, 3),
        )


@dataclass
class FakeLLM:
    """Test double: returns scripted replies in order (the last one repeats) and records every call."""

    replies: list[str] = field(default_factory=lambda: ["Fake answer [S1]"])
    error: LLMError | None = None  # if set, generate() raises it
    calls: list[dict] = field(default_factory=list)

    def generate(self, messages: Sequence[dict], max_tokens: int | None = None,
                 temperature: float | None = None) -> LLMReply:
        self.calls.append({"messages": _validate_messages(messages), "max_tokens": max_tokens,
                           "temperature": temperature})
        if self.error is not None:
            raise self.error
        text = self.replies[min(len(self.calls), len(self.replies)) - 1]
        return LLMReply(text=text, prompt_tokens=0, completion_tokens=len(text.split()), finish_reason="stop")
