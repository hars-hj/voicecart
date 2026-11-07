import time
import asyncio
import logging
from abc import ABC, abstractmethod
from dataclasses import dataclass
from typing import Dict, Any, List, Optional, AsyncIterator, Literal

logger = logging.getLogger("eval_adapter")

EventType = Literal["text_delta", "tool_call", "usage", "done", "error"]

@dataclass
class StreamEvent:
    type: EventType
    text: Optional[str] = None
    tool_call_id: Optional[str] = None
    tool_name: Optional[str] = None
    tool_args: Optional[Dict[str, Any]] = None
    input_tokens: Optional[int] = None
    output_tokens: Optional[int] = None
    error_message: Optional[str] = None
    thought_signature: Optional[bytes] = None

class RateLimiter:
    """
    Sliding-window asynchronous rate limiter ensuring at most max_requests
    per window_seconds, with an optional minimum interval between consecutive requests.
    """
    def __init__(self, max_requests: int = 5, window_seconds: float = 60.0, min_interval_sec: float = 0.0):
        self.max_requests = max(1, max_requests)
        self.window_seconds = window_seconds
        self.min_interval_sec = min_interval_sec
        self.timestamps: List[float] = []
        self._lock = asyncio.Lock()

    async def acquire(self) -> float:
        """
        Waits asynchronously if necessary to respect the rate limit.
        Returns the duration waited in seconds.
        """
        async with self._lock:
            now = time.perf_counter()
            # Prune timestamps older than window_seconds
            cutoff = now - self.window_seconds
            self.timestamps = [t for t in self.timestamps if t > cutoff]

            wait_needed = 0.0

            # 1. Check window count limit (e.g. 5 requests per 60s)
            if len(self.timestamps) >= self.max_requests:
                oldest = self.timestamps[0]
                window_wait = (oldest + self.window_seconds) - now + 0.15
                if window_wait > wait_needed:
                    wait_needed = window_wait

            # 2. Check minimum interval between consecutive requests (e.g. 12s for 5 RPM)
            if self.timestamps and self.min_interval_sec > 0:
                last_time = self.timestamps[-1]
                interval_wait = (last_time + self.min_interval_sec) - now
                if interval_wait > wait_needed:
                    wait_needed = interval_wait

            if wait_needed > 0.05:
                logger.info(f"Rate limit throttle ({self.max_requests} RPM): waiting {wait_needed:.1f}s before request...")
                await asyncio.sleep(wait_needed)
                now = time.perf_counter()

            self.timestamps.append(now)
            return wait_needed

class BaseLLMAdapter(ABC):
    def __init__(self, name: str, model_id: str, params: Optional[Dict[str, Any]] = None):
        self.name = name
        self.model_id = model_id
        self.params = params or {}
        self.reasoning_effort: Optional[str] = (
            self.params.get("reasoning_effort")
            or self.params.get("thinking_level")
        )
        self.max_retries = 3
        self.base_backoff_sec = 2.0
        self.is_fallback_mode = False
        self.fallback_mode_label = ""
        self.rate_limiter: Optional[RateLimiter] = None

    @abstractmethod
    async def generate_stream(
        self,
        system_prompt: str,
        messages: List[Dict[str, Any]],
        tools: List[Dict[str, Any]],
    ) -> AsyncIterator[StreamEvent]:
        """Yields streamed events (text_delta, tool_call, usage, done, error)."""
        pass

    async def generate_with_retry(
        self,
        system_prompt: str,
        messages: List[Dict[str, Any]],
        tools: List[Dict[str, Any]],
    ) -> AsyncIterator[StreamEvent]:
        """Wraps generate_stream with exponential backoff retries for transient 429/5xx errors."""
        last_error = None
        for attempt in range(self.max_retries):
            try:
                events_yielded = 0
                async for event in self.generate_stream(system_prompt, messages, tools):
                    events_yielded += 1
                    yield event
                    if event.type == "error":
                        raise RuntimeError(event.error_message or "Stream emitted error event")
                return
            except Exception as e:
                last_error = e
                err_str = str(e).lower()
                is_transient = any(code in err_str for code in [
                    "429", "500", "502", "503", "504", "timeout",
                    "resource_exhausted", "unavailable", "quota",
                    "rate limit", "ratelimit", "too many requests", "overloaded"
                ])
                if is_transient and attempt < self.max_retries - 1:
                    wait_time = self.base_backoff_sec * (2 ** attempt)
                    if "retry-after:" in err_str:
                        try:
                            after_val = err_str.split("retry-after:")[1].split()[0].rstrip("s").rstrip(")")
                            wait_time = max(wait_time, float(after_val))
                        except Exception:
                            pass

                    logger.warning(f"[{self.name}] Transient error on attempt {attempt+1}/{self.max_retries}: {e}. Retrying in {wait_time:.1f}s...")
                    await asyncio.sleep(wait_time)
                else:
                    logger.error(f"[{self.name}] Non-transient or final attempt failed: {e}")
                    yield StreamEvent(type="error", error_message=str(last_error))
                    yield StreamEvent(type="done")
                    return
