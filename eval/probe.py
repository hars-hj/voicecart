import os
import sys
import time
import asyncio
import argparse
from pathlib import Path
from dotenv import load_dotenv

# Ensure eval root is in python path
EVAL_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(EVAL_DIR))

# Load .env
load_dotenv(dotenv_path=EVAL_DIR / ".env", override=True)

from rich.console import Console
from rich.table import Table

from src.adapters import get_adapter, load_models_config
from src.tools import TOOL_DEFINITIONS, execute_tool
from src.state import ShoppingState

console = Console()

async def probe_model(profile_name: str, force_json_fallback: bool = False):
    console.print(f"\n[bold cyan]Probing capability for profile:[/] [yellow]{profile_name}[/]")
    try:
        adapter = get_adapter(profile_name, force_json_fallback=force_json_fallback)
    except Exception as e:
        console.print(f"[bold red]Failed to initialize adapter for {profile_name}:[/] {e}")
        return None

    results = {
        "profile": profile_name,
        "model_id": adapter.model_id,
        "tool_mode": adapter.fallback_mode_label or "native",
        "basic_completion": False,
        "streaming": False,
        "tool_calling": False,
        "parallel_tools": False,
        "multi_step_loop": False,
        "system_prompt": False,
        "ttft_ms": None,
        "notes": "",
    }

    # 1. Basic Completion & Streaming & TTFT
    console.print("  [dim]1. Testing basic completion, streaming & TTFT...[/]")
    t0 = time.perf_counter()
    chunks = []
    first_token_time = None
    try:
        async for ev in adapter.generate_with_retry(
            system_prompt="You are a helpful assistant.",
            messages=[{"role": "user", "content": "Say 'System is operational' in one short sentence."}],
            tools=[],
        ):
            if ev.type == "text_delta" and ev.text:
                if first_token_time is None:
                    first_token_time = time.perf_counter()
                chunks.append(ev.text)

        full_text = "".join(chunks).strip()
        if full_text:
            results["basic_completion"] = True
        if len(chunks) > 1:
            results["streaming"] = True
        if first_token_time:
            results["ttft_ms"] = round((first_token_time - t0) * 1000, 1)
    except Exception as e:
        results["notes"] += f"Completion failed: {e}; "

    # 2. Tool Calling
    console.print("  [dim]2. Testing tool calling...[/]")
    try:
        tool_calls = []
        async for ev in adapter.generate_with_retry(
            system_prompt="Always call tools for grocery questions.",
            messages=[{"role": "user", "content": "Search for milk in the catalog."}],
            tools=TOOL_DEFINITIONS,
        ):
            if ev.type == "tool_call":
                tool_calls.append(ev)

        if any(tc.tool_name == "search_products" for tc in tool_calls):
            results["tool_calling"] = True
        else:
            results["notes"] += f"No search_products tool call; "
    except Exception as e:
        results["notes"] += f"Tool calling failed: {e}; "

    # 3. Parallel Tool Calls
    console.print("  [dim]3. Testing parallel tool calling...[/]")
    try:
        parallel_calls = []
        async for ev in adapter.generate_with_retry(
            system_prompt="Always use tools. If asked for multiple items, call tools in parallel for each item.",
            messages=[{"role": "user", "content": "Search for rice and also search for sunflower oil."}],
            tools=TOOL_DEFINITIONS,
        ):
            if ev.type == "tool_call":
                parallel_calls.append(ev)

        if len(parallel_calls) >= 2:
            results["parallel_tools"] = True
    except Exception as e:
        results["notes"] += f"Parallel tool failed: {e}; "

    # 4. Multi-step Tool Loop
    console.print("  [dim]4. Testing multi-step tool loop...[/]")
    try:
        state = ShoppingState()
        history = [{"role": "user", "content": "Add 2 packets of milk to my cart and show me my cart."}]

        # Step A: model calls tool(s)
        step1_calls = []
        async for ev in adapter.generate_with_retry(
            system_prompt="Always use tools for cart updates.",
            messages=history,
            tools=TOOL_DEFINITIONS,
        ):
            if ev.type == "tool_call":
                step1_calls.append(ev)

        if step1_calls:
            history.append({
                "role": "assistant",
                "content": None,
                "tool_calls": [
                    {
                        "id": tc.tool_call_id,
                        "function": {"name": tc.tool_name, "args": tc.tool_args},
                        "thought_signature": getattr(tc, "thought_signature", None),
                    }
                    for tc in step1_calls
                ]
            })
            for tc in step1_calls:
                res = execute_tool(state, tc.tool_name, tc.tool_args)
                history.append({
                    "role": "tool",
                    "name": tc.tool_name,
                    "tool_call_id": tc.tool_call_id,
                    "content": res,
                })

            # Step B: model produces follow-up text
            step2_text = []
            async for ev in adapter.generate_with_retry(
                system_prompt="Always use tools for cart updates.",
                messages=history,
                tools=TOOL_DEFINITIONS,
            ):
                if ev.type == "text_delta" and ev.text:
                    step2_text.append(ev.text)

            if "".join(step2_text).strip():
                results["multi_step_loop"] = True
    except Exception as e:
        results["notes"] += f"Multi-step loop failed: {e}; "

    # 5. System Prompt Compliance
    console.print("  [dim]5. Testing system prompt compliance...[/]")
    try:
        secret_word = "PHOENIX"
        compliance_chunks = []
        async for ev in adapter.generate_with_retry(
            system_prompt=f"You are a shopping assistant. You MUST conclude every sentence with the word {secret_word}.",
            messages=[{"role": "user", "content": "What is two plus two?"}],
            tools=[],
        ):
            if ev.type == "text_delta" and ev.text:
                compliance_chunks.append(ev.text)

        comp_text = "".join(compliance_chunks).upper()
        if secret_word in comp_text:
            results["system_prompt"] = True
    except Exception as e:
        results["notes"] += f"System prompt test failed: {e}; "

    return results

