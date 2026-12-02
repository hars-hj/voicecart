import os
import sys
import csv
import json
import random
import argparse
from pathlib import Path
from typing import Dict, Any, List, Optional, Tuple

# Ensure eval root is in python path
EVAL_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(EVAL_DIR))

def calculate_percentile(values: List[float], p: float) -> float:
    if not values:
        return 0.0
    sorted_vals = sorted(values)
    k = (len(sorted_vals) - 1) * p
    f = int(k)
    c = min(f + 1, len(sorted_vals) - 1)
    d0 = sorted_vals[f] * (c - k)
    d1 = sorted_vals[c] * (k - f)
    return round(d0 + d1, 1)

def calculate_median(values: List[float]) -> float:
    return calculate_percentile(values, 0.5)

def calculate_p90(values: List[float]) -> float:
    return calculate_percentile(values, 0.9)

def format_latency(ms: float) -> str:
    if not ms or ms <= 0:
        return ""
    if ms >= 1000:
        return f"{ms / 1000:.1f}s"
    return f"{ms:.0f}ms"

def normalize_effort(effort: Any) -> str:
    """Normalizes reasoning_effort / thinking_level to a canonical lowercase string or 'default'."""
    if not effort:
        return "default"
    s = str(effort).strip().lower()
    if s in ("", "none", "null", "false", "off", "disabled", "default"):
        return "default"
    return s

def format_model_effort_label(model_profile: str, effort: Any) -> str:
    """Returns 'model_name [effort]' if effort is explicit, or clean 'model_name' if default/none."""
    eff = normalize_effort(effort)
    if eff != "default" and f"[{eff}]" not in model_profile.lower():
        return f"{model_profile} [{eff}]"
    return model_profile

def discover_results_dirs(
    models_filter: Optional[List[str]] = None,
    results_root: Optional[Path] = None,
) -> List[Path]:
    """
    Auto-discovers benchmark result directories in eval/results/.
    Deduplicates runs by (model_profile, reasoning_effort), selecting the latest run (highest mtime).
    Filters by models_filter if provided.
    """
    if results_root is None:
        results_root = EVAL_DIR / "results"
    results_root = Path(results_root)

    if not results_root.exists():
        return []

    # Map (model_profile, reasoning_effort) -> (mtime, directory_path)
    latest_runs: Dict[Tuple[str, str], Tuple[float, Path]] = {}

    for d in sorted(results_root.iterdir()):
        if not d.is_dir():
            continue
        # Exclude comparison output directories
        if d.name.startswith("comparison"):
            continue

        results_files = list(d.glob("eval_results*.json"))
        if not results_files:
            continue

        rf = d / "eval_results.json"
        if not rf.exists():
            rf = results_files[0]

        try:
            with open(rf, "r", encoding="utf-8") as f:
                data = json.load(f)
            if not data or not isinstance(data, list):
                continue

            mtime = d.stat().st_mtime

            # Check metadata.json for fallback reasoning_effort if records lack it
            meta_effort = None
            meta_file = d / "metadata.json"
            if meta_file.exists():
                try:
                    with open(meta_file, "r", encoding="utf-8") as mf:
                        m_data = json.load(mf)
                        meta_effort = m_data.get("reasoning_effort") or m_data.get("thinking_level")
                except Exception:
                    pass

            # Extract unique configurations in this directory
            configs_in_dir = set()
            for r in data:
                m_prof = r.get("model_profile") or r.get("model_name") or "unknown"
                m_eff = normalize_effort(r.get("reasoning_effort") or meta_effort)
                configs_in_dir.add((m_prof, m_eff))

            for m_prof, m_eff in configs_in_dir:
                # Filter by models_filter if specified
                if models_filter:
                    lbl = format_model_effort_label(m_prof, m_eff)
                    match = any(
                        mf.lower() == m_prof.lower()
                        or mf.lower() in m_prof.lower()
                        or m_prof.lower() in mf.lower()
                        or mf.lower() == lbl.lower()
                        or mf.lower() in lbl.lower()
                        for mf in models_filter
                    )
                    if not match:
                        continue

                key = (m_prof, m_eff)
                if key not in latest_runs or mtime > latest_runs[key][0]:
                    latest_runs[key] = (mtime, d)

        except Exception:
            continue

    selected_dirs = sorted(list(set(path for _, path in latest_runs.values())), key=lambda p: str(p.name))
    return selected_dirs

