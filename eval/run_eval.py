import os
import sys
import time
import json
import random
import asyncio
import argparse
from datetime import datetime
from pathlib import Path
from typing import List, Dict, Any, Optional
import yaml
from dotenv import load_dotenv

# Ensure eval root is in python path
EVAL_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(EVAL_DIR))

# Load .env
load_dotenv(dotenv_path=EVAL_DIR / ".env", override=True)

from rich.console import Console
from rich.table import Table
from rich.progress import Progress, SpinnerColumn, TextColumn, BarColumn, TimeElapsedColumn

from src.adapters import get_adapter, load_models_config
from src.engine import ConversationEngine, TestRunResult

console = Console()

def get_default_paths(mode: str) -> tuple[Path, Path]:
    if mode == "codemix":
        return (
            EVAL_DIR / "data" / "tests_codemix.yaml",
            EVAL_DIR / "config" / "system_prompt_codemix.txt"
        )
    else:
        return (
            EVAL_DIR / "data" / "tests.yaml",
            EVAL_DIR / "config" / "system_prompt.txt"
        )

def load_tests(tests_path: Path) -> List[Dict[str, Any]]:
    with open(tests_path, "r", encoding="utf-8") as f:
        data = yaml.safe_load(f)
    return data.get("tests", [])

def load_system_prompt(prompt_path: Path) -> str:
    with open(prompt_path, "r", encoding="utf-8") as f:
        return f.read().strip()

def serialize_result(res: TestRunResult) -> Dict[str, Any]:
    return {
        "test_id": res.test_id,
        "test_name": res.test_name,
        "model_name": res.model_name,
        "mode": res.mode,
        "needs_native_review": res.needs_native_review,
        "passed": res.passed,
        "clean_pass": res.clean_pass,
        "total_duration_ms": res.total_duration_ms,
        "total_tool_calls": res.total_tool_calls,
        "total_tool_errors": res.total_tool_errors,
        "total_guard_hits": res.total_guard_hits,
        "total_model_calls": res.total_model_calls,
        "style_violations": res.style_violations,
        "has_api_error": res.has_api_error,
        "error_summary": res.error_summary,
        "needs_human_review": res.needs_human_review,
        "human_review_reason": res.human_review_reason,
        "turns": [
            {
                "turn_index": tr.turn_index,
                "user_message": tr.user_message,
                "user_language": tr.user_language,
                "reply_text": tr.reply_text,
                "tool_calls": tr.tool_calls,
                "state_snapshot": tr.state_snapshot,
                "metrics": {
                    "time_to_first_text_token_ms": tr.metrics.time_to_first_text_token_ms,
                    "time_to_first_sentence_ms": tr.metrics.time_to_first_sentence_ms,
                    "total_turn_ms": tr.metrics.total_turn_ms,
                    "model_calls_count": tr.metrics.model_calls_count,
                    "input_tokens": tr.metrics.input_tokens,
                    "output_tokens": tr.metrics.output_tokens,
                    "tool_calls_count": tr.metrics.tool_calls_count,
                    "tool_errors_count": tr.metrics.tool_errors_count,
                    "guard_hits_count": tr.metrics.guard_hits_count,
                    "loop_overflow": tr.metrics.loop_overflow,
                    "api_errors_count": tr.metrics.api_errors_count,
                },
                "evaluation": {
                    "hard_passed": tr.evaluation.hard_passed,
                    "clean_pass": tr.evaluation.clean_pass,
                    "style_violations": tr.evaluation.style_violations,
                    "needs_human_review": tr.evaluation.needs_human_review,
                    "human_review_reason": tr.evaluation.human_review_reason,
                    "reply_language": tr.evaluation.reply_language,
                    "is_language_mismatch": tr.evaluation.is_language_mismatch,
                    "has_romanized_leak": tr.evaluation.has_romanized_leak,
                    "assertion_results": [
                        {
                            "name": ar.name,
                            "passed": ar.passed,
                            "is_hard": ar.is_hard,
                            "message": ar.message,
                            "expected": ar.expected,
                            "actual": ar.actual,
                        }
                        for ar in tr.evaluation.assertion_results
                    ]
                }
            }
            for tr in res.turns
        ]
    }

