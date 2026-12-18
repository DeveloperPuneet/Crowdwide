import random
import argparse
import itertools
import json
from pathlib import Path
import shutil
import sys
import threading
import time

from .database import connect
from .learner import LanguageLearner
from .text import sentences


class _TerminalProgress:
    def __init__(self, kind: str, label: str, enabled: bool):
        self.kind = kind
        self.label = label
        self.enabled = enabled and sys.stderr.isatty()
        self._event = {}
        self._lock = threading.Lock()
        self._running = threading.Event()
        self._thread = None
        self._rendered = False

    def update(self, event: dict) -> None:
        with self._lock:
            self._event = dict(event)
        if not self.enabled:
            return
        self._running.set()
        if self._thread is None:
            self._thread = threading.Thread(
                target=self._render_loop,
                name="lingua-progress",
                daemon=True,
            )
            self._thread.start()

    def _render_loop(self) -> None:
        spinner = itertools.cycle("|/-\\")
        while self._running.is_set():
            time.sleep(0.1)
            with self._lock:
                event = dict(self._event)
            if not event:
                continue
            line = self._format(event, next(spinner))
            width = max(20, shutil.get_terminal_size((80, 24)).columns - 1)
            line = line[:width]
            sys.stderr.write("\r\033[2K" + line)
            sys.stderr.flush()
            self._rendered = True
            if event.get("completed"):
                return

    def _format(self, event: dict, spinner: str) -> str:
        elapsed = event.get("elapsed_seconds", 0.0)
        stage = event.get("stage", "working").replace("_", " ")
        if self.kind == "generation":
            remaining = event.get("runtime_remaining_seconds")
            remaining_text = (
                f" | Budget: {remaining:.1f}s"
                if remaining is not None
                else ""
            )
            context_order = event.get("context_order")
            context_text = (
                f" | Context: {context_order}"
                if context_order is not None
                else ""
            )
            return (
                f"Generating {spinner} | Tokens: "
                f"{event.get('generated_token_count', 0)}/"
                f"{event.get('max_tokens', '?')} | Stage: {stage}"
                f"{context_text} | Elapsed: {elapsed:.1f}s"
                f"{remaining_text}"
            )

        percent = event.get("percent")
        progress = ""
        if percent is not None:
            filled = min(20, max(0, int(percent / 5)))
            progress = (
                f" [{'#' * filled}{'-' * (20 - filled)}] "
                f"{int(percent)}%"
            )
        sentence_count = event.get("sentences_processed", 0)
        sentence_total = event.get("sentences_total")
        sentence_text = (
            f"{sentence_count}/{sentence_total}"
            if sentence_total is not None
            else str(sentence_count)
        )
        eta = event.get("estimated_remaining_seconds")
        eta_text = f" | ETA: {eta:.1f}s" if eta is not None else ""
        stage_total = event.get("stage_total")
        stage_progress = (
            f" {event.get('stage_completed', 0)}/{stage_total}"
            if stage_total is not None
            else ""
        )
        return (
            f"{self.label}{progress} | Stage: {stage}{stage_progress} | Sentences: "
            f"{sentence_text} | Tokens: {event.get('tokens_processed', 0)}"
            f" | Vocab: {event.get('vocabulary_updates', 0)}"
            f" | Categories: {event.get('category_observations', 0)}"
            f" | Grammar: {event.get('grammar_observations', 0)}"
            f" | Elapsed: {elapsed:.1f}s{eta_text}"
        )

    def finish(self) -> None:
        self._running.clear()
        if self._thread is not None:
            self._thread.join()
        if self.enabled and self._rendered:
            sys.stderr.write("\r\033[2K\n")
            sys.stderr.flush()


