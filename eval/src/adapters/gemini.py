import os
import json
import logging
from typing import Dict, Any, List, Optional, AsyncIterator
from google import genai
from google.genai import types

from src.adapters.base import BaseLLMAdapter, StreamEvent, RateLimiter

logger = logging.getLogger("adapter_gemini")

# Shared rate limiters per model_id to prevent quota bursts across instances
_GEMINI_RATE_LIMITERS: Dict[str, RateLimiter] = {}

class GeminiAdapter(BaseLLMAdapter):
    def __init__(self, name: str, model_id: str, params: Optional[Dict[str, Any]] = None):
        super().__init__(name, model_id, params)
        api_key = os.getenv("GEMINI_API_KEY", "").strip()
        if not api_key:
            logger.warning("GEMINI_API_KEY is not set.")
        self.client = genai.Client(api_key=api_key) if api_key else None

        # Allow model_id override or fallback from environment without code changes
        env_model = (
            os.getenv("GEMINI_MODEL")
            or os.getenv("GEMINI_MODEL_OVERRIDE")
            or os.getenv("GEMINI_MODEL_ID")
            or os.getenv("GEMINI_TEXT_MODEL")
        )
        if not self.model_id or self.model_id in ("gemini", "default", "gemini_flash"):
            self.model_id = (env_model or "gemini-3.6-flash").strip()

        # Rate limit handling (0 = unthrottled, default for paid tier)
        rpm_env = os.getenv("GEMINI_RATE_LIMIT_RPM")
        rpm = int(rpm_env) if rpm_env else int(self.params.get("rate_limit_rpm", 0))
        if rpm > 0:
            min_interval = float(self.params.get("min_request_interval_sec", 60.0 / rpm))
            if self.model_id not in _GEMINI_RATE_LIMITERS:
                _GEMINI_RATE_LIMITERS[self.model_id] = RateLimiter(
                    max_requests=rpm,
                    window_seconds=60.0,
                    min_interval_sec=min_interval
                )
            self.rate_limiter = _GEMINI_RATE_LIMITERS[self.model_id]
        else:
            self.rate_limiter = None

        # Exponential backoff on retries (e.g. on 429 / resource exhausted)
        self.max_retries = int(self.params.get("max_retries", 5))
        self.base_backoff_sec = float(self.params.get("base_backoff_sec", 2.0))

        # Thinking level / reasoning effort
        thinking_level = self.params.get("thinking_level") or os.getenv("GEMINI_THINKING_LEVEL")
        if not thinking_level:
            thinking_level = self.params.get("reasoning_effort") or os.getenv("GEMINI_REASONING_EFFORT")
        if thinking_level and str(thinking_level).upper() not in ("NONE", "OFF", "0", "FALSE", "DISABLED", "NULL"):
            self.reasoning_effort = str(thinking_level).upper()
        else:
            self.reasoning_effort = None

    def _convert_tools(self, tools: List[Dict[str, Any]]) -> Optional[List[types.Tool]]:
        if not tools:
            return None
        declarations = []
        for t in tools:
            declarations.append(
                types.FunctionDeclaration(
                    name=t["name"],
                    description=t.get("description", ""),
                    parameters=t.get("parameters", {}),
                )
            )
        return [types.Tool(function_declarations=declarations)]

    def _convert_messages(self, messages: List[Dict[str, Any]]) -> List[types.Content]:
        contents: List[types.Content] = []
        for msg in messages:
            role = msg["role"]
            if role == "user":
                contents.append(
                    types.Content(
                        role="user",
                        parts=[types.Part.from_text(text=msg["content"])]
                    )
                )
            elif role == "assistant":
                parts = []
                if msg.get("tool_calls"):
                    for tc in msg["tool_calls"]:
                        fn = tc.get("function", tc)
                        thought_sig = tc.get("thought_signature")
                        parts.append(
                            types.Part(
                                function_call=types.FunctionCall(
                                    name=fn["name"],
                                    args=fn.get("args") or fn.get("arguments") or {},
                                    id=tc.get("id") or f"call_{fn['name']}",
                                ),
                                thought_signature=thought_sig,
                            )
                        )
                if msg.get("content"):
                    parts.append(types.Part.from_text(text=msg["content"]))
                contents.append(types.Content(role="model", parts=parts))

            elif role == "tool":
                # Gemini expects tool responses in role="user" with function_response parts
                contents.append(
                    types.Content(
                        role="user",
                        parts=[
                            types.Part(
                                function_response=types.FunctionResponse(
                                    name=msg.get("name", ""),
                                    response={"result": msg["content"]},
                                    id=msg.get("tool_call_id") or "call_tool",
                                )
                            )
                        ]
                    )
                )
        return contents

    async def generate_stream(
        self,
        system_prompt: str,
        messages: List[Dict[str, Any]],
        tools: List[Dict[str, Any]],
    ) -> AsyncIterator[StreamEvent]:
        if not self.client:
            yield StreamEvent(type="error", error_message="GEMINI_API_KEY is not configured.")
            yield StreamEvent(type="done")
            return

        # Enforce rate limit (5 RPM) before initiating network request
        if self.rate_limiter:
            await self.rate_limiter.acquire()

        gemini_tools = self._convert_tools(tools)
        contents = self._convert_messages(messages)

        temp = float(self.params.get("temperature", 0.3))
        max_tokens = int(self.params.get("max_output_tokens", 1024))
        
        # Thinking config from self.reasoning_effort
        thinking_config = None
        if self.reasoning_effort:
            thinking_config = types.ThinkingConfig(thinking_level=self.reasoning_effort)

        config = types.GenerateContentConfig(
            system_instruction=system_prompt,
            tools=gemini_tools,
            temperature=temp,
            max_output_tokens=max_tokens,
            thinking_config=thinking_config,
        )

        async for chunk in await self.client.aio.models.generate_content_stream(
            model=self.model_id,
            contents=contents,
            config=config,
        ):
            # Check candidate parts for function calls with their thought signatures
            if chunk.candidates:
                for cand in chunk.candidates:
                    if cand.content and cand.content.parts:
                        for idx, p in enumerate(cand.content.parts):
                            if p.function_call:
                                fc = p.function_call
                                call_id = getattr(fc, "id", None) or f"gemini_call_{idx}"
                                thought_sig = getattr(p, "thought_signature", None)
                                yield StreamEvent(
                                    type="tool_call",
                                    tool_call_id=call_id,
                                    tool_name=fc.name,
                                    tool_args=fc.args or {},
                                    thought_signature=thought_sig,
                                )

            # Check text safely without throwing ValueError if candidate has no text part
            try:
                text_content = chunk.text
                if text_content:
                    yield StreamEvent(
                        type="text_delta",
                        text=text_content,
                    )
            except (ValueError, AttributeError):
                pass

            # Check token usage
            if chunk.usage_metadata:
                in_tok = chunk.usage_metadata.prompt_token_count
                out_tok = chunk.usage_metadata.candidates_token_count
                yield StreamEvent(
                    type="usage",
                    input_tokens=in_tok,
                    output_tokens=out_tok,
                )

        yield StreamEvent(type="done")
