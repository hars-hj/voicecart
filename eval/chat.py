import os
import sys
import asyncio
import argparse
from pathlib import Path
from typing import Optional
from dotenv import load_dotenv

# Ensure eval root is in python path
EVAL_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(EVAL_DIR))

# Load .env
load_dotenv(dotenv_path=EVAL_DIR / ".env", override=True)

from rich.console import Console
from rich.panel import Panel
from rich.table import Table

from src.adapters import get_adapter, load_models_config
from src.engine import ConversationEngine
from src.state import ShoppingState
from src.telugu import classify_language

console = Console()

def load_system_prompt(mode: str, prompt_file: Optional[str] = None) -> str:
    if prompt_file:
        p = Path(prompt_file)
    elif mode == "codemix":
        p = EVAL_DIR / "config" / "system_prompt_codemix.txt"
    else:
        p = EVAL_DIR / "config" / "system_prompt.txt"

    with open(p, "r", encoding="utf-8") as f:
        return f.read().strip()

def print_state_summary(state: ShoppingState):
    table = Table(title="Current Shopping Assistant State", show_header=True, header_style="bold magenta")
    table.add_column("Property", style="cyan")
    table.add_column("Value", style="green")

    lines = state.get_cart_lines()
    if lines:
        items = []
        for l in lines:
            te_part = f" / {l['name_te']}" if l.get("name_te") else ""
            items.append(f"{l['name']}{te_part} (x{l['qty']}) - ₹{l['line_total']}")
        cart_desc = "\n".join(items)
    else:
        cart_desc = "[dim]Empty[/]"

    table.add_row("Cart Items", cart_desc)
    table.add_row("Cart Total", f"₹{state.get_cart_total()}")
    table.add_row("Budget", f"₹{state.budget}" if state.budget is not None else "[dim]Not set[/]")
    table.add_row("Remaining Budget", f"₹{state.get_remaining_budget()}" if state.get_remaining_budget() is not None else "[dim]N/A[/]")
    table.add_row("Preferences", str(state.preferences) if state.preferences else "[dim]None[/]")
    table.add_row("Instructions", "\n".join(state.instructions) if state.instructions else "[dim]None[/]")
    table.add_row("Pending Order", str(state.pending_order) if state.pending_order else "[dim]None[/]")
    table.add_row("Order Placed", str(state.order_placed))
    table.add_row("Order Total", f"₹{state.order_total}" if state.order_total is not None else "[dim]None[/]")
    table.add_row("Guard Hits", str(state.guard_hits))
    console.print(table)

async def repl(initial_model: str, mode: str = "en_pivot", prompt_file: Optional[str] = None):
    models_cfg = load_models_config()
    current_model = initial_model
    base_prompt = load_system_prompt(mode, prompt_file)

    adapter = get_adapter(current_model)
    engine = ConversationEngine(base_system_prompt=base_prompt, adapter=adapter, mode=mode)
    state = ShoppingState()
    history = []

    console.print(Panel.fit(
        f"[bold green]Voice Shopping Assistant Interactive REPL[/]\n"
        f"Mode: [bold magenta]{mode}[/] | Active Model: [cyan]{current_model}[/] ({adapter.model_id})\n"
        f"Commands: [yellow]/state[/] (inspect state), [yellow]/reset[/] (clear cart & history), [yellow]/models[/] (switch model), [yellow]/exit[/] (quit)",
        border_style="cyan"
    ))

    while True:
        try:
            user_input = console.input("\n[bold cyan]You > [/]").strip()
        except (KeyboardInterrupt, EOFError):
            console.print("\n[yellow]Exiting REPL...[/]")
            break

        if not user_input:
            continue

        if user_input.lower() in ["/exit", "/quit", "exit", "quit"]:
            console.print("[yellow]Goodbye![/]")
            break

        elif user_input.lower() == "/state":
            print_state_summary(state)
            continue

        elif user_input.lower() == "/reset":
            state = ShoppingState()
            history.clear()
            console.print("[green]Session reset: Cart and conversation history cleared.[/]")
            continue

        elif user_input.lower().startswith("/models"):
            parts = user_input.split()
            if len(parts) == 1:
                console.print(f"Available models: [cyan]{list(models_cfg.keys())}[/]")
                console.print(f"Current active: [green]{current_model}[/]")
                console.print("To switch, type: [yellow]/models <model_name>[/]")
            else:
                new_model = parts[1].strip()
                if new_model in models_cfg:
                    current_model = new_model
                    adapter = get_adapter(current_model)
                    engine = ConversationEngine(base_system_prompt=base_prompt, adapter=adapter, mode=mode)
                    console.print(f"[green]Switched active model to:[/] [cyan]{current_model}[/]")
                else:
                    console.print(f"[red]Unknown model '{new_model}'. Available: {list(models_cfg.keys())}[/]")
            continue

        # If in codemix mode, display detected user language
        if mode == "codemix":
            det_lang = classify_language(user_input)
            console.print(f"[dim]Language detected:[/] [yellow]{det_lang}[/]")

        # Execute turn
        console.print("[dim]Thinking & checking tools...[/]")
        record = await engine.run_turn(
            user_message=user_input,
            state=state,
            conversation_history=history,
        )

        # Print tool calls if any
        if record.tool_calls:
            for tc in record.tool_calls:
                dur = tc.get("duration_ms", 0)
                status_color = "green" if tc["result"].get("status") == "success" else "red"
                console.print(f"  [bold magenta]⚡ Tool:[/] [yellow]{tc['name']}[/](args={tc['args']}) -> [{status_color}]{tc['result'].get('status')}[/] ({dur}ms)")

        # Print Assistant Reply
        console.print(f"[bold green]Assistant >[/] {record.reply_text}")

        # Print turn metrics
        m = record.metrics
        cart_total = state.get_cart_total()
        rem_budget = f" | Rem: ₹{state.get_remaining_budget()}" if state.budget is not None else ""
        console.print(f"[dim]Metrics: TTFT: {m.time_to_first_text_token_ms}ms | TTFS: {m.time_to_first_sentence_ms}ms | Total: {m.total_turn_ms}ms | Cart: ₹{cart_total}{rem_budget}[/]")

def main():
    default_model = os.getenv("GEMINI_MODEL") or "gemini"
    parser = argparse.ArgumentParser(description="Interactive chat REPL with candidate LLMs.")
    parser.add_argument("--mode", default="en_pivot", choices=["en_pivot", "codemix"], help="Language mode (en_pivot or codemix).")
    parser.add_argument("--model", default=default_model, help="Model profile or direct model ID (e.g. gemini, gemini-3.6-flash, gemini-2.5-flash).")
    parser.add_argument("--thinking-level", default=None, help="Optional thinking level override (LOW, HIGH, OFF).")
    parser.add_argument("--prompt-file", default=None, help="Optional override path to system prompt file.")
    args = parser.parse_args()

    if args.thinking_level:
        os.environ["GEMINI_THINKING_LEVEL"] = args.thinking_level

    asyncio.run(repl(args.model, mode=args.mode, prompt_file=args.prompt_file))

if __name__ == "__main__":
    main()
