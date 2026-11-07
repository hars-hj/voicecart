import os
import sys
import time
import json
import asyncio
import argparse
from pathlib import Path
from typing import Dict, Any, List, Optional
import httpx
from dotenv import load_dotenv

# Ensure eval root is in python path
EVAL_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(EVAL_DIR))

# Load .env
load_dotenv(dotenv_path=EVAL_DIR / ".env", override=True)

from rich.console import Console
from rich.table import Table

console = Console()

# Standard test question: realistic voice shopping reasoning with multi-step arithmetic
DEFAULT_QUESTION = (
    "I want 2 kg of Toor Dal at Rs 165 per kg, 500g of Moong Dal at Rs 80 per 500g, "
    "and 3 packets of milk at Rs 28 per packet. What is my total cart cost, and if my "
    "budget is Rs 500, can I afford to add a 1 kg bag of sugar at Rs 48? "
    "Answer in one short conversational sentence with the final decision and total amount."
)

# Models to benchmark
MODELS_SCALEMAX = [
    {"id": "gemini-3.8-flash", "display_name": "Gemini 3.8 Flash"},
    {"id": "gemini-3.1-flash-lite-preview", "display_name": "Gemini 3.1 Flash-Lite"},
    {"id": "gemini-3.5-flash-lite", "display_name": "Gemini 3.5/3.8 Flash-Lite"},
]

MODELS_NATIVE = [
    {"id": "gemini-3.8-flash", "display_name": "Gemini 3.8 Flash"},
    {"id": "gemini-3.1-flash-lite", "display_name": "Gemini 3.1 Flash-Lite"},
    {"id": "gemini-3.5-flash-lite", "display_name": "Gemini 3.5/3.8 Flash-Lite"},
]

# Thinking / Reasoning Effort Levels
THINKING_LEVELS = ["no", "low", "medium", "high"]

def detect_first_sentence(text: str) -> bool:
    for sep in [". ", ".\n", "? ", "! ", ".\t"]:
        if sep in text:
            return True
    if len(text) > 25 and any(p in text for p in [".", "?", "!"]):
        return True
    return False

async def measure_latency_scalemax(
    client: httpx.AsyncClient,
    base_url: str,
    api_key: str,
    model_id: str,
    thinking_level: str,
    question: str,
) -> Dict[str, Any]:
    headers = {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
    }
    
    payload: Dict[str, Any] = {
        "model": model_id,
        "messages": [
            {"role": "system", "content": "You are a concise voice shopping assistant. Always be brief and accurate."},
            {"role": "user", "content": question},
        ],
        "temperature": 0.2,
        "max_tokens": 512,
        "stream": True,
    }
    
    if thinking_level != "no":
        payload["reasoning_effort"] = thinking_level

    t0 = time.perf_counter()
    ttft_ms: Optional[float] = None
    ttfs_ms: Optional[float] = None
    accumulated_text = ""
    reasoning_text = ""
    chunk_count = 0
    token_usage = {}

    try:
        async with client.stream(
            "POST",
            f"{base_url}/chat/completions",
            headers=headers,
            json=payload,
            timeout=90.0,
        ) as response:
            if response.status_code != 200:
                body = await response.aread()
                return {
                    "status": "error",
                    "error": f"HTTP {response.status_code}: {body.decode(errors='ignore')[:120]}",
                    "ttft_ms": 0,
                    "ttfs_ms": 0,
                    "total_ms": round((time.perf_counter() - t0) * 1000, 1),
                    "content": "",
                    "tokens": 0,
                }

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
                if choices:
                    delta = choices[0].get("delta", {})
                    text_delta = delta.get("content", "")
                    if text_delta:
                        now = time.perf_counter()
                        if ttft_ms is None:
                            ttft_ms = (now - t0) * 1000.0
                        accumulated_text += text_delta
                        if ttfs_ms is None and detect_first_sentence(accumulated_text):
                            ttfs_ms = (now - t0) * 1000.0
                    
                    reasoning_delta = delta.get("reasoning_content", "")
                    if reasoning_delta:
                        reasoning_text += reasoning_delta

                if "usage" in chunk and chunk["usage"]:
                    token_usage = chunk["usage"]

                chunk_count += 1

        t_end = time.perf_counter()
        total_ms = (t_end - t0) * 1000.0
        
        if ttfs_ms is None and accumulated_text:
            ttfs_ms = total_ms

        return {
            "status": "success",
            "error": None,
            "ttft_ms": round(ttft_ms, 1) if ttft_ms else round(total_ms, 1),
            "ttfs_ms": round(ttfs_ms, 1) if ttfs_ms else round(total_ms, 1),
            "total_ms": round(total_ms, 1),
            "content": accumulated_text.strip(),
            "reasoning_len": len(reasoning_text),
            "tokens": token_usage.get("completion_tokens", len(accumulated_text.split())),
            "chunks": chunk_count,
        }

    except Exception as e:
        return {
            "status": "error",
            "error": str(e),
            "ttft_ms": 0,
            "ttfs_ms": 0,
            "total_ms": round((time.perf_counter() - t0) * 1000.0, 1),
            "content": "",
            "tokens": 0,
        }

