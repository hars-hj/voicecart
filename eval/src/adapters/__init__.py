import os
from pathlib import Path
from typing import Dict, Any, Optional
import yaml

from src.adapters.base import BaseLLMAdapter
from src.adapters.gemini import GeminiAdapter
from src.adapters.sarvam import SarvamAdapter
from src.adapters.mock import MockAdapter
from src.adapters.scalemax import ScaleMaxAdapter

MODELS_YAML_PATH = Path(__file__).resolve().parent.parent.parent / "config" / "models.yaml"

def load_models_config(path: Optional[Path] = None) -> Dict[str, Any]:
    p = path or MODELS_YAML_PATH
    with open(p, "r", encoding="utf-8") as f:
        data = yaml.safe_load(f)
    return data.get("models", {})

def is_scalemax_active() -> bool:
    """Returns True if SCALEMAX_APIKEY is set or GEMINI_PROVIDER is explicitly set to scalemax."""
    has_key = bool(os.getenv("SCALEMAX_APIKEY") or os.getenv("SCALEMAX_API_KEY"))
    forced = os.getenv("GEMINI_PROVIDER", "").lower() == "scalemax"
    return has_key or forced

def get_adapter(
    profile_name: str,
    config_path: Optional[Path] = None,
    force_json_fallback: bool = False,
    reasoning_effort: Optional[str] = None,
) -> BaseLLMAdapter:
    models_cfg = load_models_config(config_path)

    # Support inline reasoning effort syntax: "model_profile:effort" (e.g. sarvam_105b_conv:low, mock:high)
    if ":" in profile_name:
        parts = profile_name.rsplit(":", 1)
        if parts[1].strip().lower() in ("low", "medium", "high", "off", "default", "none", "minimal"):
            profile_name = parts[0].strip()
            if reasoning_effort is None:
                reasoning_effort = parts[1].strip()

    # 1. Profile defined in models.yaml
    if profile_name in models_cfg:
        cfg = models_cfg[profile_name]
        provider = cfg.get("provider", "gemini").lower()
        name = cfg.get("name", profile_name)
        model_id = cfg.get("model_id", "")
        params = dict(cfg.get("params", {}))

        # Check environment variable overrides for model ID
        env_override_key = cfg.get("env_override_key")
        if env_override_key and os.getenv(env_override_key):
            model_id = os.getenv(env_override_key).strip()
        elif provider in ("gemini", "scalemax"):
            # For generic gemini profile or if GEMINI_MODEL is explicitly set
            if profile_name in ("gemini", "gemini_scalemax", "default", "gemini_flash") and os.getenv("GEMINI_MODEL"):
                model_id = os.getenv("GEMINI_MODEL").strip()

        # Check explicit reasoning_effort or environment variable override
        if reasoning_effort is not None:
            eff_clean = reasoning_effort.strip()
            params["reasoning_effort"] = eff_clean.lower()
            params["thinking_level"] = eff_clean.upper()
        elif provider == "gemini" and os.getenv("GEMINI_THINKING_LEVEL"):
            params["thinking_level"] = os.getenv("GEMINI_THINKING_LEVEL").strip()
        elif provider == "sarvam" and os.getenv("SARVAM_REASONING_EFFORT"):
            effort = os.getenv("SARVAM_REASONING_EFFORT").strip().lower()
            params["reasoning_effort"] = effort if effort in ("low", "medium", "high") else None

        if provider == "scalemax":
            return ScaleMaxAdapter(name=name, model_id=model_id, params=params)
        elif provider == "gemini":
            # If SCALEMAX_APIKEY is present or GEMINI_PROVIDER=scalemax, route Gemini through ScaleMax
            if is_scalemax_active():
                return ScaleMaxAdapter(name=f"{name} (ScaleMax)", model_id=model_id, params=params)
            else:
                return GeminiAdapter(name=name, model_id=model_id, params=params)
        elif provider == "sarvam":
            return SarvamAdapter(name=name, model_id=model_id, params=params, use_json_fallback=force_json_fallback)
        elif provider == "mock":
            return MockAdapter(name=name, model_id=model_id, params=params)
        else:
            raise ValueError(f"Unsupported provider '{provider}' for profile '{profile_name}'.")

    # 2. Dynamic ad-hoc model ID passed directly (e.g. --model gemini-2.5-flash or --model sarvam-105b)
    p_lower = profile_name.lower().strip()
    if "gemini" in p_lower:
        thinking = reasoning_effort or os.getenv("GEMINI_THINKING_LEVEL", "LOW")
        rpm_env = os.getenv("GEMINI_RATE_LIMIT_RPM")
        rpm = int(rpm_env) if rpm_env else 0  # Default to 0 (unthrottled / paid tier)
        params = {
            "temperature": float(os.getenv("GEMINI_TEMPERATURE", 0.3)),
            "thinking_level": thinking,
            "reasoning_effort": thinking.lower() if thinking else None,
            "max_output_tokens": int(os.getenv("GEMINI_MAX_OUTPUT_TOKENS", 1024)),
            "rate_limit_rpm": rpm,
            "min_request_interval_sec": 60.0 / rpm if rpm > 0 else 0.0,
        }
        if is_scalemax_active():
            return ScaleMaxAdapter(name=f"ScaleMax ({profile_name})", model_id=profile_name, params=params)
        else:
            return GeminiAdapter(name=f"Gemini ({profile_name})", model_id=profile_name, params=params)

    elif "scalemax" in p_lower:
        target_model = profile_name.split(":", 1)[1] if ":" in profile_name else (os.getenv("GEMINI_MODEL") or "gemini-2.5-flash")
        params = {
            "temperature": float(os.getenv("GEMINI_TEMPERATURE", 0.3)),
            "max_output_tokens": int(os.getenv("GEMINI_MAX_OUTPUT_TOKENS", 1024)),
            "reasoning_effort": reasoning_effort,
            "thinking_level": reasoning_effort,
        }
        return ScaleMaxAdapter(name=f"ScaleMax ({target_model})", model_id=target_model, params=params)

    elif "sarvam" in p_lower:
        effort = reasoning_effort or os.getenv("SARVAM_REASONING_EFFORT")
        params = {
            "temperature": float(os.getenv("SARVAM_TEMPERATURE", 0.3)),
            "reasoning_effort": effort.strip().lower() if effort and effort.strip().lower() in ("low", "medium", "high") else None,
            "max_output_tokens": int(os.getenv("SARVAM_MAX_OUTPUT_TOKENS", 1024)),
        }
        return SarvamAdapter(name=f"Sarvam ({profile_name})", model_id=profile_name, params=params, use_json_fallback=force_json_fallback)

    elif p_lower == "mock":
        params = {"reasoning_effort": reasoning_effort, "thinking_level": reasoning_effort} if reasoning_effort else None
        return MockAdapter(name="mock", model_id="mock-v1", params=params)

    else:
        raise ValueError(
            f"Unknown model profile or ID '{profile_name}'. Available in models.yaml: {list(models_cfg.keys())}, "
            f"or pass any Gemini/Sarvam model ID directly (e.g. gemini-3.6-flash, gemini-2.5-flash)."
        )