def generate_report_and_csv(results_dirs: List[Path] | Path, out_dir: Optional[Path] = None, print_summary: bool = False):
    if isinstance(results_dirs, (str, Path)):
        results_dirs = [Path(results_dirs)]

    all_runs: List[Dict[str, Any]] = []
    combined_meta: Dict[str, Any] = {}

    for r_dir in results_dirs:
        r_path = Path(r_dir)
        results_file = r_path / "eval_results.json"
        if not results_file.exists():
            found = list(r_path.glob("eval_results*.json"))
            if found:
                results_file = found[0]

        if results_file.exists():
            with open(results_file, "r", encoding="utf-8") as f:
                data = json.load(f)
                all_runs.extend(data)

        meta_file = r_path / "metadata.json"
        if meta_file.exists():
            with open(meta_file, "r", encoding="utf-8") as f:
                combined_meta.update(json.load(f))

    if not all_runs:
        print(f"Error: No eval_results.json found in {results_dirs}")
        return

    for r in all_runs:
        r["mode"] = "en"
        r["reasoning_effort"] = normalize_effort(r.get("reasoning_effort"))
        m_prof = r.get("model_profile") or r.get("model_name") or "unknown"
        r["model_profile"] = m_prof
        r["model_label"] = format_model_effort_label(m_prof, r["reasoning_effort"])

    if out_dir:
        primary_dir = Path(out_dir)
    elif len(results_dirs) > 1:
        primary_dir = EVAL_DIR / "results" / "comparison"
    else:
        primary_dir = Path(results_dirs[0])
    primary_dir.mkdir(parents=True, exist_ok=True)

    models = sorted(list(set(r["model_label"] for r in all_runs)))
    modes = ["en"]
    test_ids = sorted(
        list(set(r["test_id"] for r in all_runs)),
        key=lambda x: (0, int(x[2:])) if x.startswith("TC") and x[2:].isdigit() else (1, x)
    )

    # 1. Compute summary stats per (model_label, mode)
    stats = {}
    for m in models:
        stats[m] = {}
        for md in modes:
            m_runs = [r for r in all_runs if r["model_label"] == m and r["mode"] == md]
            if not m_runs:
                continue

            total_runs = len(m_runs)
            passes = sum(1 for r in m_runs if r.get("passed", False))
            clean_passes = sum(1 for r in m_runs if r.get("clean_pass", False))
            pass_rate = round((passes / total_runs * 100), 1) if total_runs else 0.0

            all_style_viols = sum(len(r.get("style_violations", [])) for r in m_runs)
            total_tool_calls = sum(r.get("total_tool_calls", 0) for r in m_runs)
            total_tool_errors = sum(r.get("total_tool_errors", 0) for r in m_runs)
            tool_err_rate = round((total_tool_errors / total_tool_calls * 100), 1) if total_tool_calls else 0.0
            total_guards = sum(r.get("total_guard_hits", 0) for r in m_runs)

            # Language metrics (neutral)
            ttfts, ttfss, totals, calls_per_turn = [], [], [], []
            for r in m_runs:
                for tr in r.get("turns", []):
                    met = tr.get("metrics", {})
                    if met.get("time_to_first_text_token_ms"):
                        ttfts.append(met["time_to_first_text_token_ms"])
                    if met.get("time_to_first_sentence_ms"):
                        ttfss.append(met["time_to_first_sentence_ms"])
                    if met.get("total_turn_ms"):
                        totals.append(met["total_turn_ms"])
                    calls_per_turn.append(met.get("model_calls_count", 1))

            # Tool-call tests: TC2, TC3, TC4, TC5, TC6, TC7, TC9
            tool_test_ids = {"TC2", "TC3", "TC4", "TC5", "TC6", "TC7", "TC9"}
            tool_runs = [r for r in m_runs if r["test_id"] in tool_test_ids]
            tool_passes = sum(1 for r in tool_runs if r["passed"])
            tool_pass_rate = round((tool_passes / len(tool_runs) * 100), 1) if tool_runs else 0.0

            median_ttfs = calculate_median(ttfss)

            # Decision rule (general readiness)
            disqualified = False
            disqualify_reasons = []
            if tool_pass_rate < 90.0:
                disqualified = True
                disqualify_reasons.append(f"Tool-call test pass rate ({tool_pass_rate}%) < 90%")
            if median_ttfs > 1200.0:
                disqualified = True
                disqualify_reasons.append(f"Median TTFS ({median_ttfs}ms) > 1200ms")

            base_profile = m_runs[0].get("model_profile", m)
            effort_str = m_runs[0].get("reasoning_effort", "default")

            stats[m][md] = {
                "model_profile": base_profile,
                "reasoning_effort": effort_str,
                "model_label": m,
                "total_runs": total_runs,
                "passes": passes,
                "clean_passes": clean_passes,
                "pass_rate": pass_rate,
                "tool_pass_rate": tool_pass_rate,
                "style_violations": all_style_viols,
                "tool_calls": total_tool_calls,
                "tool_errors": total_tool_errors,
                "tool_err_rate": tool_err_rate,
                "guard_hits": total_guards,
                "ttft_median": calculate_median(ttfts),
                "ttft_p90": calculate_p90(ttfts),
                "ttfs_median": median_ttfs,
                "ttfs_p90": calculate_p90(ttfss),
                "total_median": calculate_median(totals),
                "total_p90": calculate_p90(totals),
                "avg_calls_per_turn": round(sum(calls_per_turn)/len(calls_per_turn), 2) if calls_per_turn else 1.0,
                "disqualified": disqualified,
                "disqualify_reasons": disqualify_reasons,
                "fallback_label": m_runs[0].get("fallback_mode_label") if m_runs else "",
            }

    # 2. Build review.csv & key.json
    review_csv_path = primary_dir / "review.csv"
    key_json_path = primary_dir / "key.json"
    key_mapping = []

    with open(review_csv_path, "w", encoding="utf-8", newline="") as csv_f:
        writer = csv.writer(csv_f)
        writer.writerow(["test_id", "turn", "blind_label", "user_message", "reply", "naturalness_1to5", "notes"])

        # Group replies by (test_id, mode, turn_index)
        turns_map: Dict[tuple[str, str, int], List[Dict[str, Any]]] = {}
        for r in all_runs:
            tid = r["test_id"]
            md = r["mode"]
            lbl = r["model_label"]
            for tr in r.get("turns", []):
                key = (tid, md, tr["turn_index"])
                if key not in turns_map:
                    turns_map[key] = []
                turns_map[key].append({
                    "model": lbl,
                    "model_profile": r.get("model_profile", lbl),
                    "reasoning_effort": r.get("reasoning_effort", "default"),
                    "user": tr["user_message"],
                    "reply": tr["reply_text"],
                })

        for (tid, md, t_idx), entries in sorted(turns_map.items()):
            seen_models = set()
            unique_entries = []
            for e in entries:
                if e["model"] not in seen_models:
                    seen_models.add(e["model"])
                    unique_entries.append(e)

            # Assign randomized blind labels A, B, C...
            shuffled_indices = list(range(len(unique_entries)))
            random.shuffle(shuffled_indices)

            for blind_idx, orig_idx in enumerate(shuffled_indices):
                label = chr(ord("A") + blind_idx)
                entry = unique_entries[orig_idx]
                writer.writerow([tid, t_idx, label, entry["user"], entry["reply"], "", ""])

                key_mapping.append({
                    "test_id": tid,
                    "mode": md,
                    "turn": t_idx,
                    "blind_label": label,
                    "actual_model": entry["model"],
                    "model_profile": entry["model_profile"],
                    "reasoning_effort": entry["reasoning_effort"],
                })

    with open(key_json_path, "w", encoding="utf-8") as k_f:
        json.dump(key_mapping, k_f, indent=2, ensure_ascii=False)

    # 3. Generate self-contained HTML report
    html_content = generate_html_report(all_runs, models, modes, test_ids, stats, combined_meta)
    report_html_path = primary_dir / "report.html"
    with open(report_html_path, "w", encoding="utf-8") as f:
        f.write(html_content)

    print(f"Report generated: file:///{report_html_path.resolve().as_posix()}")
    print(f"Blind review CSV generated: {review_csv_path}\n")

    if print_summary:
        print_terminal_summary(all_runs, stats, models=models, modes=modes, test_ids=test_ids)

