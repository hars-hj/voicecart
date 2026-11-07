import json
import pytest
import sys
from pathlib import Path

# Ensure eval directory is in sys.path
EVAL_DIR = Path(__file__).resolve().parent.parent
if str(EVAL_DIR) not in sys.path:
    sys.path.insert(0, str(EVAL_DIR))

from report import discover_results_dirs, generate_report_and_csv

def create_mock_run(
    run_dir: Path,
    model_profile: str,
    mode: str,
    passed: bool = True,
    ttfs: float = 500.0,
    reasoning_effort: str = None,
):
    run_dir.mkdir(parents=True, exist_ok=True)
    results = [
        {
            "test_id": "TC1",
            "test_name": "Mock Test 1",
            "model_profile": model_profile,
            "reasoning_effort": reasoning_effort or "default",
            "mode": mode,
            "passed": passed,
            "clean_pass": passed,
            "total_tool_calls": 1,
            "total_tool_errors": 0,
            "total_guard_hits": 0,
            "total_duration_ms": ttfs + 200,
            "turns": [
                {
                    "turn_index": 1,
                    "user_message": "User query in " + mode,
                    "reply_text": "Assistant reply from " + model_profile,
                    "tool_calls": [{"name": "add_to_cart", "args": {"product_id": "P001", "quantity": 1}}],
                    "state_snapshot": {"cart": {"P001": 1.0}, "cart_total": 45.0},
                    "metrics": {
                        "time_to_first_text_token_ms": ttfs - 100,
                        "time_to_first_sentence_ms": ttfs,
                        "total_turn_ms": ttfs + 200,
                        "model_calls_count": 1
                    },
                    "evaluation": {
                        "assertion_results": [{"name": "reply_language", "passed": True, "is_hard": False}]
                    }
                }
            ]
        }
    ]
    with open(run_dir / "eval_results.json", "w", encoding="utf-8") as f:
        json.dump(results, f)
    with open(run_dir / "metadata.json", "w", encoding="utf-8") as f:
        json.dump({
            "model_profile": model_profile,
            "reasoning_effort": reasoning_effort,
            "mode": mode,
            "timestamp": "2026-11-06T00:00:00"
        }, f)

def test_discover_results_dirs_deduplication(tmp_path):
    # Setup mock runs in tmp_path
    d1_old = tmp_path / "20261101_modelA_codemix"
    d1_new = tmp_path / "20261102_modelA_codemix"
    d2 = tmp_path / "20261102_modelB_codemix"
    comp_dir = tmp_path / "comparison_codemix"

    create_mock_run(d1_old, "model_a", "codemix")
    create_mock_run(d1_new, "model_a", "codemix")
    create_mock_run(d2, "model_b", "codemix")
    create_mock_run(comp_dir, "model_a", "codemix")  # Should be skipped because starts with comparison

    # Ensure d1_new has higher mtime than d1_old
    import os
    os.utime(d1_old, (1000, 1000))
    os.utime(d1_new, (2000, 2000))

    discovered = discover_results_dirs(results_root=tmp_path)
    discovered_names = [d.name for d in discovered]

    assert "20261102_modelA_codemix" in discovered_names
    assert "20261102_modelB_codemix" in discovered_names
    assert "20261101_modelA_codemix" not in discovered_names  # Deduplicated
    assert "comparison_codemix" not in discovered_names  # Ignored

def test_discover_results_dirs_filtering(tmp_path):
    d_en = tmp_path / "run_en"
    d_cm = tmp_path / "run_cm"

    create_mock_run(d_en, "model_x", "en_pivot")
    create_mock_run(d_cm, "model_y", "codemix")

    # Mode filter: codemix
    cm_runs = discover_results_dirs(mode="codemix", results_root=tmp_path)
    assert len(cm_runs) == 1
    assert cm_runs[0].name == "run_cm"

    # Mode filter: en_pivot
    en_runs = discover_results_dirs(mode="en_pivot", results_root=tmp_path)
    assert len(en_runs) == 1
    assert en_runs[0].name == "run_en"

    # Model filter
    model_runs = discover_results_dirs(models_filter=["model_x"], results_root=tmp_path)
    assert len(model_runs) == 1
    assert model_runs[0].name == "run_en"