async def run_evaluation(
    models: List[str],
    test_filter: str = "all",
    repeats: int = 1,
    out_dir: Optional[str] = None,
    seed: Optional[int] = None,
    concurrency: int = 1,
    mode: str = "en_pivot",
    tests_file: Optional[str] = None,
    prompt_file: Optional[str] = None,
    reasoning_effort: Optional[str] = None,
):
    if seed is not None:
        random.seed(seed)

    default_tests_path, default_prompt_path = get_default_paths(mode)
    actual_tests_path = Path(tests_file) if tests_file else default_tests_path
    actual_prompt_path = Path(prompt_file) if prompt_file else default_prompt_path

    timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    effort_suffix = f"_{reasoning_effort.strip().lower()}" if reasoning_effort else ""
    out_path = Path(out_dir) if out_dir else EVAL_DIR / "results" / f"{timestamp}_{mode}{effort_suffix}"
    out_path.mkdir(parents=True, exist_ok=True)

    all_tests = load_tests(actual_tests_path)
    if test_filter != "all":
        req_ids = [t.strip().upper() for t in test_filter.split(",")]
        all_tests = [t for t in all_tests if t["id"].upper() in req_ids]

    if not all_tests:
        console.print("[red]No tests matched filter criteria.[/]")
        return

    base_prompt = load_system_prompt(actual_prompt_path)
    models_cfg = load_models_config()

    console.print(f"\n[bold green]=== Starting Evaluation Run ===[/]")
    console.print(f"Mode: [bold magenta]{mode}[/]")
    console.print(f"Tests File: [dim]{actual_tests_path.name}[/] ({len(all_tests)} cases) | Prompt File: [dim]{actual_prompt_path.name}[/]")
    console.print(f"Models: [cyan]{models}[/]")
    if reasoning_effort:
        console.print(f"Reasoning Effort: [bold cyan]{reasoning_effort}[/]")
    console.print(f"Repeats: [yellow]{repeats}[/] | Concurrency: [yellow]{concurrency}[/]")
    console.print(f"Output directory: [dim]{out_path}[/]\n")

    eval_runs_data: List[Dict[str, Any]] = []

    total_tasks = len(models) * len(all_tests) * repeats
    with Progress(
        SpinnerColumn(),
        TextColumn("[progress.description]{task.description}"),
        BarColumn(),
        TextColumn("[progress.percentage]{task.percentage:>3.0f}%"),
        TimeElapsedColumn(),
        console=console,
    ) as progress:
        eval_bar = progress.add_task("[cyan]Evaluating...", total=total_tasks)

        for model_key in models:
            adapter = get_adapter(model_key, reasoning_effort=reasoning_effort)
            engine = ConversationEngine(base_system_prompt=base_prompt, adapter=adapter, mode=mode)

            for repeat_idx in range(1, repeats + 1):
                for test_def in all_tests:
                    t_id = test_def["id"]
                    progress.update(eval_bar, description=f"[{model_key}] Run {repeat_idx}/{repeats}: {t_id}")

                    res = await engine.run_test_case(test_def)
                    ser = serialize_result(res)
                    ser["model_profile"] = model_key
                    ser["reasoning_effort"] = getattr(adapter, "reasoning_effort", None) or reasoning_effort or "default"
                    ser["repeat_index"] = repeat_idx
                    ser["is_fallback_mode"] = adapter.is_fallback_mode
                    ser["fallback_mode_label"] = adapter.fallback_mode_label
                    eval_runs_data.append(ser)

                    progress.advance(eval_bar)

    # Save results to JSON (both eval_results.json and mode-specific name)
    raw_results_file = out_path / "eval_results.json"
    with open(raw_results_file, "w", encoding="utf-8") as f:
        json.dump(eval_runs_data, f, indent=2, ensure_ascii=False)

    mode_results_file = out_path / f"eval_results_{mode}.json"
    with open(mode_results_file, "w", encoding="utf-8") as f:
        json.dump(eval_runs_data, f, indent=2, ensure_ascii=False)

    metadata = {
        "timestamp": timestamp,
        "mode": mode,
        "reasoning_effort": reasoning_effort,
        "tests_file": str(actual_tests_path),
        "prompt_file": str(actual_prompt_path),
        "models": models,
        "models_config": {m: models_cfg.get(m) for m in models},
        "tests_count": len(all_tests),
        "repeats": repeats,
        "total_runs": len(eval_runs_data),
        "seed": seed,
    }
    with open(out_path / "metadata.json", "w", encoding="utf-8") as f:
        json.dump(metadata, f, indent=2, ensure_ascii=False)

    console.print(f"\n[bold green]Evaluation complete![/] Raw data saved to [cyan]{raw_results_file}[/]")

    # Print summary console table
    print_console_summary(eval_runs_data, models, all_tests, repeats, mode)

    # Automatically generate HTML report and review CSV
    from report import generate_report_and_csv
    generate_report_and_csv(out_path)