def run_interactive(learner, quiet=False, json_output=False, stream=False, mind=None):
    print("LINGUA 0.5 | Language model + logic brain (no training required)")
    print(
        "Commands: learn: TEXT | ingest: FILE | analyze: SENTENCE | categories | "
        "grammar | context: WORD | similarity: SENTENCE || SENTENCE | "
        "predict: PREFIX | generate: PREFIX | generation-settings | "
        "generation-stats | generation-profile | generation-evaluate: FILE | "
        "generate-help | "
        "tokenize: WORD | stats | patterns | words | exit"
    )
    if mind is not None:
        print(
            "Brain: just type a fact (Cats are animals.) or a question (Is a cat an animal?) | "
            "tell: FACT | ask: QUESTION | forget: FACT | brain-ingest: FILE | "
            "understand: TEXT | describe: TERM | rephrase: TEXT | "
            "brain-corpus | brain-stats | explain-off / explain-on"
        )
    show_reasoning = True
    while True:
        try:
            line = input("You > ").strip()
        except (EOFError, KeyboardInterrupt):
            print()
            break
        if not line:
            continue
        if line.lower() in {"exit", "quit"}:
            break
        if line == "stats":
            print(learner.stats())
        elif line == "patterns":
            for row in learner.show_patterns():
                print(f"{row['count']:>4}  {row['pattern']}  | {row['example']}")
        elif line == "words":
            for row in learner.show_words():
                print(f"{row['word']}: {row['count']}")
        elif line == "categories":
            print(json.dumps(learner.categories(), ensure_ascii=False, indent=2))
        elif line == "grammar":
            print(json.dumps(learner.grammar(), ensure_ascii=False, indent=2))
        elif line == "generation-settings":
            print(json.dumps(
                learner.generation_settings(),
                ensure_ascii=False,
                indent=2,
            ))
        elif line == "generation-stats":
            print(json.dumps(
                learner.generation_stats(),
                ensure_ascii=False,
                indent=2,
            ))
        elif line == "generation-profile":
            profile = learner.generation_profile()
            print(json.dumps(
                profile or {"message": "No generation run has been recorded yet."},
                ensure_ascii=False,
                indent=2,
            ))
        elif line == "generate-help":
            print(_generation_help())
        elif line.startswith("generate:"):
            progress = None
            streamed = False
            try:
                prompt, options = _parse_generation_command(line[9:])
                debug = options.pop("debug", False)
                if (stream or debug) and not json_output:
                    prompt_display = prompt.strip()
                    sys.stderr.write("LINGUA > " + prompt_display)
                    sys.stderr.flush()
                    streamed = True
                    progress = _TerminalProgress(
                        "generation",
                        "Generating",
                        enabled=not quiet,
                    )

                    def emit_token(event):
                        if event["delta"]:
                            sys.stderr.write(event["delta"])
                            sys.stderr.flush()

                    result = learner.generate(
                        prompt,
                        on_token=emit_token,
                        on_progress=progress.update,
                        **options,
                    )
                else:
                    result = learner.generate(prompt, **options)
            except ValueError as error:
                if streamed:
                    print()
                    streamed = False
                print(f"Error: {error}")
                continue
            except KeyboardInterrupt:
                if streamed:
                    print()
                    streamed = False
                print("Generation interrupted.")
                continue
            finally:
                if progress is not None:
                    progress.finish()
                if streamed:
                    print()
            print(json.dumps(result, ensure_ascii=False, indent=2))
        elif line.startswith("predict:"):
            try:
                prompt, options = _parse_generation_command(line[8:])
                unsupported = set(options) - {"temperature", "top_k", "top_p"}
                if unsupported:
                    raise ValueError(
                        "predict supports only temperature, top_k, and top_p"
                    )
                result = learner.predict_next(prompt, **options)
            except ValueError as error:
                print(f"Error: {error}")
                continue
            print(json.dumps(result, ensure_ascii=False, indent=2))
        elif line.startswith("generation-evaluate:"):
            path = Path(line[20:].strip())
            if not path.is_file():
                print(f"File not found: {path}")
                continue
            try:
                content = path.read_text(encoding="utf-8")
            except UnicodeDecodeError:
                print("Evaluation files must be UTF-8 text.")
                continue
            try:
                result = learner.evaluate_generation(sentences(content))
            except ValueError as error:
                print(f"Evaluation error: {error}")
                continue
            print(json.dumps(result, ensure_ascii=False, indent=2))
        elif line.startswith("analyze:"):
            try:
                result = learner.analyze_sentence(line[8:].strip())
            except ValueError as error:
                print(f"Error: {error}")
                continue
            print(json.dumps(result, ensure_ascii=False, indent=2))
        elif line.startswith("context:"):
            print(json.dumps(
                learner.context(line[8:].strip()),
                ensure_ascii=False,
                indent=2,
            ))
        elif line.startswith("similarity:"):
            comparison = line[11:].strip()
            first, separator, second = comparison.partition("||")
            if not separator or not first.strip() or not second.strip():
                print("Expected: similarity: SENTENCE ONE || SENTENCE TWO")
                continue
            print(json.dumps(
                learner.similarity(first.strip(), second.strip()),
                ensure_ascii=False,
                indent=2,
            ))
        elif line.startswith("learn:"):
            text = line[6:].strip()
            progress = _TerminalProgress(
                "learning",
                "Learning",
                enabled=not quiet,
            )
            try:
                result = learner.learn_text(
                    text,
                    on_progress=progress.update,
                )
            except KeyboardInterrupt:
                progress.finish()
                progress = None
                print("Learning interrupted; the active transaction was rolled back.")
                continue
            finally:
                if progress is not None:
                    progress.finish()
            print(result)
        elif line.startswith("ingest:"):
            path = Path(line[7:].strip())
            if not path.is_file():
                print(f"File not found: {path}")
                continue
            progress = _TerminalProgress(
                "learning",
                f"Ingesting {path.name}",
                enabled=not quiet,
            )
            try:
                result = learner.learn_file(
                    path,
                    on_progress=progress.update,
                )
            except UnicodeDecodeError:
                progress.finish()
                progress = None
                print("This first version accepts UTF-8 text files only.")
                continue
            except KeyboardInterrupt:
                progress.finish()
                progress = None
                print("Ingestion interrupted; the active transaction was rolled back.")
                continue
            finally:
                if progress is not None:
                    progress.finish()
            print(result)
        elif line.startswith("tokenize:"):
            print(learner.tokenize_word(line[9:].strip()))
        elif mind is not None and line.startswith("tell:"):
            print(mind.tell(line[5:].strip()).render())
        elif mind is not None and line.startswith("understand:"):
            res = mind.understand(line[11:].strip())
            for item in res["sentences"]:
                print(f"  {item['sentence']}")
                for m in item["meaning"]:
                    print(f"      = {m}")
                for r in item["rules"]:
                    print(f"      rule: {r}")
                if item["problem"]:
                    print(f"      ! not understood: {item['problem']}")
        elif mind is not None and line.startswith("describe:"):
            print(mind.describe(line[9:].strip(), variety=0.6).text)
        elif mind is not None and line.startswith("rephrase:"):
            res = mind.rephrase(line[9:].strip(), n=3, seed=random.randrange(10**6))
            for v in res["versions"]:
                print(" -", v.text)
            for sent, why in res["not_understood"]:
                print(f"  ! skipped “{sent}”: {why}")
        elif mind is not None and line.startswith("rule:"):
            print(mind.tell(line[5:].strip()).render())
        elif mind is not None and line.startswith("ask:"):
            print(mind.ask(line[4:].strip()).render(show_reasoning))
        elif mind is not None and line.startswith("forget:"):
            print(mind.forget(line[7:].strip()))
        elif mind is not None and line.startswith("brain-ingest:"):
            path = Path(line[13:].strip())
            if not path.is_file():
                print(f"File not found: {path}")
                continue
            print(mind.ingest_file(path, trust=1))
        elif mind is not None and line == "brain-corpus":
            print(mind.ingest_learned())
        elif mind is not None and line == "brain-stats":
            print(json.dumps(mind.stats(), indent=2))
        elif mind is not None and line == "explain-off":
            show_reasoning = False
            print("Reasoning steps hidden for ask:.")
        elif mind is not None and line == "explain-on":
            show_reasoning = True
            print("Reasoning steps shown.")
        elif mind is not None:
            print(mind.respond(line))
        else:
            print("Unknown command. Type one of the listed commands.")

