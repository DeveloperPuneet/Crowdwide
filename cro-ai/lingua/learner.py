import codecs
import hashlib
from collections import Counter
from pathlib import Path
import re
import time

from .text import words, sentences, shape
from .tokenizer import IncrementalTokenizer
from .config import DEFAULT_MERGE_LIMIT
from .analysis import LanguageAnalysis
from .generation import GenerationEngine, GenerationSettings
from .generation_evaluation import GenerationEvaluator


def _progress_reporter(callback, source, *, total_bytes=None):
    started = time.perf_counter()
    state = {
        "source": str(source),
        "total_bytes": total_bytes,
        "bytes_processed": 0,
        "total_characters": None,
        "characters_processed": 0,
        "sentences_processed": 0,
        "sentences_total": None,
        "tokens_processed": 0,
        "tokens_total": None,
        "vocabulary_updates": 0,
        "pattern_updates": 0,
        "category_observations": 0,
        "grammar_observations": 0,
        "merges": 0,
    }
    last_stage = None
    last_report = started

    def report(stage, *, force=False, **updates):
        nonlocal last_stage, last_report
        state.update(updates)
        if callback is None:
            return
        now = time.perf_counter()
        if not force and stage == last_stage and now - last_report < 0.25:
            return
        elapsed = now - started
        completed = bool(updates.get("completed", False))
        total_bytes_value = state["total_bytes"]
        processed_bytes = state["bytes_processed"]
        percent = None
        eta = None
        if completed and total_bytes_value is not None:
            percent = 100.0
        elif total_bytes_value and stage != "hashing":
            percent = min(99.9, 100.0 * processed_bytes / total_bytes_value)
            if processed_bytes:
                eta = (
                    elapsed
                    * max(0, total_bytes_value - processed_bytes)
                    / processed_bytes
                )
        tokens_processed = state["tokens_processed"]
        callback({
            **state,
            "stage": stage,
            "elapsed_seconds": elapsed,
            "tokens_per_second": (
                tokens_processed / elapsed if elapsed else 0.0
            ),
            "percent": percent,
            "estimated_remaining_seconds": eta,
            "completed": completed,
        })
        last_stage = stage
        last_report = now

    return report, state