def test_discover_results_dirs_multi_effort(tmp_path):
    # Setup mock runs for same model with low, high, and an older low run
    d_sarvam_low_old = tmp_path / "20261101_sarvam_low"
    d_sarvam_low_new = tmp_path / "20261102_sarvam_low"
    d_sarvam_high = tmp_path / "20261102_sarvam_high"
    d_gemini = tmp_path / "20261102_gemini"

    create_mock_run(d_sarvam_low_old, "sarvam_105b_conv", "codemix", reasoning_effort="low")
    create_mock_run(d_sarvam_low_new, "sarvam_105b_conv", "codemix", reasoning_effort="low")
    create_mock_run(d_sarvam_high, "sarvam_105b_conv", "codemix", reasoning_effort="high")
    create_mock_run(d_gemini, "gemini-2.5-flash", "codemix", reasoning_effort="default")

    import os
    os.utime(d_sarvam_low_old, (1000, 1000))
    os.utime(d_sarvam_low_new, (2000, 2000))
    os.utime(d_sarvam_high, (2500, 2500))

    discovered = discover_results_dirs(mode="codemix", results_root=tmp_path)
    discovered_names = [d.name for d in discovered]

    # Both low and high must be discovered
    assert "20261102_sarvam_low" in discovered_names
    assert "20261102_sarvam_high" in discovered_names
    assert "20261102_gemini" in discovered_names

    # The older low run must be deduplicated
    assert "20261101_sarvam_low" not in discovered_names
    assert len(discovered) == 3

def test_generate_report_and_csv_multi_model(tmp_path):
    d1 = tmp_path / "run_m1"
    d2 = tmp_path / "run_m2"
    out = tmp_path / "out_comparison"

    create_mock_run(d1, "model_alpha", "codemix", passed=True, ttfs=450.0)
    create_mock_run(d2, "model_beta", "codemix", passed=False, ttfs=800.0)

    generate_report_and_csv([d1, d2], out_dir=out, print_summary=True)

    report_html = out / "report.html"
    review_csv = out / "review.csv"
    key_json = out / "key.json"

    assert report_html.exists()
    assert review_csv.exists()
    assert key_json.exists()

    html_text = report_html.read_text(encoding="utf-8")
    assert "model_alpha" in html_text
    assert "model_beta" in html_text
    assert "PASS" in html_text
    assert "FAIL" in html_text

    # Verify key.json maps blind labels to actual models
    with open(key_json, "r", encoding="utf-8") as f:
        keys = json.load(f)
    assert len(keys) == 2
    actual_models = {k["actual_model"] for k in keys}
    assert "model_alpha" in actual_models
    assert "model_beta" in actual_models

def test_generate_report_same_model_multi_effort_columns(tmp_path):
    d_low = tmp_path / "run_sarvam_low"
    d_high = tmp_path / "run_sarvam_high"
    out = tmp_path / "out_multi_effort"

    # Same base model: sarvam_105b_conv, but low passes and high fails
    create_mock_run(d_low, "sarvam_105b_conv", "codemix", passed=True, ttfs=400.0, reasoning_effort="low")
    create_mock_run(d_high, "sarvam_105b_conv", "codemix", passed=False, ttfs=900.0, reasoning_effort="high")

    generate_report_and_csv([d_low, d_high], out_dir=out, print_summary=True)

    report_html = out / "report.html"
    review_csv = out / "review.csv"
    key_json = out / "key.json"

    assert report_html.exists()
    assert review_csv.exists()
    assert key_json.exists()

    html_text = report_html.read_text(encoding="utf-8")

    # Verify dedicated columns in comparison matrix
    assert "sarvam_105b_conv [low]" in html_text
    assert "sarvam_105b_conv [high]" in html_text
    assert "Reasoning Effort" in html_text

    # Verify key.json maps both efforts distinctly
    with open(key_json, "r", encoding="utf-8") as f:
        keys = json.load(f)
    assert len(keys) == 2
    efforts = {k["reasoning_effort"] for k in keys}
    assert "low" in efforts
    assert "high" in efforts
    actual_models = {k["actual_model"] for k in keys}
    assert "sarvam_105b_conv [low]" in actual_models
    assert "sarvam_105b_conv [high]" in actual_models