async def measure_latency_native_gemini(
    genai_client: Any,
    model_id: str,
    thinking_level: str,
    question: str,
) -> Dict[str, Any]:
    from google.genai import types

    thinking_config = None
    if thinking_level == "no":
        try:
            thinking_config = types.ThinkingConfig(thinking_budget=0)
        except Exception:
            thinking_config = types.ThinkingConfig(thinking_level="OFF")
    elif thinking_level in ("low", "medium", "high"):
        try:
            thinking_config = types.ThinkingConfig(thinking_level=thinking_level.upper())
        except Exception:
            pass

    config = types.GenerateContentConfig(
        system_instruction="You are a concise voice shopping assistant. Always be brief and accurate.",
        temperature=0.2,
        max_output_tokens=512,
        thinking_config=thinking_config,
    )

    t0 = time.perf_counter()
    ttft_ms: Optional[float] = None
    ttfs_ms: Optional[float] = None
    accumulated_text = ""
    chunk_count = 0

    try:
        stream = await genai_client.aio.models.generate_content_stream(
            model=model_id,
            contents=question,
            config=config,
        )
        async for chunk in stream:
            chunk_text = chunk.text or ""
            if chunk_text:
                now = time.perf_counter()
                if ttft_ms is None:
                    ttft_ms = (now - t0) * 1000.0
                accumulated_text += chunk_text
                if ttfs_ms is None and detect_first_sentence(accumulated_text):
                    ttfs_ms = (now - t0) * 1000.0
            chunk_count += 1

        t_end = time.perf_counter()
        total_ms = (t_end - t0) * 1000.0
        
        if ttfs_ms is None and accumulated_text:
            ttfs_ms = total_ms

        return {
            "status": "success",
            "error": None,
            "ttft_ms": round(ttft_ms, 1) if ttft_ms else round(total_ms, 1),
            "ttfs_ms": round(ttfs_ms, 1) if ttfs_ms else round(total_ms, 1),
            "total_ms": round(total_ms, 1),
            "content": accumulated_text.strip(),
            "reasoning_len": 0,
            "tokens": len(accumulated_text.split()),
            "chunks": chunk_count,
        }

    except Exception as e:
        return {
            "status": "error",
            "error": str(e),
            "ttft_ms": 0,
            "ttfs_ms": 0,
            "total_ms": round((time.perf_counter() - t0) * 1000.0, 1),
            "content": "",
            "tokens": 0,
        }

