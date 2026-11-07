import os
import re
import json
import logging
import httpx
from typing import Dict, Any, List, Optional, AsyncIterator

from src.adapters.base import BaseLLMAdapter, StreamEvent

logger = logging.getLogger("adapter_sarvam")

class SarvamAdapter(BaseLLMAdapter):
    def __init__(self, name: str, model_id: str, params: Optional[Dict[str, Any]] = None, use_json_fallback: bool = False):
        super().__init__(name, model_id, params)
        self.api_key = os.getenv("SARVAM_API_KEY", "").strip()
        self.api_url = os.getenv("SARVAM_BASE_URL", "https://api.sarvam.ai/v1/chat/completions")
        self.is_fallback_mode = use_json_fallback
        if self.is_fallback_mode:
            self.fallback_mode_label = "non-native tool calling"
        else:
            self.fallback_mode_label = "native tool calling"

        raw_effort = self.params.get("reasoning_effort") or os.getenv("SARVAM_REASONING_EFFORT")
        if raw_effort and str(raw_effort).strip().lower() in ("low", "medium", "high"):
            self.reasoning_effort = str(raw_effort).strip().lower()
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
                m = {"role": "assistant"}
                if msg.get("content"):
                    m["content"] = msg["content"]
                if msg.get("tool_calls"):
                    tool_calls_openai = []
                    for idx, tc in enumerate(msg["tool_calls"]):
                        fn = tc.get("function", tc)
                        args_str = fn.get("args") or fn.get("arguments") or {}
                        if not isinstance(args_str, str):
                            args_str = json.dumps(args_str)
                        tool_calls_openai.append({
                            "id": tc.get("id") or f"call_{idx}_{fn['name']}",
                            "type": "function",
                            "function": {
                                "name": fn["name"],
                                "arguments": args_str,
                            }
                        })
                    m["tool_calls"] = tool_calls_openai
                formatted.append(m)
            elif role == "tool":
                res = msg.get("content")
                if not isinstance(res, str):
                    res = json.dumps(res)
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
        headers = {
            "api-subscription-key": self.api_key,
            "Content-Type": "application/json",
        }

        temp = float(self.params.get("temperature", 0.3))
        max_tokens = int(self.params.get("max_output_tokens", 1024))
        reasoning_effort = self.reasoning_effort

        if not self.is_fallback_mode:
            # Native OpenAI-compatible tool calling
            payload: Dict[str, Any] = {
                "model": self.model_id,
                "messages": self._convert_messages(system_prompt, messages),
                "temperature": temp,
                "max_tokens": max_tokens,
                "stream": True,
            }
            if tools:
                payload["tools"] = self._convert_tools(tools)
                payload["tool_choice"] = "auto"
            if reasoning_effort is not None:
                payload["reasoning_effort"] = reasoning_effort

            async with httpx.AsyncClient(timeout=60.0) as client:
                async with client.stream("POST", self.api_url, headers=headers, json=payload) as response:
                    if response.status_code != 200:
                        err_body = await response.aread()
                        raise RuntimeError(f"Sarvam API returned HTTP {response.status_code}: {err_body.decode('utf-8', errors='ignore')}")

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
                            # Token usage chunk
                            usage = chunk.get("usage")
                            if usage:
                                yield StreamEvent(
                                    type="usage",
                                    input_tokens=usage.get("prompt_tokens"),
                                    output_tokens=usage.get("completion_tokens"),
                                )
                            continue

                        delta = choices[0].get("delta", {})

                        # Text delta
                        if delta.get("content"):
                            yield StreamEvent(type="text_delta", text=delta["content"])

                        # Tool call chunks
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

        else:
            # Fallback JSON-tools mode: instruct model to output JSON tool calls in text
            augmented_prompt = (
                system_prompt
                + "\n\nCRITICAL TOOL-CALLING INSTRUCTION (Fallback Mode):\n"
                + "You have access to tools. If you need to call a tool, your entire reply MUST be a single JSON code block in this format:\n"
                + '```json\n{"tool_call": {"name": "<tool_name>", "arguments": { ... }}}\n```\n'
                + "Available tools:\n"
                + json.dumps(tools, indent=2)
            )

            payload = {
                "model": self.model_id,
                "messages": self._convert_messages(augmented_prompt, messages),
                "temperature": temp,
                "max_tokens": max_tokens,
                "stream": True,
            }
            if reasoning_effort is not None:
                payload["reasoning_effort"] = reasoning_effort

            full_text = ""
            async with httpx.AsyncClient(timeout=60.0) as client:
                async with client.stream("POST", self.api_url, headers=headers, json=payload) as response:
                    if response.status_code != 200:
                        err_body = await response.aread()
                        raise RuntimeError(f"Sarvam API fallback returned HTTP {response.status_code}: {err_body.decode('utf-8', errors='ignore')}")

                    async for line in response.aiter_lines():
                        if not line or not line.startswith("data: "):
                            continue
                        data_str = line[6:].strip()
                        if data_str == "[DONE]":
                            break
                        try:
                            chunk = json.loads(data_str)
                            delta = chunk.get("choices", [{}])[0].get("delta", {})
                            if delta.get("content"):
                                full_text += delta["content"]
                                yield StreamEvent(type="text_delta", text=delta["content"])
                            if chunk.get("usage"):
                                yield StreamEvent(
                                    type="usage",
                                    input_tokens=chunk["usage"].get("prompt_tokens"),
                                    output_tokens=chunk["usage"].get("completion_tokens"),
                                )
                        except json.JSONDecodeError:
                            continue

            # Check if text contains a JSON tool call
            json_match = re.search(r"```json\s*(\{.*?\})\s*```", full_text, re.DOTALL)
            if not json_match:
                json_match = re.search(r"(\{[\s\S]*\"tool_call\"[\s\S]*\})", full_text)

            if json_match:
                try:
                    parsed = json.loads(json_match.group(1))
                    tc = parsed.get("tool_call", {})
                    if tc.get("name"):
                        yield StreamEvent(
                            type="tool_call",
                            tool_call_id=f"fallback_call_{tc.get('name')}",
                            tool_name=tc["name"],
                            tool_args=tc.get("arguments", {}),
                        )
                except Exception:
                    pass

            yield StreamEvent(type="done")
