import os
import json
import logging
import httpx
from typing import Dict, Any, List, Optional, AsyncIterator

from src.adapters.base import BaseLLMAdapter, StreamEvent, RateLimiter

logger = logging.getLogger("adapter_scalemax")

_SCALEMAX_RATE_LIMITERS: Dict[str, RateLimiter] = {}

class ScaleMaxAdapter(BaseLLMAdapter):
    """
    OpenAI-compatible adapter for ScaleMax API (api.scalemax.pro) to route
    Gemini (and other candidate) models with native function calling and SSE streaming.
    """
    def __init__(
        self,
        name: str = "ScaleMax Gemini",
        model_id: str = "gemini-2.5-flash",
        params: Optional[Dict[str, Any]] = None,
    ):
        super().__init__(name, model_id, params)
        self.api_key = (
            os.getenv("SCALEMAX_APIKEY")
            or os.getenv("SCALEMAX_API_KEY")
            or os.getenv("OPENAI_API_KEY")
            or ""
        ).strip()

        # Model ID fallback from environment if default / generic
        env_model = os.getenv("GEMINI_MODEL") or os.getenv("SCALEMAX_MODEL")
        if not self.model_id or self.model_id in ("gemini", "default", "scalemax"):
            self.model_id = (env_model or "gemini-2.5-flash").strip()

        # Base URL: Supports API-Credit (default /v1) and Token-Budget (/token/v1)
        raw_base = (
            os.getenv("SCALEMAX_BASE_URL")
            or os.getenv("OPENAI_BASE_URL")
            or "https://api.scalemax.pro/v1"
        ).rstrip("/")
        self.base_url = raw_base
        self.chat_url = f"{self.base_url}/chat/completions"

        # Rate limiting: ScaleMax is paid/high-throughput, unthrottled by default
        rpm_env = os.getenv("SCALEMAX_RATE_LIMIT_RPM") or os.getenv("GEMINI_RATE_LIMIT_RPM")
        rpm = int(rpm_env) if rpm_env else int(self.params.get("rate_limit_rpm", 0))
        if rpm > 0:
            min_interval = float(self.params.get("min_request_interval_sec", 60.0 / rpm))
            if self.model_id not in _SCALEMAX_RATE_LIMITERS:
                _SCALEMAX_RATE_LIMITERS[self.model_id] = RateLimiter(
                    max_requests=rpm,
                    window_seconds=60.0,
                    min_interval_sec=min_interval,
                )
            self.rate_limiter = _SCALEMAX_RATE_LIMITERS[self.model_id]
        else:
            self.rate_limiter = None

        self.max_retries = int(self.params.get("max_retries", 5))
        self.base_backoff_sec = float(self.params.get("base_backoff_sec", 2.0))

        # Reasoning / thinking effort
        reasoning = self.params.get("reasoning_effort") or os.getenv("GEMINI_REASONING_EFFORT")
        if not reasoning:
            thinking = self.params.get("thinking_level") or os.getenv("GEMINI_THINKING_LEVEL")
            if thinking and str(thinking).upper() not in ("NONE", "OFF", "0", "FALSE", "DISABLED", "NULL"):
                reasoning = str(thinking).lower()
        if reasoning and str(reasoning).lower() not in ("none", "off", "null", "false"):
            self.reasoning_effort = str(reasoning).lower()
        else:
            self.reasoning_effort = None

    def _convert_tools(self, tools: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
        return [
            {
                "type": "function",
                "function": {
                    "name": t["name"],
                    "description": t.get("description", ""),
                    "parameters": t.get("parameters", {}),
                }
            }
            for t in tools
        ]

    def _convert_messages(self, system_prompt: str, messages: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
        formatted = [{"role": "system", "content": system_prompt}]
        for msg in messages:
            role = msg["role"]
            if role == "user":
                formatted.append({"role": "user", "content": str(msg["content"])})
            elif role == "assistant":
                m: Dict[str, Any] = {"role": "assistant"}
                if msg.get("content"):
                    m["content"] = msg["content"]
                if msg.get("tool_calls"):
                    tool_calls_openai = []
                    for idx, tc in enumerate(msg["tool_calls"]):
                        fn = tc.get("function", tc)
                        args_raw = fn.get("args") or fn.get("arguments") or {}
                        args_str = json.dumps(args_raw, ensure_ascii=False) if not isinstance(args_raw, str) else args_raw
                        tool_calls_openai.append({
                            "id": tc.get("id") or f"call_{idx}_{fn.get('name', 'tool')}",
                            "type": "function",
                            "function": {
                                "name": fn.get("name", ""),
                                "arguments": args_str,
                            }
                        })
                    m["tool_calls"] = tool_calls_openai
                formatted.append(m)
            elif role == "tool":
                res = msg.get("content")
                if not isinstance(res, str):
                    res = json.dumps(res, ensure_ascii=False)
                formatted.append({
                    "role": "tool",
                    "tool_call_id": msg.get("tool_call_id") or "call_tool",
                    "content": res,
                })
        return formatted

    async def generate_stream(
        self,
        system_prompt: str,
        messages: List[Dict[str, Any]],
        tools: List[Dict[str, Any]],
    ) -> AsyncIterator[StreamEvent]:
        if not self.api_key:
            yield StreamEvent(type="error", error_message="SCALEMAX_APIKEY is not configured.")
            yield StreamEvent(type="done")
            return

        if self.rate_limiter:
            await self.rate_limiter.acquire()

        headers = {
            "Authorization": f"Bearer {self.api_key}",
            "Content-Type": "application/json",
        }

        temp = float(self.params.get("temperature", 0.3))
        max_tokens = int(self.params.get("max_output_tokens", 1024))

        payload: Dict[str, Any] = {
            "model": self.model_id,
            "messages": self._convert_messages(system_prompt, messages),
            "temperature": temp,
            "max_tokens": max_tokens,
            "stream": True,
        }

        # Reasoning / thinking effort for OpenAI-compatible reasoning models
        if self.reasoning_effort:
            payload["reasoning_effort"] = self.reasoning_effort

        if tools:
            payload["tools"] = self._convert_tools(tools)
            payload["tool_choice"] = "auto"

        # Attempt call; if base_url is /v1 and returns 401 on token key, support fallback to /token/v1
        endpoints_to_try = [self.chat_url]
        if "/token/v1" not in self.base_url and "scalemax.pro" in self.base_url:
            endpoints_to_try.append("https://api.scalemax.pro/token/v1/chat/completions")

        for endpoint in endpoints_to_try:
            try:
                async with httpx.AsyncClient(timeout=60.0) as client:
                    async with client.stream("POST", endpoint, headers=headers, json=payload) as response:
                        if response.status_code == 401 and endpoint == endpoints_to_try[0] and len(endpoints_to_try) > 1:
                            logger.info(f"ScaleMax {endpoint} returned 401; trying token budget endpoint...")
                            continue

                        if response.status_code != 200:
                            err_body = await response.aread()
                            err_text = err_body.decode("utf-8", errors="ignore")
                            retry_after = response.headers.get("retry-after")
                            retry_msg = f" (retry-after: {retry_after}s)" if retry_after else ""
                            raise RuntimeError(f"ScaleMax API returned HTTP {response.status_code}: {err_text}{retry_msg}")

                        active_tool_calls: Dict[int, Dict[str, Any]] = {}
                        async for line in response.aiter_lines():
                            if not line or not line.startswith("data: "):
                                continue
                            data_str = line[6:].strip()
                            if data_str == "[DONE]":
                                break

                            try:
                                chunk = json.loads(data_str)
                            except json.JSONDecodeError:
                                continue

                            choices = chunk.get("choices", [])
                            if not choices:
                                usage = chunk.get("usage")
                                if usage:
                                    yield StreamEvent(
                                        type="usage",
                                        input_tokens=usage.get("prompt_tokens"),
                                        output_tokens=usage.get("completion_tokens"),
                                    )
                                continue

                            delta = choices[0].get("delta", {})

                            if delta.get("content"):
                                yield StreamEvent(type="text_delta", text=delta["content"])

                            if delta.get("tool_calls"):
                                for tc_chunk in delta["tool_calls"]:
                                    idx = tc_chunk.get("index", 0)
                                    if idx not in active_tool_calls:
                                        active_tool_calls[idx] = {
                                            "id": tc_chunk.get("id") or f"call_{idx}",
                                            "name": "",
                                            "arguments": "",
                                        }
                                    if tc_chunk.get("id"):
                                        active_tool_calls[idx]["id"] = tc_chunk["id"]
                                    fn = tc_chunk.get("function", {})
                                    if fn.get("name"):
                                        active_tool_calls[idx]["name"] += fn["name"]
                                    if fn.get("arguments"):
                                        active_tool_calls[idx]["arguments"] += fn["arguments"]

                        # Emit all assembled tool calls
                        for idx, tc in sorted(active_tool_calls.items()):
                            call_name = tc["name"]
                            call_id = tc["id"]
                            raw_args = tc["arguments"]
                            try:
                                parsed_args = json.loads(raw_args) if raw_args else {}
                            except json.JSONDecodeError:
                                parsed_args = {"raw": raw_args}

                            yield StreamEvent(
                                type="tool_call",
                                tool_call_id=call_id,
                                tool_name=call_name,
                                tool_args=parsed_args,
                            )

                yield StreamEvent(type="done")
                return

            except Exception as e:
                if endpoint == endpoints_to_try[0] and len(endpoints_to_try) > 1 and "401" in str(e):
                    continue
                raise e