def print_console_summary(runs: List[Dict[str, Any]], models: List[str], tests: List[Dict[str, Any]], repeats: int, mode: str):
    table = Table(title=f"Evaluation Pass/Fail Summary (Mode: {mode})", show_header=True, header_style="bold magenta")
    table.add_column("Test ID", style="cyan")
    table.add_column("Test Name", style="dim", max_width=40)
    for m in models:
        m_runs = [r for r in runs if r.get("model_profile") == m]
        eff = m_runs[0].get("reasoning_effort") if m_runs else None
        col_hdr = f"{m} [{eff}]" if eff and eff not in ("default", "none") else m
        table.add_column(col_hdr, justify="center")

    test_ids = [t["id"] for t in tests]
    for tid in test_ids:
        tname = next((t["name"] for t in tests if t["id"] == tid), "")
        row_vals = [tid, tname]
        for m in models:
            m_runs = [r for r in runs if r["model_profile"] == m and r["test_id"] == tid]
            passes = sum(1 for r in m_runs if r["passed"])
            total = len(m_runs)
            if total > 0:
                color = "green" if passes == total else ("yellow" if passes > 0 else "red")
                row_vals.append(f"[{color}]{passes}/{total}[/]")
            else:
                row_vals.append("[dim]N/A[/]")
        table.add_row(*row_vals)

    console.print(table)

def main():
    default_gemini = os.getenv("GEMINI_MODEL") or "gemini"
    parser = argparse.ArgumentParser(description="Run text-only LLM evaluation harness.")
    parser.add_argument("--mode", default="en_pivot", choices=["en_pivot", "codemix"], help="Evaluation mode (en_pivot or codemix).")
    parser.add_argument("--models", nargs="+", default=[default_gemini, "sarvam_105b_conv"], help="Candidate models to benchmark (profile names or direct model IDs).")
    parser.add_argument("--reasoning-effort", default=None, help="Reasoning effort level (e.g. low, medium, high, off).")
    parser.add_argument("--thinking-level", default=None, help="Optional thinking level override (LOW, HIGH, OFF). Alias for --reasoning-effort.")
    parser.add_argument("--tests", default="all", help="Comma-separated test IDs (e.g. TC1,TC7) or 'all'.")
    parser.add_argument("--tests-file", default=None, help="Explicit path to tests YAML file.")
    parser.add_argument("--prompt-file", default=None, help="Explicit path to system prompt text file.")
    parser.add_argument("--repeats", type=int, default=1, help="Number of repetitions per test case.")
    parser.add_argument("--concurrency", type=int, default=1, help="Concurrency (defaults to 1 for accurate latency measurement).")
    parser.add_argument("--out", default=None, help="Output directory path.")
    parser.add_argument("--seed", type=int, default=None, help="Random seed.")
    args = parser.parse_args()

    effort = args.reasoning_effort or args.thinking_level
    if effort:
        os.environ["GEMINI_THINKING_LEVEL"] = effort.upper()
        lvl = effort.strip().lower()
        if lvl in ("low", "medium", "high"):
            os.environ["SARVAM_REASONING_EFFORT"] = lvl
        elif lvl in ("off", "none", "null", "disabled"):
            os.environ["SARVAM_REASONING_EFFORT"] = "none"

    asyncio.run(run_evaluation(
        models=args.models,
        test_filter=args.tests,
        repeats=args.repeats,
        out_dir=args.out,
        seed=args.seed,
        concurrency=args.concurrency,
        mode=args.mode,
        tests_file=args.tests_file,
        prompt_file=args.prompt_file,
        reasoning_effort=effort,
    ))

if __name__ == "__main__":
    main()