async def run_benchmark(provider_choice: str = "auto", custom_question: Optional[str] = None):
    question = custom_question or DEFAULT_QUESTION

    scalemax_key = (
        os.getenv("SCALEMAX_APIKEY")
        or os.getenv("SCALEMAX_API_KEY")
        or os.getenv("OPENAI_API_KEY")
        or ""
    ).strip()
    
    gemini_key = os.getenv("GEMINI_API_KEY", "").strip()

    # Determine active provider
    if provider_choice == "scalemax":
        if not scalemax_key:
            console.print("[bold red]Error: SCALEMAX_APIKEY is not set in eval/.env[/]")
            return
        active_provider = "scalemax"
    elif provider_choice == "gemini":
        if not gemini_key:
            console.print("[bold red]Error: GEMINI_API_KEY is not set in eval/.env[/]")
            return
        active_provider = "gemini"
    else:  # auto
        if scalemax_key:
            active_provider = "scalemax"
        elif gemini_key:
            active_provider = "gemini"
        else:
            console.print("[bold red]Error: Neither SCALEMAX_APIKEY nor GEMINI_API_KEY is set in eval/.env[/]")
            return

    console.print("\n[bold cyan]====================================================================[/]")
    console.print(f"[bold green]  Gemini Thinking Level Latency Benchmark (Provider: {active_provider.upper()})  [/]")
    console.print("[bold cyan]====================================================================[/]")

    if active_provider == "scalemax":
        base_url = "https://api.scalemax.pro/token/v1"
        console.print(f"Base URL: [dim]{base_url}[/]")
        target_models = MODELS_SCALEMAX
    else:
        from google import genai
        genai_client = genai.Client(api_key=gemini_key)
        console.print("API: [dim]Google GenAI SDK (google.genai)[/]")
        target_models = MODELS_NATIVE

    console.print(f"Models: [yellow]{', '.join([m['display_name'] for m in target_models])}[/]")
    console.print(f"Thinking Levels: [magenta]{', '.join(THINKING_LEVELS)}[/]\n")
    console.print(f"[bold]Test Question:[/] [dim]\"{question}\"[/]\n")

    results_matrix = []

    if active_provider == "scalemax":
        async with httpx.AsyncClient() as client:
            for model in target_models:
                m_id = model["id"]
                m_name = model["display_name"]
                console.print(f"[bold blue]▶ Benchmarking {m_name} ({m_id})...[/]")
                
                for effort in THINKING_LEVELS:
                    console.print(f"   Testing effort=[bold yellow]{effort}[/] ... ", end="")
                    res = await measure_latency_scalemax(
                        client=client,
                        base_url=base_url,
                        api_key=scalemax_key,
                        model_id=m_id,
                        thinking_level=effort,
                        question=question,
                    )
                    
                    if res["status"] == "success":
                        console.print(
                            f"[green]DONE[/] (TTFT: [bold]{res['ttft_ms']}ms[/] | "
                            f"TTFS: [bold]{res['ttfs_ms']}ms[/] | "
                            f"Total: {res['total_ms']}ms)"
                        )
                    else:
                        console.print(f"[red]FAILED[/] ({res['error']})")
                    
                    results_matrix.append({
                        "provider": "scalemax",
                        "model_id": m_id,
                        "model_name": m_name,
                        "thinking_level": effort,
                        **res
                    })
                    await asyncio.sleep(1.0)
                console.print()
    else:
        for model in target_models:
            m_id = model["id"]
            m_name = model["display_name"]
            console.print(f"[bold blue]▶ Benchmarking {m_name} ({m_id})...[/]")
            
            for effort in THINKING_LEVELS:
                console.print(f"   Testing effort=[bold yellow]{effort}[/] ... ", end="")
                res = await measure_latency_native_gemini(
                    genai_client=genai_client,
                    model_id=m_id,
                    thinking_level=effort,
                    question=question,
                )
                
                if res["status"] == "success":
                    console.print(
                        f"[green]DONE[/] (TTFT: [bold]{res['ttft_ms']}ms[/] | "
                        f"TTFS: [bold]{res['ttfs_ms']}ms[/] | "
                        f"Total: {res['total_ms']}ms)"
                    )
                else:
                    console.print(f"[red]FAILED[/] ({res['error']})")
                
                results_matrix.append({
                    "provider": "gemini",
                    "model_id": m_id,
                    "model_name": m_name,
                    "thinking_level": effort,
                    **res
                })
                await asyncio.sleep(1.0)
            console.print()

    # Summary Comparison Table
    table = Table(
        title=f"Gemini Latency Comparison Across Thinking Levels ({active_provider.upper()})",
        show_header=True,
        header_style="bold magenta",
    )
    table.add_column("Model Name", style="cyan", width=22)
    table.add_column("Thinking Level", justify="center", style="yellow", width=14)
    table.add_column("Status", justify="center", width=10)
    table.add_column("TTFT (1st Token)", justify="right", width=16)
    table.add_column("TTFS (1st Sentence)", justify="right", width=18)
    table.add_column("Total Latency", justify="right", width=14)
    table.add_column("Reply Preview", style="dim", max_width=42)

    for r in results_matrix:
        status_badge = "[bold green]PASS[/]" if r["status"] == "success" else "[bold red]FAIL[/]"
        ttfs_val = r["ttfs_ms"]
        if r["status"] == "success":
            color = "green" if ttfs_val < 5000 else ("yellow" if ttfs_val < 12000 else "red")
            ttfs_str = f"[{color}]{ttfs_val:.0f} ms[/]"
            ttft_str = f"{r['ttft_ms']:.0f} ms"
            total_str = f"{r['total_ms']:.0f} ms"
        else:
            ttfs_str = "[dim]--[/]"
            ttft_str = "[dim]--[/]"
            total_str = f"[dim]{r['total_ms']:.0f} ms[/]"

        preview = r.get("content", "")
        if not preview and r.get("error"):
            preview = f"[red]{r['error']}[/]"

        table.add_row(
            r["model_name"],
            f"[bold]{r['thinking_level']}[/]",
            status_badge,
            ttft_str,
            ttfs_str,
            total_str,
            preview[:60] + "..." if len(preview) > 60 else preview,
        )

    console.print(table)
    console.print()

    # Save structured JSON results
    out_dir = EVAL_DIR / "results"
    out_dir.mkdir(parents=True, exist_ok=True)
    out_json = out_dir / f"gemini_thinking_latency_{active_provider}.json"
    with open(out_json, "w", encoding="utf-8") as f:
        json.dump(
            {
                "timestamp": time.strftime("%Y-%m-%d %H:%M:%S"),
                "provider": active_provider,
                "question": question,
                "benchmark_results": results_matrix,
            },
            f,
            indent=2,
            ensure_ascii=False,
        )
    console.print(f"[bold green]Full benchmark data saved to:[/] [cyan]{out_json}[/]\n")

def main():
    parser = argparse.ArgumentParser(description="Benchmark Gemini latency across thinking levels.")
    parser.add_argument(
        "--provider",
        choices=["auto", "scalemax", "gemini"],
        default="auto",
        help="Provider to use: 'scalemax' (OpenAI-compatible gateway), 'gemini' (native Google API), or 'auto' (default: ScaleMax if key present, else Gemini API key)."
    )
    parser.add_argument(
        "--question",
        default=None,
        help="Custom question string to benchmark instead of the default voice shopping question."
    )
    args = parser.parse_args()
    asyncio.run(run_benchmark(provider_choice=args.provider, custom_question=args.question))

if __name__ == "__main__":
    main()