def generate_html_report(runs, models, modes, test_ids, stats, meta) -> str:
    return f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<title>Voice Shopping LLM Benchmark Report</title>
<style>
    :root {{
        --bg: #0b0f19;
        --card-bg: #111827;
        --border: #1f2937;
        --text: #f3f4f6;
        --text-muted: #9ca3af;
        --accent: #38bdf8;
        --green: #22c55e;
        --red: #ef4444;
        --yellow: #eab308;
        --purple: #c084fc;
    }}
    body {{
        margin: 0;
        padding: 2rem;
        background-color: var(--bg);
        color: var(--text);
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        line-height: 1.5;
    }}
    h1, h2, h3 {{ color: #fff; }}
    .header-bar {{ margin-bottom: 2rem; border-bottom: 1px solid var(--border); padding-bottom: 1rem; }}
    .badge {{ padding: 0.2rem 0.5rem; border-radius: 4px; font-size: 0.8rem; font-weight: bold; display: inline-block; }}
    .badge-pass {{ background: rgba(34,197,94,0.2); color: var(--green); border: 1px solid var(--green); }}
    .badge-fail {{ background: rgba(239,68,68,0.2); color: var(--red); border: 1px solid var(--red); }}
    .badge-warn {{ background: rgba(234,179,8,0.2); color: var(--yellow); border: 1px solid var(--yellow); }}
    .badge-mode {{ background: rgba(192,132,252,0.2); color: var(--purple); border: 1px solid var(--purple); }}
    .badge-effort {{ background: rgba(56,189,248,0.2); color: var(--accent); border: 1px solid var(--accent); }}
    table {{ width: 100%; border-collapse: collapse; margin: 1rem 0; font-size: 0.9rem; }}
    th, td {{ border: 1px solid var(--border); padding: 0.6rem 0.8rem; text-align: left; }}
    th {{ background: #1e293b; color: #cbd5e1; font-weight: 600; }}
    tr:nth-child(even) {{ background: #0f172a; }}
    .card {{ background: var(--card-bg); border: 1px solid var(--border); border-radius: 8px; padding: 1.5rem; margin-bottom: 2rem; }}
    .verdict-box {{ border-left: 4px solid var(--accent); background: rgba(56,189,248,0.1); padding: 1rem; margin-bottom: 2rem; border-radius: 4px; }}
    .turn-bubble {{ background: #1e293b; border-radius: 6px; padding: 0.75rem; margin-bottom: 0.75rem; font-size: 0.85rem; }}
    .turn-user {{ color: var(--accent); font-weight: 600; margin-bottom: 0.25rem; }}
    .turn-reply {{ color: #e2e8f0; }}
    .tool-pill {{ background: #334155; padding: 0.15rem 0.4rem; border-radius: 3px; font-family: monospace; font-size: 0.75rem; color: #a5f3fc; display: inline-block; margin-top: 0.25rem; }}
    .meta-pill {{ background: #262626; padding: 0.1rem 0.35rem; border-radius: 3px; font-size: 0.75rem; color: #d4d4d8; display: inline-block; margin-left: 0.4rem; }}
</style>
</head>
<body>

<div class="header-bar">
    <h1>Voice Shopping LLM Evaluation Benchmark</h1>
    <p style="color:var(--text-muted); margin:0;">
        Generated: {meta.get('timestamp', 'N/A')}
    </p>
</div>

<!-- 1. Executive Summary Table -->
<div class="card">
    <h2>1. Executive Summary Table</h2>
    <table>
        <thead>
            <tr>
                <th>Model Profile</th>
                <th>Reasoning Effort</th>
                <th>Pass Rate</th>
                <th>Passed / Total</th>
                <th>Clean Passes</th>
                <th>Tool Pass Rate</th>
                <th>Tool Errors</th>
                <th>Guard Hits</th>
                <th>Median TTFS</th>
                <th>Tool Mode</th>
            </tr>
        </thead>
        <tbody>
            {''.join([
                f"<tr><td><strong>{stats[m][md].get('model_profile', m)}</strong></td>"
                f"<td><span class='badge badge-effort'>{stats[m][md].get('reasoning_effort', 'default')}</span></td>"
                f"<td><span class='badge {'badge-pass' if stats[m][md]['pass_rate']>=90 else ('badge-warn' if stats[m][md]['pass_rate']>=70 else 'badge-fail')}'>{stats[m][md]['pass_rate']}%</span></td>"
                f"<td>{stats[m][md]['passes']} / {stats[m][md]['total_runs']}</td>"
                f"<td>{stats[m][md]['clean_passes']}</td>"
                f"<td>{stats[m][md]['tool_pass_rate']}%</td>"
                f"<td>{stats[m][md]['tool_errors']} ({stats[m][md]['tool_err_rate']}%)</td>"
                f"<td>{stats[m][md]['guard_hits']}</td>"
                f"<td>{stats[m][md]['ttfs_median']} ms</td>"
                f"<td>{stats[m][md]['fallback_label'] or 'native'}</td></tr>"
                for m in models for md in modes if md in stats[m]
            ])}
        </tbody>
    </table>
</div>

<!-- 2. Pass / Fail Matrix by Test Case -->
<div class="card">
    <h2>2. Pass / Fail Matrix by Test Case</h2>
    <table>
        <thead>
            <tr>
                <th>Test ID</th>
                <th>Test Description</th>
                {''.join([f"<th>{m}</th>" for m in models])}
            </tr>
        </thead>
        <tbody>
            {''.join([
                f"<tr><td><strong>{tid}</strong></td>"
                f"<td>{next((r['test_name'] for r in runs if r['test_id']==tid), '')}</td>"
                + ''.join([
                    (lambda m_run: (
                        (lambda lat: (
                            f"<td><span class='badge {'badge-pass' if m_run['passed'] else 'badge-fail'}' title='{m_run.get('error_summary', '')}'>{'PASS' if m_run['passed'] else 'FAIL'}</span>"
                            f"<small style='color:var(--text-muted); margin-left:0.35rem;'>({lat})</small></td>" if lat else
                            f"<td><span class='badge {'badge-pass' if m_run['passed'] else 'badge-fail'}' title='{m_run.get('error_summary', '')}'>{'PASS' if m_run['passed'] else 'FAIL'}</span></td>"
                        ))(format_latency(m_run.get('turns', [{}])[0].get('metrics', {}).get('time_to_first_sentence_ms', 0)))
                    ) if m_run else "<td><span style='color:var(--text-muted);'>N/A</span></td>")(
                        next((r for r in runs if r.get('model_label', r['model_profile'])==m and r['test_id']==tid), None)
                    )
                    for m in models
                ]) +
                "</tr>"
                for tid in test_ids
                if any(r['test_id']==tid for r in runs)
            ])}
        </tbody>
    </table>
</div>

</body>
</html>"""

def print_terminal_summary(
    runs: List[Dict[str, Any]],
    stats: Dict[str, Any],
    models: Optional[List[str]] = None,
    modes: Optional[List[str]] = None,
    test_ids: Optional[List[str]] = None,
):
    from rich.console import Console
    from rich.table import Table

    console = Console()

    for r in runs:
        if "reasoning_effort" not in r or not r["reasoning_effort"]:
            r["reasoning_effort"] = normalize_effort(r.get("reasoning_effort"))
        if "model_label" not in r:
            m_prof = r.get("model_profile") or r.get("model_name") or "unknown"
            r["model_label"] = format_model_effort_label(m_prof, r["reasoning_effort"])

    if models is None:
        models = sorted(list(set(r.get("model_label", r.get("model_profile") or "unknown") for r in runs)))
    if modes is None:
        modes = ["en"]
    if test_ids is None:
        test_ids = sorted(
            list(set(r.get("test_id", "") for r in runs)),
            key=lambda x: (0, int(x[2:])) if x.startswith("TC") and x[2:].isdigit() else (1, x)
        )

    # 1. Model Leaderboard / Performance Table
    leaderboard_items = []
    for model_label, m_stats in stats.items():
        for mode, s in m_stats.items():
            leaderboard_items.append((model_label, mode, s))

    # Sort leaderboard by Pass Rate desc, Tool Pass Rate desc, TTFS asc
    leaderboard_items.sort(
        key=lambda item: (item[2].get("pass_rate", 0), item[2].get("tool_pass_rate", 0), -item[2].get("ttfs_median", 9999)),
        reverse=True
    )

    is_comparison = len(models) > 1

    title = "Voice Shopping Benchmark: Model Leaderboard" if is_comparison else "LLM Voice Shopping Benchmark Performance & Latency"
    perf_table = Table(title=title, show_header=True, header_style="bold magenta")
    if is_comparison:
        perf_table.add_column("Rank", justify="center", style="bold yellow")
    perf_table.add_column("Model Profile", style="cyan")
    perf_table.add_column("Reasoning Effort", justify="center", style="magenta")
    perf_table.add_column("Pass Rate", justify="center")
    perf_table.add_column("Clean Pass", justify="center")
    perf_table.add_column("Tool Pass Rate", justify="center")
    perf_table.add_column("Tool Errors", justify="center")
    perf_table.add_column("Guard Hits", justify="center")
    perf_table.add_column("Median TTFT", justify="right")
    perf_table.add_column("Median TTFS", justify="right")
    perf_table.add_column("Status", justify="center")

    rank_icons = ["🥇 #1", "🥈 #2", "🥉 #3", "#4", "#5", "#6", "#7", "#8"]
    for idx, (model_label, mode, s) in enumerate(leaderboard_items):
        pass_color = "bold green" if s["pass_rate"] >= 80 else ("bold yellow" if s["pass_rate"] >= 50 else "bold red")
        disqualified = s.get("disqualified", False)
        status_str = "[bold red]DISQUALIFIED[/]" if disqualified else "[bold green]QUALIFIED[/]"

        row = []
        if is_comparison:
            row.append(rank_icons[idx] if idx < len(rank_icons) else f"#{idx+1}")
        row.extend([
            s.get("model_profile", model_label),
            s.get("reasoning_effort", "default"),
            f"[{pass_color}]{s['passes']}/{s['total_runs']} ({s['pass_rate']}%)[/]",
            f"{s['clean_passes']}/{s['total_runs']}",
            f"{s['tool_pass_rate']}%",
            f"{s['tool_errors']}",
            f"{s['guard_hits']}",
            f"{s['ttft_median']} ms",
            f"{s['ttfs_median']} ms",
            status_str,
        ])
        perf_table.add_row(*row)

    console.print()
    console.print(perf_table)
    console.print()

    # 2. If comparing multiple models/efforts, print Head-to-Head Comparison Matrix
    if is_comparison:
        matrix_table = Table(
            title="Head-to-Head Test Case Comparison Matrix",
            show_header=True,
            header_style="bold cyan"
        )
        matrix_table.add_column("ID", style="bold", width=6)
        matrix_table.add_column("Test Name", style="dim", max_width=32)

        for m in models:
            matrix_table.add_column(m, justify="center")

        for tid in test_ids:
            matching = [r for r in runs if r.get("test_id") == tid]
            if not matching:
                continue
            test_name = matching[0].get("test_name", "")
            row = [tid, test_name]

            for m in models:
                m_run = next((r for r in matching if r.get("model_label", r.get("model_profile")) == m), None)
                if m_run:
                    ttfs = m_run.get("turns", [{}])[0].get("metrics", {}).get("time_to_first_sentence_ms", 0)
                    lat_str = format_latency(ttfs)
                    ttfs_str = f" [dim]({lat_str})[/]" if lat_str else ""
                    if m_run.get("passed"):
                        row.append(f"[bold green]PASS[/]{ttfs_str}")
                    else:
                        row.append(f"[bold red]FAIL[/]{ttfs_str}")
                else:
                    row.append("[dim]--[/]")
            matrix_table.add_row(*row)

        console.print(matrix_table)
        console.print()

        # 3. Model Failures & Discrepancies Table
        failed_runs = [r for r in runs if not r.get("passed", False)]
        if failed_runs:
            fail_table = Table(title="Model Failures & Discrepancies", show_header=True, header_style="bold red")
            fail_table.add_column("ID", style="bold")
            fail_table.add_column("Model", style="cyan")
            fail_table.add_column("Effort", style="magenta", justify="center")
            fail_table.add_column("Duration", justify="right")
            fail_table.add_column("Failure Summary", style="red")

            for r in failed_runs:
                fail_table.add_row(
                    r.get("test_id", ""),
                    r.get("model_profile", ""),
                    r.get("reasoning_effort", "default"),
                    f"{r.get('total_duration_ms', 0):.0f} ms",
                    r.get("error_summary", "Unknown failure"),
                )
            console.print(fail_table)
            console.print()
        else:
            console.print("[bold green]✔ All test cases passed across all evaluated models![/]\n")

    else:
        # Single-model Detailed Per-Test Breakdown Table
        test_table = Table(title="Detailed Test Case Results", show_header=True, header_style="bold cyan")
        test_table.add_column("ID", style="bold")
        test_table.add_column("Test Name", style="dim", max_width=32)
        test_table.add_column("Model", style="cyan", max_width=22)
        test_table.add_column("Effort", style="magenta", justify="center")
        test_table.add_column("Status", justify="center")
        test_table.add_column("Duration", justify="right")
        test_table.add_column("Tool Calls", justify="center")
        test_table.add_column("Failure / Error Summary", style="red", max_width=45)

        for r in runs:
            status_str = "[bold green]PASS[/]" if r.get("passed") else "[bold red]FAIL[/]"
            test_table.add_row(
                r.get("test_id", ""),
                r.get("test_name", ""),
                r.get("model_profile", r.get("model_name", "")),
                r.get("reasoning_effort", "default"),
                status_str,
                f"{r.get('total_duration_ms', 0):.0f} ms",
                str(r.get("total_tool_calls", 0)),
                r.get("error_summary", "") if not r.get("passed") else "[dim]None[/]",
            )
        console.print(test_table)
        console.print()

def main():
    parser = argparse.ArgumentParser(description="Generate benchmark HTML report, blind review CSV, and print terminal summary.")
    parser.add_argument("results_dirs", nargs="*", default=[], help="Path(s) to evaluation results directory.")
    parser.add_argument("-c", "--compare", action="store_true", help="Compare candidate models (auto-discovers latest runs).")
    parser.add_argument("--models", default=None, help="Comma-separated model profiles to filter.")
    parser.add_argument("--latest", action="store_true", help="Automatically load and print the most recent results directory.")
    parser.add_argument("--out", default=None, help="Output directory for generated reports.")
    args = parser.parse_args()

    results_dirs = args.results_dirs
    models_filter = [m.strip() for m in args.models.split(",")] if args.models else None

    if args.compare or (len(results_dirs) == 0 and not args.latest):
        results_dirs = discover_results_dirs(models_filter=models_filter)
        if not results_dirs:
            print("No matching result directories found in eval/results/ for comparison.")
            return
        print(f"Discovered {len(results_dirs)} model run directories for comparison:")
        for d in results_dirs:
            print(f" - {d.name}")
        print()
    elif args.latest or not results_dirs:
        res_root = EVAL_DIR / "results"
        subdirs = [p for p in res_root.iterdir() if p.is_dir() and not p.name.startswith("comparison")]
        if subdirs:
            subdirs.sort(key=lambda p: p.stat().st_mtime, reverse=True)
            results_dirs = [subdirs[0]]
        else:
            print("No results directory found in eval/results.")
            return

    generate_report_and_csv(results_dirs, out_dir=Path(args.out) if args.out else None, print_summary=True)

if __name__ == "__main__":
    main()