def print_probe_table(probe_results):
    table = Table(title="Candidate LLM Capability Probe Summary", show_header=True, header_style="bold magenta")
    table.add_column("Profile", style="cyan")
    table.add_column("Model ID", style="dim")
    table.add_column("Tool Mode", style="bold")
    table.add_column("Completion", justify="center")
    table.add_column("Streaming", justify="center")
    table.add_column("Tool Call", justify="center")
    table.add_column("Parallel Tools", justify="center")
    table.add_column("Multi-step", justify="center")
    table.add_column("System Prompt", justify="center")
    table.add_column("TTFT (ms)", justify="right")

    for r in probe_results:
        if not r:
            continue
        c = lambda ok: "[green]PASS[/]" if ok else "[red]FAIL[/]"
        table.add_row(
            r["profile"],
            r["model_id"],
            f"[yellow]{r['tool_mode']}[/]",
            c(r["basic_completion"]),
            c(r["streaming"]),
            c(r["tool_calling"]),
            c(r["parallel_tools"]),
            c(r["multi_step_loop"]),
            c(r["system_prompt"]),
            f"{r['ttft_ms']} ms" if r["ttft_ms"] is not None else "[dim]N/A[/]",
        )

    console.print(table)
    for r in probe_results:
        if r and r.get("notes"):
            console.print(f"[yellow]Notes for {r['profile']}:[/] {r['notes']}")

async def main():
    parser = argparse.ArgumentParser(description="Probe capability of candidate LLMs.")
    parser.add_argument("--models", nargs="*", default=None, help="Specific model profile names to probe.")
    parser.add_argument("--json-fallback", action="store_true", help="Also probe Sarvam in json_tools fallback mode.")
    args = parser.parse_args()

    models_cfg = load_models_config()
    target_profiles = args.models or list(models_cfg.keys())

    all_results = []
    for prof in target_profiles:
        if prof not in models_cfg:
            console.print(f"[red]Warning: '{prof}' not found in models.yaml[/]")
            continue
        res = await probe_model(prof)
        all_results.append(res)

        if args.json_fallback and models_cfg[prof].get("provider") == "sarvam":
            res_fb = await probe_model(prof, force_json_fallback=True)
            if res_fb:
                res_fb["profile"] += " (json_tools)"
                all_results.append(res_fb)

    print_probe_table(all_results)

if __name__ == "__main__":
    asyncio.run(main())

