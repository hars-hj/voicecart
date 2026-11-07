import sys
import argparse
import webbrowser
from pathlib import Path

# Ensure eval root is in python path
EVAL_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(EVAL_DIR))

from report import discover_results_dirs, generate_report_and_csv

def main():
    parser = argparse.ArgumentParser(
        description="Zero-config head-to-head comparison CLI for Voice Shopping candidate models.",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog="""
Examples:
  python eval/compare.py
  python eval/compare.py --mode codemix
  python eval/compare.py --mode en_pivot
  python eval/compare.py --models gemini-3.8-flash,sarvam_105b_conv
  python eval/compare.py eval/results/run1 eval/results/run2
        """
    )
    parser.add_argument(
        "results_dirs",
        nargs="*",
        default=[],
        help="Optional explicit run directory paths to compare. If omitted, latest runs are auto-discovered."
    )
    parser.add_argument(
        "--mode",
        choices=["en_pivot", "codemix", "all"],
        default="all",
        help="Evaluation mode to filter when comparing (default: all)."
    )
    parser.add_argument(
        "--models",
        default=None,
        help="Comma-separated model profile names to filter (e.g. gemini-3.8-flash,sarvam_105b_conv)."
    )
    parser.add_argument(
        "--out",
        default=None,
        help="Output directory for generated comparison reports."
    )
    parser.add_argument(
        "--open",
        action="store_true",
        help="Open the generated comparison report HTML in default browser."
    )
    args = parser.parse_args()

    results_dirs = [Path(p) for p in args.results_dirs]
    models_filter = [m.strip() for m in args.models.split(",")] if args.models else None

    if not results_dirs:
        results_dirs = discover_results_dirs(mode=args.mode, models_filter=models_filter)
        if not results_dirs:
            print(f"No benchmark runs discovered in eval/results matching mode='{args.mode}' and models='{args.models}'.")
            sys.exit(1)

    print(f"Comparing {len(results_dirs)} benchmark runs:")
    for d in results_dirs:
        print(f"  • {d.name}")
    print()

    out_dir = Path(args.out) if args.out else None
    generate_report_and_csv(results_dirs, out_dir=out_dir, print_summary=True)

    if args.open:
        # Determine HTML path
        target_dir = out_dir if out_dir else (
            EVAL_DIR / "results" / (f"comparison_{args.mode}" if args.mode != "all" else "comparison")
        )
        report_html = target_dir / "report.html"
        if report_html.exists():
            webbrowser.open(report_html.resolve().as_uri())

if __name__ == "__main__":
    main()