class LanguageLearner:
    def __init__(self, con):
        self.con = con
        self.tokenizer = IncrementalTokenizer(con)
        self.analysis = LanguageAnalysis(con)
        self.generation = GenerationEngine(con, self.analysis)
        self.generation_evaluator = GenerationEvaluator(self.generation)

    def learn_text(
        self,
        text: str,
        source: str = "interactive",
        on_progress=None,
    ) -> dict:
        report, progress = _progress_reporter(on_progress, source)
        report("preparing", force=True, characters_processed=len(text))
        digest = hashlib.sha256(text.encode("utf-8")).hexdigest()
        existing = self.con.execute(
            "SELECT id FROM documents WHERE content_hash=?", (digest,)
        ).fetchone()
        if existing:
            report(
                "complete",
                force=True,
                completed=True,
                status="duplicate",
                sentences_total=0,
                tokens_total=0,
            )
            return {"status": "duplicate", "words": 0, "sentences": 0, "merges": 0}

        sents = sentences(text)
        learning_text = " ".join(sents)
        toks = words(learning_text)
        report(
            "preparing",
            force=True,
            characters_processed=len(text),
            total_characters=len(text),
            sentences_total=len(sents),
            tokens_total=len(toks),
        )
        with self.con:
            cursor = self.con.execute(
                "INSERT INTO documents(source,content_hash,char_count) VALUES(?,?,?)",
                (source, digest, len(text)),
            )
            document_id = cursor.lastrowid
            word_counts = Counter(toks)
            self.con.executemany("""
                INSERT INTO word_stats(word,count) VALUES(?,?)
                ON CONFLICT(word) DO UPDATE SET count=count+excluded.count
            """, list(word_counts.items()))
            self.con.executemany("""
                INSERT INTO vocabulary(token,frequency) VALUES(?,?)
                ON CONFLICT(token) DO UPDATE SET frequency=frequency+excluded.frequency
            """, list(word_counts.items()))
            report(
                "vocabulary",
                force=True,
                tokens_processed=len(toks),
                vocabulary_updates=len(word_counts),
            )

            pattern_counts = Counter(shape(sent) for sent in sents)
            pattern_examples = {}
            for sent in sents:
                pattern_examples.setdefault(shape(sent), sent)
            self.con.executemany("""
                INSERT INTO patterns(pattern,count,example) VALUES(?,?,?)
                ON CONFLICT(pattern) DO UPDATE SET count=count+excluded.count
            """, [
                (pattern, count, pattern_examples[pattern])
                for pattern, count in pattern_counts.items()
            ])

            report(
                "patterns",
                force=True,
                pattern_updates=len(pattern_counts),
            )

            def tokenizer_progress(event):
                details = dict(event)
                stage = details.pop("stage")
                report(stage, **details)

            merges = self.tokenizer.learn(
                learning_text,
                DEFAULT_MERGE_LIMIT,
                progress_callback=tokenizer_progress,
            )

            def analysis_progress(event):
                if "category_observations" in event:
                    progress["category_observations"] = event[
                        "category_observations"
                    ]
                if "grammar_observations" in event:
                    progress["grammar_observations"] = event[
                        "grammar_observations"
                    ]
                details = dict(event)
                stage = details.pop("stage")
                details.pop("category_observations", None)
                details.pop("grammar_observations", None)
                report(
                    stage,
                    force=True,
                    category_observations=progress["category_observations"],
                    grammar_observations=progress["grammar_observations"],
                    **details,
                )

            self.analysis.learn_document(
                document_id,
                sents,
                progress_callback=analysis_progress,
            )

            def generation_progress(event):
                details = dict(event)
                stage = details.pop("stage")
                report(stage, force=True, **details)

            self.generation.learn_document(
                sents,
                progress_callback=generation_progress,
            )

        report(
            "complete",
            force=True,
            completed=True,
            status="learned",
            sentences_processed=len(sents),
            sentences_total=len(sents),
            tokens_processed=len(toks),
            tokens_total=len(toks),
            vocabulary_updates=len(word_counts),
            pattern_updates=len(pattern_counts),
            merges=merges,
        )
        return {
            "status": "learned",
            "words": len(toks),
            "sentences": len(sents),
            "merges": merges
        }

    def learn_file(
        self,
        path: str | Path,
        batch_size: int = 500,
        on_progress=None,
        source: str | None = None,
    ) -> dict:
        path = Path(path)
        if batch_size < 1:
            raise ValueError("batch_size must be positive")
        total_bytes = path.stat().st_size
        report, progress = _progress_reporter(
            on_progress,
            path,
            total_bytes=total_bytes,
        )
        digest = hashlib.sha256()
        char_count = 0
        hashed_bytes = 0
        decoder = codecs.getincrementaldecoder("utf-8")()
        with path.open("rb") as stream:
            while True:
                chunk = stream.read(1024 * 1024)
                if not chunk:
                    break
                digest.update(chunk)
                char_count += len(decoder.decode(chunk))
                hashed_bytes += len(chunk)
                report(
                    "hashing",
                    bytes_processed=hashed_bytes,
                )
        char_count += len(decoder.decode(b"", final=True))
        content_hash = digest.hexdigest()
        existing = self.con.execute(
            "SELECT id FROM documents WHERE content_hash=?", (content_hash,)
        ).fetchone()
        if existing:
            report(
                "complete",
                force=True,
                completed=True,
                status="duplicate",
                bytes_processed=total_bytes,
                total_characters=char_count,
                characters_processed=char_count,
                sentences_total=0,
                tokens_total=0,
            )
            return {"status": "duplicate", "words": 0, "sentences": 0, "merges": 0}

        report(
            "preparing",
            force=True,
            bytes_processed=0,
            total_characters=char_count,
            characters_processed=0,
        )
        with self.con:
            cursor = self.con.execute(
                "INSERT INTO documents(source,content_hash,char_count) "
                "VALUES(?,?,?)",
                (source or str(path.resolve()), content_hash, char_count),
            )
            document_id = cursor.lastrowid

            word_total = 0
            sentence_total = 0
            merge_total = 0
            pending = ""
            sentence_offset = 0
            total_tokens = 0
            vocabulary_updates = 0
            pattern_updates = 0
            category_observations = 0
            grammar_observations = 0

            def process_batch(batch: list[str]) -> None:
                nonlocal word_total, sentence_total, merge_total, total_tokens
                nonlocal vocabulary_updates, pattern_updates
                nonlocal category_observations, grammar_observations
                if not batch:
                    return
                batch_sentence_base = sentence_total
                batch_category_base = category_observations
                batch_grammar_base = grammar_observations
                learning_text = " ".join(batch)
                toks = words(learning_text)
                word_counts = Counter(toks)
                if word_counts:
                    self.con.executemany("""
                        INSERT INTO word_stats(word,count) VALUES(?,?)
                        ON CONFLICT(word) DO UPDATE SET count=count+excluded.count
                    """, list(word_counts.items()))
                    self.con.executemany("""
                        INSERT INTO vocabulary(token,frequency) VALUES(?,?)
                        ON CONFLICT(token) DO UPDATE SET frequency=frequency+excluded.frequency
                    """, list(word_counts.items()))
                total_tokens += len(toks)
                vocabulary_updates += len(word_counts)
                report(
                    "vocabulary",
                    force=True,
                    tokens_processed=total_tokens,
                    vocabulary_updates=vocabulary_updates,
                )
                pattern_counts = Counter(shape(sent) for sent in batch)
                pattern_updates += len(pattern_counts)
                pattern_examples = {}
                for sent in batch:
                    pattern_examples.setdefault(shape(sent), sent)
                self.con.executemany("""
                    INSERT INTO patterns(pattern,count,example) VALUES(?,?,?)
                    ON CONFLICT(pattern) DO UPDATE SET count=count+excluded.count
                """, [
                    (pattern, count, pattern_examples[pattern])
                    for pattern, count in pattern_counts.items()
                ])

                report(
                    "patterns",
                    force=True,
                    pattern_updates=pattern_updates,
                )

                def tokenizer_progress(event):
                    details = dict(event)
                    stage = details.pop("stage")
                    report(stage, **details)

                merge_total += self.tokenizer.learn(
                    learning_text,
                    DEFAULT_MERGE_LIMIT,
                    progress_callback=tokenizer_progress,
                )

                def analysis_progress(event):
                    nonlocal category_observations, grammar_observations
                    if "category_observations" in event:
                        category_observations = (
                            batch_category_base
                            + event["category_observations"]
                        )
                    if "grammar_observations" in event:
                        grammar_observations = (
                            batch_grammar_base
                            + event["grammar_observations"]
                        )
                    details = dict(event)
                    stage = details.pop("stage")
                    details.pop("category_observations", None)
                    details.pop("grammar_observations", None)
                    details.pop("sentences_processed", None)
                    details.pop("sentences_total", None)
                    report(
                        stage,
                        force=True,
                        sentences_processed=batch_sentence_base
                        + event.get("sentences_processed", 0),
                        sentences_total=None,
                        category_observations=category_observations,
                        grammar_observations=grammar_observations,
                        **details,
                    )

                self.analysis.learn_document(
                    document_id,
                    batch,
                    sentence_offset=sentence_offset,
                    progress_callback=analysis_progress,
                )

                def generation_progress(event):
                    details = dict(event)
                    stage = details.pop("stage")
                    if "sentences_processed" in details:
                        details["sentences_processed"] += batch_sentence_base
                    details["sentences_total"] = None
                    report(stage, force=True, **details)

                self.generation.learn_document(
                    batch,
                    progress_callback=generation_progress,
                )
                word_total += len(toks)
                sentence_total += len(batch)
                report(
                    "batch_complete",
                    force=True,
                    sentences_processed=sentence_total,
                    tokens_processed=total_tokens,
                    merges=merge_total,
                )

            batch = []
            bytes_processed = 0
            characters_processed = 0
            decoder = codecs.getincrementaldecoder("utf-8")()
            with path.open("rb") as stream:
                while True:
                    chunk_bytes = stream.read(256 * 1024)
                    if not chunk_bytes:
                        break
                    chunk = decoder.decode(chunk_bytes)
                    bytes_processed += len(chunk_bytes)
                    characters_processed += len(chunk)
                    pending += chunk
                    boundary = max(
                        (
                            index
                            for marker in (".", "!", "?", "\n")
                            for index in (pending.rfind(marker),)
                            if index >= 0
                        ),
                        default=-1,
                    )
                    if boundary >= 0:
                        complete = pending[:boundary + 1]
                        pending = pending[boundary + 1:]
                        batch.extend(
                            sent for sent in sentences(complete) if sent
                        )
                        while len(batch) >= batch_size:
                            process_batch(batch[:batch_size])
                            sentence_offset += batch_size
                            batch = batch[batch_size:]
                    report(
                        "reading",
                        bytes_processed=bytes_processed,
                        characters_processed=characters_processed,
                        sentences_processed=sentence_total,
                        tokens_processed=total_tokens,
                    )

                tail = decoder.decode(b"", final=True)
                characters_processed += len(tail)
                pending += tail
            if pending:
                batch.extend(sent for sent in sentences(pending) if sent)
            if batch:
                process_batch(batch)
                sentence_offset += len(batch)
            report(
                "committing",
                force=True,
                bytes_processed=total_bytes,
                characters_processed=char_count,
                sentences_processed=sentence_total,
                sentences_total=sentence_total,
                tokens_processed=total_tokens,
                tokens_total=total_tokens,
            )

        report(
            "complete",
            force=True,
            completed=True,
            status="learned",
            bytes_processed=total_bytes,
            characters_processed=char_count,
            total_characters=char_count,
            sentences_processed=sentence_total,
            sentences_total=sentence_total,
            tokens_processed=total_tokens,
            tokens_total=total_tokens,
            vocabulary_updates=vocabulary_updates,
            pattern_updates=pattern_updates,
            category_observations=category_observations,
            grammar_observations=grammar_observations,
            merges=merge_total,
        )
        return {
            "status": "learned",
            "words": word_total,
            "sentences": sentence_total,
            "merges": merge_total,
        }

    def stats(self) -> dict:
        q = lambda sql: self.con.execute(sql).fetchone()[0]
        return {
            "documents": q("SELECT COUNT(*) FROM documents"),
            "vocabulary": q("SELECT COUNT(*) FROM vocabulary"),
            "learned_pairs": q("SELECT COUNT(*) FROM merges"),
            "patterns": q("SELECT COUNT(*) FROM patterns"),
            "sentences": q("SELECT COALESCE(SUM(count),0) FROM patterns"),
            "word_occurrences": q("SELECT COALESCE(SUM(count),0) FROM word_stats"),
            "category_hypotheses": q("SELECT COUNT(*) FROM category_hypotheses"),
            "category_evidence": q("SELECT COUNT(*) FROM category_evidence"),
            "grammar_candidates": q(
                "SELECT COUNT(*) FROM grammar_candidates WHERE support_count>=2"
            ),
            "context_observations": q("SELECT COUNT(*) FROM context_observations"),
            "sentence_analyses": q("SELECT COUNT(*) FROM sentence_analysis_history"),
            "similarity_comparisons": q("SELECT COUNT(*) FROM similarity_history"),
            "learning_events": q("SELECT COUNT(*) FROM learning_events"),
        }

    def show_patterns(self, limit=20):
        return self.con.execute(
            "SELECT pattern,count,example FROM patterns ORDER BY count DESC LIMIT ?",
            (limit,)
        ).fetchall()

    def show_words(self, limit=30):
        return self.con.execute(
            "SELECT word,count FROM word_stats ORDER BY count DESC LIMIT ?",
            (limit,)
        ).fetchall()

    def tokenize_word(self, word):
        return self.tokenizer.tokenize(word)

    def analyze_sentence(self, sentence: str) -> dict:
        return self.analysis.analyze_sentence(sentence)

    def categories(self, limit=30) -> list[dict]:
        return self.analysis.categories(limit)

    def evaluate_categories(self, examples: list[dict]) -> dict:
        return self.analysis.evaluate_categories(examples)

    def grammar(self, limit=20) -> list[dict]:
        return self.analysis.grammar(limit)

    def context(self, word: str, limit=12) -> dict:
        return self.analysis.context(word, limit)

    def similarity(self, sentence_one: str, sentence_two: str) -> dict:
        return self.analysis.similarity(sentence_one, sentence_two)

    def predict_next(self, prompt: str = "", **options) -> dict:
        return self.generation.predict_next(prompt, **options)

    def generate(self, prompt: str = "", **options) -> dict:
        on_token = options.pop("on_token", None)
        on_progress = options.pop("on_progress", None)
        cancel_event = options.pop("cancel_event", None)
        return self.generation.generate(
            prompt,
            GenerationSettings(**options),
            on_token=on_token,
            on_progress=on_progress,
            cancel_event=cancel_event,
        )

    def generation_settings(self) -> dict:
        return {
            "defaults": GenerationSettings().as_dict(),
            "temperature_examples": [0.1, 0.5, 0.8, 1.0, 1.5, 2.0],
            "controls": {
                "top_k": "Keep only the K highest-probability next tokens.",
                "top_p": "Keep the smallest probability-ranked set reaching p.",
                "seed": "Reproduce sampling choices for identical model state and settings.",
                "max_tokens": "Maximum generated continuation tokens (1-200).",
                "max_runtime_seconds": (
                    "Optional safety timeout per run (0.01-120 seconds); disabled by default."
                ),
                "candidates": "Number of distinct outputs requested (1-20).",
            },
        }

    def generation_stats(self) -> dict:
        return self.generation.stats()

    def generation_profile(self) -> dict | None:
        return self.generation.generation_profile()

    def evaluate_generation(self, heldout_sentences: list[str], **options) -> dict:
        return self.generation_evaluator.evaluate(heldout_sentences, **options)