def main():
    parser = argparse.ArgumentParser(description="LINGUA incremental language learner")
    parser.add_argument("--db", help="Optional SQLite database path")
    parser.add_argument(
        "--quiet",
        action="store_true",
        help="Disable live terminal progress displays",
    )
    parser.add_argument(
        "--json",
        action="store_true",
        help="Compatibility option: emit JSON generation results (the default)",
    )
    parser.add_argument(
        "--stream",
        action="store_true",
        help="Stream generated text to stderr; keep the complete JSON result on stdout",
    )
    parser.add_argument(
        "--offline",
        action="store_true",
        help="Do not look facts up on Wikipedia (the local corpus is still searched)",
    )
    parser.add_argument(
        "--no-starter",
        action="store_true",
        help="Do not load the starter knowledge on first run",
    )
    args = parser.parse_args()
    con = connect(args.db) if args.db else connect()
    try:
        from .brain.mind import Mind

        learner = LanguageLearner(con)
        mind = Mind(con, learner=learner, web=not args.offline)
        if not mind.has_knowledge() and not args.no_starter:
            result = mind.load_starter()
            print(f"Loaded {len(result.accepted)} starter facts.", file=sys.stderr)
        run_interactive(
            learner,
            quiet=args.quiet,
            json_output=args.json,
            stream=args.stream,
            mind=mind,
        )
    finally:
        con.close()


def _parse_generation_command(text: str) -> tuple[str, dict]:
    sections = text.split("|")
    prompt = sections[0].strip()
    options = {}
    parsers = {
        "temperature": float,
        "top_k": int,
        "top_p": float,
        "seed": int,
        "max_tokens": int,
        "max_runtime_seconds": float,
        "candidates": int,
        "debug": _parse_bool,
    }
    for section in sections[1:]:
        name, separator, value = section.strip().partition("=")
        name = name.strip()
        if not separator or name not in parsers or not value.strip():
            raise ValueError(f"invalid generation option: {section.strip()}")
        if name in options:
            raise ValueError(f"generation option repeated: {name}")
        try:
            options[name] = parsers[name](value.strip())
        except ValueError as error:
            raise ValueError(
                f"{name} must be a valid {parsers[name].__name__}"
            ) from error
    return prompt, options


def _parse_bool(value: str) -> bool:
    normalized = value.casefold()
    if normalized not in {"true", "false"}:
        raise ValueError("must be true or false")
    return normalized == "true"


def _generation_help() -> str:
    return (
        "Generation uses learned word-level n-grams (maximum order 3), with "
        "soft category priors from supported grammar candidates. It samples only "
        "observed tokens. It does not interpret instructions or guarantee meaning.\n"
        "Examples:\n"
        "  generate: The small bird\n"
        "  generate: Write a sentence about nature\n"
        "  generate: | temperature=1.0 | seed=42\n"
        "  generate: The student | temperature=0.7 | top_p=0.9\n"
        "  generate: The small bird | temperature=1.2 | top_k=10 | max_tokens=25\n"
        "  generate: The small bird | max_runtime_seconds=5\n"
        "  generate: The student | candidates=3 | seed=42\n"
        "  generate: The student | debug=true\n"
        "  predict: The small bird\n"
        "generate returns the complete structured JSON result by default. "
        "Use main.py --stream to stream sampled text to stderr while preserving "
        "the JSON result on stdout. debug=true enables streaming for that command. "
        "Use --quiet to disable live terminal progress.\n"
        "generation-profile displays timing, database-query, transition, and cache "
        "metrics for the latest run.\n"
        "predict reports observed counts, context/backoff order, and separate "
        "contextual, grammar-adjusted, and sampling probabilities.\n"
        "Options: temperature>0, top_k>=1, 0<top_p<=1, seed=<integer>, "
        "max_tokens=1..200, optional max_runtime_seconds=0.01..120 "
        "(disabled by default), candidates=1..20."
    )
