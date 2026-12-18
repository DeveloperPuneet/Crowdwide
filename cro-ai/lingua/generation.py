import heapq
import json
import math
import random
import sqlite3
import time
from collections import Counter, OrderedDict
from collections.abc import Callable
from dataclasses import asdict, dataclass

from .text import WORD_RE, tokens
from .english_grammar import candidate_grammar_multiplier_for_previous
from .linguistic_knowledge import (
    candidate_grammar_multiplier_for_subject,
    generation_subject_context,
)
from .sentence_completion import allowed_next_tokens, assessment_from_tokens


START_TOKEN = "<s>"
END_TOKEN = "</s>"
MAX_NGRAM_ORDER = 3
FINAL_PUNCTUATION = {".", "?", "!"}
PUNCTUATION = {".", "?", "!", ",", ";", ":"}
# Lower-order evidence smooths sparse contexts without overruling observed continuations.
BACKOFF_STRENGTH = {2: 0.25, 3: 1.5}
MAX_RUNTIME_SECONDS = 120.0
CONTEXT_CACHE_SIZE = 256
CONTEXT_CACHE_MAX_TRANSITIONS = 50_000
CATEGORY_CACHE_SIZE = 16_384
CATEGORY_LOOKUP_BATCH_SIZE = 900
SUCCESSOR_CACHE_SIZE = 128
CONTEXTUAL_CATEGORY_CACHE_SIZE = 8_192
GRAMMAR_PRIOR_CACHE_SIZE = 512
DISTRIBUTION_CACHE_SIZE = 8
DISTRIBUTION_CACHE_MAX_CANDIDATES = 2048
MAX_CONTEXTUAL_GRAMMAR_CANDIDATES = 2048
CONTEXTUAL_GRAMMAR_PROBABILITY_MASS = 0.99
GRAMMAR_TAGS = {
    "DET": "DETERMINER",
    "AUX": "AUXILIARY",
    "ADJ": "ADJECTIVE",
    "ADV": "ADVERB",
    "PREP": "PREPOSITION",
    "CONJ": "CONJUNCTION",
    "PRON": "PRONOUN",
    "NOUN": "NOUN",
    "VERB": "VERB",
    "NEG": "NEGATION",
}


class _GenerationDeadlineReached(Exception):
    pass


class _GenerationCancelled(Exception):
    pass


@dataclass(frozen=True)
class GenerationSettings:
    temperature: float = 1.0
    top_k: int | None = None
    top_p: float | None = None
    seed: int | None = None
    max_tokens: int = 30
    candidates: int = 1
    max_runtime_seconds: float | None = None

    def __post_init__(self):
        if (
            isinstance(self.temperature, bool)
            or not isinstance(self.temperature, (int, float))
            or not math.isfinite(self.temperature)
            or self.temperature <= 0
        ):
            raise ValueError("temperature must be a finite number greater than zero")
        if self.top_k is not None and (
            isinstance(self.top_k, bool)
            or not isinstance(self.top_k, int)
            or self.top_k < 1
        ):
            raise ValueError("top_k must be a positive integer")
        if self.top_p is not None and (
            isinstance(self.top_p, bool)
            or not isinstance(self.top_p, (int, float))
            or not math.isfinite(self.top_p)
            or not 0 < self.top_p <= 1
        ):
            raise ValueError("top_p must be greater than zero and at most one")
        if (
            isinstance(self.max_tokens, bool)
            or not isinstance(self.max_tokens, int)
            or not 1 <= self.max_tokens <= 200
        ):
            raise ValueError("max_tokens must be between 1 and 200")
        if self.max_runtime_seconds is not None and (
            isinstance(self.max_runtime_seconds, bool)
            or not isinstance(self.max_runtime_seconds, (int, float))
            or not math.isfinite(self.max_runtime_seconds)
            or not 0.01 <= self.max_runtime_seconds <= MAX_RUNTIME_SECONDS
        ):
            raise ValueError(
                "max_runtime_seconds must be between 0.01 and 120 seconds"
            )
        if (
            isinstance(self.candidates, bool)
            or not isinstance(self.candidates, int)
            or not 1 <= self.candidates <= 20
        ):
            raise ValueError("candidates must be between 1 and 20")
        if self.seed is not None and (
            isinstance(self.seed, bool) or not isinstance(self.seed, int)
        ):
            raise ValueError("seed must be an integer")

    def as_dict(self) -> dict:
        return asdict(self)


def sampling_probabilities(
    counts: dict[str, float],
    temperature: float = 1.0,
    top_k: int | None = None,
    top_p: float | None = None,
    sort_candidates: bool = True,
    deadline: float | None = None,
) -> list[dict]:
    """Apply temperature and sampling filters to positive candidate weights."""
    if (
        isinstance(temperature, bool)
        or not isinstance(temperature, (int, float))
        or not math.isfinite(temperature)
        or temperature <= 0
    ):
        raise ValueError("temperature must be a finite number greater than zero")
    if top_k is not None and (
        isinstance(top_k, bool)
        or not isinstance(top_k, int)
        or top_k < 1
    ):
        raise ValueError("top_k must be a positive integer")
    if top_p is not None and (
        isinstance(top_p, bool)
        or not isinstance(top_p, (int, float))
        or not math.isfinite(top_p)
        or not 0 < top_p <= 1
    ):
        raise ValueError("top_p must be greater than zero and at most one")

    def check_deadline() -> None:
        if deadline is not None and time.perf_counter() >= deadline:
            raise _GenerationDeadlineReached

    check_deadline()
    positive = []
    largest_positive = 0.0
    for index, (token, count) in enumerate(counts.items()):
        if index % 256 == 0:
            check_deadline()
        count = float(count)
        if math.isfinite(count) and count > 0:
            positive.append((token, count))
            largest_positive = max(largest_positive, count)
    if not positive:
        return []

    sort_steps = 0

    def rank(item):
        nonlocal sort_steps
        if sort_steps % 256 == 0:
            check_deadline()
        sort_steps += 1
        return -item[1], item[0]

    def sort_with_deadline(items, key):
        if deadline is None or len(items) <= 4096:
            items.sort(key=key)
            return items
        chunks = [
            items[start:start + 256]
            for start in range(0, len(items), 256)
        ]
        items.clear()
        for chunk in chunks:
            chunk.sort(key=key)

        def checked_chunk(chunk):
            for index, item in enumerate(chunk):
                if index % 256 == 0:
                    check_deadline()
                yield item

        items.extend(heapq.merge(
            *(checked_chunk(chunk) for chunk in chunks),
            key=key,
        ))
        return items

    if top_k is not None:
        def checked_items():
            for index, item in enumerate(positive):
                if index % 256 == 0:
                    check_deadline()
                yield item

        positive = heapq.nsmallest(
            top_k,
            checked_items(),
            key=rank,
        )
    elif sort_candidates or (top_p is not None and top_p < 1):
        positive = sort_with_deadline(positive, rank)

    if temperature == 1 and largest_positive <= 1:
        weights = [(token, count, count) for token, count in positive]
    else:
        log_counts = []
        largest_log_count = float("-inf")
        for index, (token, count) in enumerate(positive):
            if index % 256 == 0:
                check_deadline()
            log_count = math.log(count)
            log_counts.append((token, log_count, count))
            largest_log_count = max(largest_log_count, log_count)

        weights = []
        for index, (token, log_count, count) in enumerate(log_counts):
            if index % 256 == 0:
                check_deadline()
            weight = math.exp((log_count - largest_log_count) / temperature)
            if weight > 0:
                weights.append((token, weight, count))
    total = 0.0
    for index, (_, weight, _) in enumerate(weights):
        if index % 256 == 0:
            check_deadline()
        total += weight
    distribution = []
    for index, (token, weight, count) in enumerate(weights):
        if index % 256 == 0:
            check_deadline()
        distribution.append({
            "token": token,
            "count": count,
            "probability": weight / total,
        })
    needs_sorted_distribution = sort_candidates or (
        top_p is not None and top_p < 1
    )
    if needs_sorted_distribution:
        needs_probability_sort = top_p is not None and top_p < 1
        for index in range(1, len(distribution)):
            if index % 256 == 0:
                check_deadline()
            previous = distribution[index - 1]
            current = distribution[index]
            if (
                current["probability"] > previous["probability"]
                or (
                    current["probability"] == previous["probability"]
                    and current["token"] < previous["token"]
                )
            ):
                needs_probability_sort = True
                break
        if needs_probability_sort:
            probability_sort_steps = 0

            def probability_rank(item):
                nonlocal probability_sort_steps
                if probability_sort_steps % 256 == 0:
                    check_deadline()
                probability_sort_steps += 1
                return -item["probability"], item["token"]

            distribution = sort_with_deadline(distribution, probability_rank)

    if top_p is not None and top_p < 1:
        retained = []
        cumulative = 0.0
        for index, candidate in enumerate(distribution):
            if index % 256 == 0:
                check_deadline()
            retained.append(candidate)
            cumulative += candidate["probability"]
            if cumulative >= top_p:
                break
        distribution = retained

    retained_total = 0.0
    for index, candidate in enumerate(distribution):
        if index % 256 == 0:
            check_deadline()
        retained_total += candidate["probability"]
    for index, candidate in enumerate(distribution):
        if index % 256 == 0:
            check_deadline()
        candidate["probability"] /= retained_total
    return distribution


class GenerationEngine:
    """Incremental word-level n-gram generation over learned sentence evidence."""

    def __init__(self, con, analysis=None):
        self.con = con
        self.analysis = analysis
        self._grammar_rows_cache = None
        self._context_cache = OrderedDict()
        self._context_cache_transitions = 0
        self._category_cache = OrderedDict()
        self._successor_cache = OrderedDict()
        self._contextual_category_cache = OrderedDict()
        self._grammar_prior_cache = OrderedDict()
        self._distribution_cache = OrderedDict()
        self._distribution_cache_candidates = 0
        self._active_profile = None
        self._last_profile = None
        self._active_deadline = None
        self._active_cancel_event = None
        self._progress_callback = None

    def learn_document(
        self,
        sentences: list[str],
        progress_callback: Callable[[dict], None] | None = None,
    ) -> int:
        self._clear_caches()
        counts = Counter()
        for sentence_index, sentence in enumerate(sentences, start=1):
            sentence_tokens = self._sentence_tokens(sentence)
            if not sentence_tokens:
                continue
            sequence = [START_TOKEN, START_TOKEN, *sentence_tokens, END_TOKEN]
            for index in range(2, len(sequence)):
                next_token = sequence[index]
                for order in range(1, MAX_NGRAM_ORDER + 1):
                    context_size = order - 1
                    context = sequence[max(0, index - context_size):index]
                    if len(context) < context_size:
                        context = [START_TOKEN] * (context_size - len(context)) + context
                    context_json = json.dumps(
                        context, ensure_ascii=False, separators=(",", ":")
                    )
                    counts[(order, context_json, next_token)] += 1
            if progress_callback and (
                sentence_index % 50 == 0 or sentence_index == len(sentences)
            ):
                progress_callback({
                    "stage": "ngram_counting",
                    "sentences_processed": sentence_index,
                    "sentences_total": len(sentences),
                })
        if counts:
            if progress_callback:
                progress_callback({
                    "stage": "ngram_persistence",
                    "ngram_rows": len(counts),
                })
            self.con.executemany(
                "INSERT INTO generation_counts"
                "(ngram_order,context_json,next_token,count) VALUES(?,?,?,?) "
                "ON CONFLICT(ngram_order,context_json,next_token) "
                "DO UPDATE SET count=count+excluded.count",
                [
                    (order, context, token, count)
                    for (order, context, token), count in counts.items()
                ],
            )
        if progress_callback:
            progress_callback({
                "stage": "ngram_persistence",
                "sentences_processed": len(sentences),
                "sentences_total": len(sentences),
                "ngram_rows": len(counts),
            })
        return sum(
            count
            for (order, _, _), count in counts.items()
            if order == 1
        )

    def _clear_caches(self) -> None:
        self._grammar_rows_cache = None
        self._context_cache.clear()
        self._context_cache_transitions = 0
        self._category_cache.clear()
        self._successor_cache.clear()
        self._contextual_category_cache.clear()
        self._grammar_prior_cache.clear()
        self._distribution_cache.clear()
        self._distribution_cache_candidates = 0

    def _execute(self, sql: str, parameters=()):
        if self._active_profile is not None:
            self._active_profile["database_queries"] += 1
        return self.con.execute(sql, parameters)

    def _record_prediction_attempt(
        self,
        duration_ms: float,
        *,
        completed: bool,
    ) -> None:
        profile = self._active_profile
        if profile is not None:
            if profile["first_prediction_duration_ms"] is None:
                profile["first_prediction_duration_ms"] = duration_ms
                profile["first_prediction_completed"] = completed
            profile["last_prediction_duration_ms"] = duration_ms
            profile["last_prediction_completed"] = completed
            profile["prediction_attempt_duration_total_ms"] += duration_ms

    def _cache_name(self, cache: OrderedDict) -> str:
        if cache is self._context_cache:
            return "context_counts"
        if cache is self._category_cache:
            return "category_hypotheses"
        if cache is self._successor_cache:
            return "successor_category_support"
        if cache is self._distribution_cache:
            return "sampling_distributions"
        if cache is self._contextual_category_cache:
            return "contextual_category_evidence"
        if cache is self._grammar_prior_cache:
            return "grammar_category_priors"
        return "other"

    def _report_progress(self, stage: str, **details) -> None:
        if self._progress_callback is None:
            return
        now = time.perf_counter()
        profile = self._active_profile or {}
        deadline = self._active_deadline
        event = {
            "stage": stage,
            "generated_token_count": profile.get("current_output_token_count", 0),
            "max_tokens": profile.get("max_tokens"),
            "elapsed_seconds": (
                now - profile["started_at"]
                if profile.get("started_at") is not None
                else 0.0
            ),
            "runtime_remaining_seconds": (
                max(0.0, deadline - now) if deadline is not None else None
            ),
        }
        event.update(details)
        self._progress_callback(event)

    def _record_cache(self, hit: bool, cache_name: str = "other") -> None:
        if self._active_profile is not None:
            key = "cache_hits" if hit else "cache_misses"
            self._active_profile[key] += 1
            stats = self._active_profile["cache_stats"].setdefault(
                cache_name,
                {"hits": 0, "misses": 0},
            )
            stats["hits" if hit else "misses"] += 1

    def _record_cache_eviction(self, cache_name: str) -> None:
        if self._active_profile is not None:
            evictions = self._active_profile["cache_evictions"]
            evictions[cache_name] = evictions.get(cache_name, 0) + 1

    def _check_deadline(self, deadline: float | None = None) -> None:
        if (
            self._active_cancel_event is not None
            and self._active_cancel_event.is_set()
        ):
            raise _GenerationCancelled
        deadline = self._active_deadline if deadline is None else deadline
        if deadline is not None and time.perf_counter() >= deadline:
            raise _GenerationDeadlineReached

    def _cache_get(self, cache: OrderedDict, key):
        try:
            value = cache[key]
        except KeyError:
            self._record_cache(False, self._cache_name(cache))
            return None
        cache.move_to_end(key)
        self._record_cache(True, self._cache_name(cache))
        return value

    def _cache_put(
        self,
        cache: OrderedDict,
        key,
        value,
        limit: int,
    ) -> None:
        cache[key] = value
        cache.move_to_end(key)
        if len(cache) > limit:
            cache.popitem(last=False)
            self._record_cache_eviction(self._cache_name(cache))

    def _context_cache_put(self, key, value) -> None:
        counts_by_order, _ = value
        transition_count = sum(
            len(order_counts) for order_counts in counts_by_order.values()
        )
        if transition_count > CONTEXT_CACHE_MAX_TRANSITIONS:
            return
        previous = self._context_cache.pop(key, None)
        if previous is not None:
            self._context_cache_transitions -= sum(
                len(order_counts) for order_counts in previous[0].values()
            )
        self._context_cache[key] = value
        self._context_cache_transitions += transition_count
        while (
            len(self._context_cache) > CONTEXT_CACHE_SIZE
            or self._context_cache_transitions > CONTEXT_CACHE_MAX_TRANSITIONS
        ):
            _, evicted = self._context_cache.popitem(last=False)
            self._context_cache_transitions -= sum(
                len(order_counts) for order_counts in evicted[0].values()
            )
            self._record_cache_eviction("context_counts")

    def _distribution_cache_put(self, key, value) -> None:
        candidate_count = len(value["candidates"])
        if candidate_count > DISTRIBUTION_CACHE_MAX_CANDIDATES:
            return
        while self._distribution_cache and (
            len(self._distribution_cache) >= DISTRIBUTION_CACHE_SIZE
            or self._distribution_cache_candidates + candidate_count
            > DISTRIBUTION_CACHE_MAX_CANDIDATES
        ):
            _, evicted = self._distribution_cache.popitem(last=False)
            self._distribution_cache_candidates -= len(evicted["candidates"])
            self._record_cache_eviction("sampling_distributions")
        self._distribution_cache[key] = value
        self._distribution_cache_candidates += candidate_count

    def generation_profile(self) -> dict | None:
        if self._last_profile is None:
            return None
        return {
            **self._last_profile,
            "output_termination_reasons": list(
                self._last_profile["output_termination_reasons"]
            ),
            "context_level_counts": dict(
                self._last_profile["context_level_counts"]
            ),
            "cache_stats": {
                name: dict(stats)
                for name, stats in self._last_profile["cache_stats"].items()
            },
            "cache_evictions": dict(self._last_profile["cache_evictions"]),
            "cache_sizes": dict(self._last_profile["cache_sizes"]),
            "cache_capacities": dict(self._last_profile["cache_capacities"]),
        }

    def predict_next(
        self,
        prompt: str = "",
        temperature: float = 1.0,
        top_k: int | None = None,
        top_p: float | None = None,
        limit: int = 8,
    ) -> dict:
        if isinstance(limit, bool) or not isinstance(limit, int) or limit < 1:
            raise ValueError("limit must be a positive integer")
        settings = GenerationSettings(
            temperature=temperature,
            top_k=top_k,
            top_p=top_p,
        )
        prompt_tokens = tokens(prompt)
        history = [START_TOKEN, START_TOKEN, *prompt_tokens]
        prediction = self._prediction_distribution(
            history,
            temperature=settings.temperature,
            top_k=settings.top_k,
            top_p=settings.top_p,
        )
        selected = prediction["candidates"][:limit]
        candidates = [
            {
                "token": self._display_token(item["token"]),
                "count": item["raw_observed_count"],
                "raw_observed_count": item["raw_observed_count"],
                "observed_counts_by_order": item["observed_counts_by_order"],
                "contextual_probability": item["contextual_probability"],
                "grammar_adjusted_probability": item[
                    "grammar_adjusted_probability"
                ],
                "final_sampling_probability": item["final_sampling_probability"],
                "sampling_weight": item["sampling_weight"],
                "probability": item["final_sampling_probability"],
                "contextual_source": item["contextual_source"],
                "evidence_orders": item["evidence_orders"],
                "grammar_influence": item["grammar_influence"],
            }
            for item in selected
        ]
        context_order = prediction["context_order"]
        if context_order == 1 and prompt_tokens:
            message = (
                "No matching trigram or bigram context; candidates use corpus-level "
                "unigram backoff and are not context-specific recommendations."
            )
        elif context_order == 2:
            message = (
                "No matching trigram context; bigram evidence is combined with "
                "unigram smoothing."
            )
        elif context_order == 3:
            message = (
                "Trigram context found; shorter contexts contribute smoothing."
            )
        elif not candidates:
            message = "No learned token transitions are available."
        else:
            message = "No matching context evidence; only corpus-level evidence is available."
        return {
            "prompt": prompt,
            "settings": {
                "temperature": settings.temperature,
                "top_k": settings.top_k,
                "top_p": settings.top_p,
            },
            "candidates": candidates,
            "returned_probability_mass": sum(
                item["final_sampling_probability"] for item in selected
            ),
            "context_order": context_order,
            "context_order_used": context_order,
            "context_orders_used": prediction["context_orders_used"],
            "context": [
                self._display_token(token) for token in prediction["context"]
            ],
            "backoff_status": prediction["backoff_status"],
            "used_unigram_backoff": context_order == 1 and bool(prompt_tokens),
            "grammar_guidance": prediction["grammar_guidance"],
            "grammar_guidance_strength": prediction["grammar_guidance_strength"],
            "grammar_influence_applied": prediction["grammar_influence_applied"],
            "category_probability_scope": (
                "normalized over observed/contextual hypotheses; not probability "
                "of truth"
            ),
            "message": message,
        }

    def generate(
        self,
        prompt: str = "",
        settings: GenerationSettings | None = None,
        *,
        on_token: Callable[[dict], None] | None = None,
        on_progress: Callable[[dict], None] | None = None,
        cancel_event=None,
    ) -> dict:
        settings = settings or GenerationSettings()
        rng = random.Random(settings.seed)
        start_time = time.perf_counter()
        deadline = (
            start_time + settings.max_runtime_seconds
            if settings.max_runtime_seconds is not None
            else None
        )
        prompt_tokens = tokens(prompt)
        profile = {
            "prompt": prompt,
            "started_at": start_time,
            "first_prediction_duration_ms": None,
            "first_prediction_completed": None,
            "last_prediction_duration_ms": None,
            "last_prediction_completed": None,
            "prediction_attempt_duration_total_ms": 0.0,
            "prediction_attempt_count": 0,
            "successful_prediction_count": 0,
            "max_tokens": settings.max_tokens,
            "current_output_token_count": 0,
            "generated_token_count": 0,
            "database_queries": 0,
            "candidate_transitions_examined": 0,
            "requested_candidates": settings.candidates,
            "cache_hits": 0,
            "cache_misses": 0,
            "cache_stats": {},
            "cache_evictions": {},
            "cache_sizes": {},
            "cache_capacities": {},
            "prediction_count": 0,
            "unigram_backoff_token_count": 0,
            "context_level_counts": {},
            "candidate_retrieval_ms": 0.0,
            "probability_calculation_ms": 0.0,
            "contextual_grammar_candidate_count": 0,
            "contextual_grammar_skipped_candidate_count": 0,
            "contextual_grammar_probability_mass": 0.0,
            "contextual_grammar_scoring_calls": 0,
            "sampling_ms": 0.0,
            "total_ms": 0.0,
            "termination_reason": "candidate_count_reached",
            "output_termination_reasons": [],
        }
        outputs = []
        seen_outputs = set()
        attempts = 0
        max_attempts = settings.candidates * 8
        termination_reason = "candidate_count_reached"
        self._active_profile = profile
        self._active_deadline = deadline
        self._active_cancel_event = cancel_event
        self._progress_callback = on_progress
        self.con.set_progress_handler(
            lambda: int(
                (
                    deadline is not None
                    and time.perf_counter() >= deadline
                )
                or (
                    cancel_event is not None
                    and cancel_event.is_set()
                )
            ),
            1000,
        )
        try:
            while len(outputs) < settings.candidates and attempts < max_attempts:
                if deadline is not None and time.perf_counter() >= deadline:
                    termination_reason = "max_runtime"
                    break
                attempts += 1
                generated, output_reason = self._generate_once(
                    prompt,
                    prompt_tokens,
                    settings,
                    rng,
                    deadline,
                    on_token,
                )
                if generated is None:
                    termination_reason = output_reason
                    if output_reason in {
                        "max_runtime",
                        "interrupted",
                    }:
                        break
                    if output_reason == "no_evidence":
                        break
                    continue
                output_key = tuple(tokens(generated["text"]))
                if output_key in seen_outputs:
                    continue
                seen_outputs.add(output_key)
                outputs.append(generated)
                profile["output_termination_reasons"].append(output_reason)
                if output_reason in {
                    "max_runtime",
                    "interrupted",
                }:
                    termination_reason = output_reason
                    break
                if len(outputs) == settings.candidates:
                    termination_reason = "candidate_count_reached"

            if (
                len(outputs) < settings.candidates
                and attempts >= max_attempts
                and termination_reason == "candidate_count_reached"
            ):
                termination_reason = "distinct_candidate_limit"
        except sqlite3.OperationalError as error:
            if (
                (
                    deadline is not None
                    and time.perf_counter() >= deadline
                    or cancel_event is not None and cancel_event.is_set()
                )
                and "interrupt" in str(error).casefold()
            ):
                termination_reason = (
                    "interrupted"
                    if cancel_event is not None and cancel_event.is_set()
                    else "max_runtime"
                )
            else:
                self._active_profile = None
                self._progress_callback = None
                raise
        except _GenerationCancelled:
            termination_reason = "interrupted"
        except KeyboardInterrupt:
            termination_reason = "interrupted"
        except Exception:
            self._active_profile = None
            self._progress_callback = None
            raise
        finally:
            self.con.set_progress_handler(None, 0)
            self._active_deadline = None
            self._active_cancel_event = None

        if termination_reason == "max_runtime":
            status = "timed_out" if not outputs else "partial"
            no_attempt = (
                " No prediction was attempted."
                if profile["prediction_attempt_count"] == 0
                else ""
            )
            timeout_description = (
                f"{settings.max_runtime_seconds:g}-second"
                if settings.max_runtime_seconds is not None
                else "configured"
            )
            last_duration = profile["last_prediction_duration_ms"]
            last_duration_text = (
                f"{last_duration:.1f} ms"
                if last_duration is not None
                else "unavailable"
            )
            message = (
                f"Generation reached its {timeout_description} safety timeout "
                f"after {(time.perf_counter() - start_time) * 1000:.1f} ms; "
                f"{profile['prediction_attempt_count']} prediction attempt(s), "
                f"{profile['successful_prediction_count']} successful; "
                f"last measured prediction attempt {last_duration_text}. "
                f"Any returned outputs may be incomplete.{no_attempt}"
            )
        elif termination_reason == "interrupted":
            status = "interrupted" if not outputs else "partial"
            message = "Generation was interrupted; any returned outputs may be incomplete."
        elif outputs:
            all_complete = all(item["completed"] for item in outputs)
            status = (
                "generated"
                if len(outputs) == settings.candidates and all_complete
                else "partial"
            )
            if not all_complete:
                message = (
                    "One or more outputs stopped without a learned sentence "
                    "boundary; inspect each output's termination_reason."
                )
            elif status == "partial":
                message = (
                    f"Only {len(outputs)} distinct candidate(s) had enough learned "
                    "evidence; fewer than requested were returned."
                )
            elif all(item["used_unigram_backoff"] for item in outputs):
                message = (
                    "Every output used unigram backoff for at least one token; "
                    "per-token diagnostics show where fallback occurred."
                )
            else:
                message = None
        else:
            status = "insufficient_evidence"
            has_model = self._execute(
                "SELECT 1 FROM generation_counts WHERE ngram_order>=1 LIMIT 1"
            ).fetchone()
            message = (
                "The learned model has no usable continuation for this prompt."
                if has_model
                else "The model has no learned text yet; ingest a corpus first."
            )

        elapsed_ms = (time.perf_counter() - start_time) * 1000
        profile["generated_token_count"] = sum(
            item["token_count"] for item in outputs
        )
        profile["termination_reason"] = termination_reason
        profile["total_ms"] = elapsed_ms
        profile["runtime_remaining_ms"] = (
            max(0.0, (deadline - time.perf_counter()) * 1000)
            if deadline is not None
            else None
        )
        profile["tokens_per_second"] = (
            profile["generated_token_count"] * 1000 / elapsed_ms
            if elapsed_ms
            else 0.0
        )
        profile["completion_status"] = status
        profile["completed_output_count"] = sum(
            item["completed"] for item in outputs
        )
        profile["cache_sizes"] = {
            "context_counts": len(self._context_cache),
            "category_hypotheses": len(self._category_cache),
            "successor_category_support": len(self._successor_cache),
            "sampling_distributions": len(self._distribution_cache),
            "contextual_category_evidence": len(
                self._contextual_category_cache
            ),
            "grammar_category_priors": len(self._grammar_prior_cache),
        }
        profile["cache_capacities"] = {
            "context_counts": CONTEXT_CACHE_SIZE,
            "category_hypotheses": CATEGORY_CACHE_SIZE,
            "successor_category_support": SUCCESSOR_CACHE_SIZE,
            "sampling_distributions": DISTRIBUTION_CACHE_SIZE,
            "contextual_category_evidence": CONTEXTUAL_CATEGORY_CACHE_SIZE,
            "grammar_category_priors": GRAMMAR_PRIOR_CACHE_SIZE,
        }
        self._report_progress(
            "finalization",
            context_order=None,
            detail="Recording generation result",
        )
        self._active_profile = profile
        try:
            with self.con:
                self._execute(
                    "INSERT INTO generation_history"
                    "(prompt_token_count,output_count,generated_token_count,options_json,"
                    "seed,status,duration_ms) VALUES(?,?,?,?,?,?,?)",
                    (
                        len(prompt_tokens),
                        len(outputs),
                        profile["generated_token_count"],
                        json.dumps(settings.as_dict(), sort_keys=True),
                        settings.seed,
                        status,
                        elapsed_ms,
                    ),
                )
        finally:
            self._active_profile = None
        profile.pop("started_at", None)
        profile.pop("current_output_token_count", None)
        try:
            self._report_progress(
                "complete",
                generated_token_count=profile["generated_token_count"],
                max_tokens=settings.max_tokens,
                elapsed_seconds=elapsed_ms / 1000,
                runtime_remaining_seconds=(
                    max(0.0, deadline - time.perf_counter())
                    if deadline is not None
                    else None
                ),
                detail=termination_reason,
            )
        finally:
            self._progress_callback = None
        self._last_profile = {
            **profile,
            "output_termination_reasons": list(
                profile["output_termination_reasons"]
            ),
            "context_level_counts": dict(profile["context_level_counts"]),
            "cache_stats": {
                name: dict(stats)
                for name, stats in profile["cache_stats"].items()
            },
            "cache_evictions": dict(profile["cache_evictions"]),
            "cache_sizes": dict(profile["cache_sizes"]),
            "cache_capacities": dict(profile["cache_capacities"]),
        }
        result = {
            "status": status,
            "prompt": prompt,
            "settings": settings.as_dict(),
            "outputs": outputs,
            "message": message,
            "duration_ms": elapsed_ms,
            "interpretation": (
                "Outputs are sampled from learned token sequences and grammar hypotheses; "
                "they are not guaranteed grammatical or meaningful. A final period "
                "may be added as formatting when a complete clause has no observed "
                "sentence boundary."
            ),
        }
        result["generation_profile"] = {
            **profile,
            "output_termination_reasons": list(
                profile["output_termination_reasons"]
            ),
            "context_level_counts": dict(profile["context_level_counts"]),
            "cache_stats": {
                name: dict(stats)
                for name, stats in profile["cache_stats"].items()
            },
            "cache_evictions": dict(profile["cache_evictions"]),
            "cache_sizes": dict(profile["cache_sizes"]),
            "cache_capacities": dict(profile["cache_capacities"]),
        }
        return result

    def stats(self) -> dict:
        onegram = self._execute(
            "SELECT COALESCE(SUM(count),0) AS occurrences,"
            "COUNT(DISTINCT next_token) AS vocabulary FROM generation_counts "
            "WHERE ngram_order=1 AND next_token<>?",
            (END_TOKEN,),
        ).fetchone()
        total = self._execute(
            "SELECT COUNT(*) AS ngrams,COALESCE(SUM(count),0) AS transitions "
            "FROM generation_counts"
        ).fetchone()
        histories = self._execute(
            "SELECT COUNT(*) AS runs,COALESCE(SUM(output_count),0) AS outputs,"
            "COALESCE(SUM(generated_token_count),0) AS generated_tokens "
            "FROM generation_history"
        ).fetchone()
        evaluations = self._execute(
            "SELECT COUNT(*) FROM generation_evaluation_history"
        ).fetchone()[0]
        return {
            "ngram_order": MAX_NGRAM_ORDER,
            "distinct_ngram_rows": total["ngrams"],
            "observed_transition_count": total["transitions"],
            "training_token_occurrences": onegram["occurrences"],
            "generation_vocabulary": onegram["vocabulary"],
            "generation_runs": histories["runs"],
            "generated_candidates": histories["outputs"],
            "generated_tokens": histories["generated_tokens"],
            "evaluations": evaluations,
            "settings": GenerationSettings().as_dict(),
        }

    def evaluate_grammar_compatibility(self, sentence: str) -> bool:
        if self.analysis is None or not sentence.strip():
            return False
        analysis = self.analysis._analyze(sentence, persist=False)
        pattern = self.analysis._grammar_signature(analysis["tokens"])
        row = self.con.execute(
            "SELECT 1 FROM grammar_candidates "
            "WHERE pattern=? AND support_count>=2",
            (pattern,),
        ).fetchone()
        return row is not None

    def _generate_once(
        self,
        prompt: str,
        prompt_tokens: list[str],
        settings: GenerationSettings,
        rng: random.Random,
        deadline: float | None,
        on_token: Callable[[dict], None] | None = None,
    ) -> tuple[dict | None, str]:
        history = [START_TOKEN, START_TOKEN, *prompt_tokens]
        generated_tokens = []
        seen_phrases = set()
        used_unigram_backoff = False
        prediction_count = 0
        unigram_backoff_token_count = 0
        context_orders_used = Counter()
        token_diagnostics = []
        termination_reason = "max_tokens"
        excluded_tokens: set[str] = set()
        for _ in range(settings.max_tokens):
            if (
                self._active_cancel_event is not None
                and self._active_cancel_event.is_set()
            ):
                termination_reason = "interrupted"
                break
            now = time.perf_counter()
            if deadline is not None and now >= deadline:
                termination_reason = "max_runtime"
                break
            if self._active_profile is not None:
                self._active_profile["prediction_attempt_count"] += 1
            prediction_start = now
            self._report_progress(
                "candidate_retrieval",
                context_order=None,
                detail="Retrieving observed continuations",
            )
            try:
                current_assessment = assessment_from_tokens(
                    [*prompt_tokens, *generated_tokens]
                )
                current_tokens = [*prompt_tokens, *generated_tokens]
                allowed_tokens = allowed_next_tokens(
                    current_tokens,
                    current_assessment,
                )
                if current_assessment.complete:
                    allowed_tokens = FINAL_PUNCTUATION | {END_TOKEN}
                prediction = self._prediction_distribution(
                    history,
                    temperature=settings.temperature,
                    top_k=settings.top_k,
                    top_p=settings.top_p,
                    repeat_state=(generated_tokens, seen_phrases),
                    deadline=deadline,
                    include_candidate_details=False,
                    excluded_tokens=excluded_tokens,
                    allowed_tokens=allowed_tokens,
                )
            except _GenerationDeadlineReached:
                self._record_prediction_attempt(
                    (time.perf_counter() - prediction_start) * 1000,
                    completed=False,
                )
                termination_reason = "max_runtime"
                break
            except _GenerationCancelled:
                self._record_prediction_attempt(
                    (time.perf_counter() - prediction_start) * 1000,
                    completed=False,
                )
                termination_reason = "interrupted"
                break
            except sqlite3.OperationalError as error:
                if (
                    (
                        deadline is not None
                        and time.perf_counter() >= deadline
                        or self._active_cancel_event is not None
                        and self._active_cancel_event.is_set()
                    )
                    and "interrupt" in str(error).casefold()
                ):
                    self._record_prediction_attempt(
                        (time.perf_counter() - prediction_start) * 1000,
                        completed=False,
                    )
                    termination_reason = (
                        "interrupted"
                        if self._active_cancel_event is not None
                        and self._active_cancel_event.is_set()
                        else "max_runtime"
                    )
                    break
                raise
            if deadline is not None and time.perf_counter() >= deadline:
                self._record_prediction_attempt(
                    (time.perf_counter() - prediction_start) * 1000,
                    completed=False,
                )
                termination_reason = "max_runtime"
                break
            if not prediction["candidates"]:
                self._record_prediction_attempt(
                    (time.perf_counter() - prediction_start) * 1000,
                    completed=True,
                )
                if prediction["context_order"] is None:
                    termination_reason = "no_evidence"
                    if not generated_tokens:
                        return None, termination_reason
                    break
                if current_assessment.complete:
                    termination_reason = "grammatical_completion"
                    break
                termination_reason = "repetition_prevented"
                break
            context_order = prediction["context_order"]
            self._report_progress(
                "sampling",
                context_order=context_order,
                candidate_count=len(prediction["candidates"]),
                detail="Sampling from the normalized distribution",
            )
            prediction_count += 1
            context_orders_used[context_order] += 1
            if self._active_profile is not None:
                self._active_profile["prediction_count"] += 1
                self._active_profile["successful_prediction_count"] += 1
                level = str(context_order)
                counts = self._active_profile["context_level_counts"]
                counts[level] = counts.get(level, 0) + 1
            if context_order == 1 and history[2:]:
                used_unigram_backoff = True
                unigram_backoff_token_count += 1
                if self._active_profile is not None:
                    self._active_profile["unigram_backoff_token_count"] += 1
            sample_start = time.perf_counter()
            sampled = self._sample(
                prediction["candidates"],
                rng,
                return_candidate=True,
            )
            chosen = sampled["token"]
            if self._active_profile is not None:
                self._active_profile["sampling_ms"] += (
                    time.perf_counter() - sample_start
                ) * 1000
            self._record_prediction_attempt(
                (time.perf_counter() - prediction_start) * 1000,
                completed=True,
            )
            if deadline is not None and time.perf_counter() >= deadline:
                termination_reason = "max_runtime"
                break
            if chosen in FINAL_PUNCTUATION:
                complete_with_punctuation = assessment_from_tokens(
                    [*prompt_tokens, *generated_tokens, chosen]
                )
                if not complete_with_punctuation.complete:
                    excluded_tokens.add(chosen)
                    continue
            token_diagnostics.append({
                "token": self._display_token(chosen),
                "context_order": context_order,
                "backoff_status": prediction["backoff_status"],
                "unigram_backoff": context_order == 1 and bool(history[2:]),
                "sampling_probability": sampled["final_sampling_probability"],
            })
            if chosen == END_TOKEN:
                if not generated_tokens or (
                    prompt_tokens
                    and not any(WORD_RE.fullmatch(token) for token in generated_tokens)
                ):
                    return None, "end_token_before_content"
                end_assessment = assessment_from_tokens(
                    [*prompt_tokens, *generated_tokens]
                )
                if not end_assessment.complete:
                    excluded_tokens.add(END_TOKEN)
                    continue
                termination_reason = (
                    "grammatical_completion"
                    if end_assessment.complete
                    and end_assessment.status == "grammatical_completion"
                    else "end_token"
                )
                break
            candidate_assessment = assessment_from_tokens(
                [*prompt_tokens, *generated_tokens, chosen]
            )
            if candidate_assessment.status == "invalid_construction":
                excluded_tokens.add(chosen)
                continue
            previous_text = self._render(prompt, generated_tokens)
            generated_tokens.append(chosen)
            history.append(chosen)
            if self._active_profile is not None:
                self._active_profile["current_output_token_count"] = len(
                    generated_tokens
                )
            rendered_text = self._render(prompt, generated_tokens)
            token_event = {
                "token": self._display_token(chosen),
                "text": rendered_text,
                "delta": (
                    rendered_text[len(previous_text):]
                    if rendered_text.startswith(previous_text)
                    else rendered_text
                ),
                "generated_token_count": len(generated_tokens),
                "max_tokens": settings.max_tokens,
                "context_order": context_order,
            }
            self._report_progress(
                "token_emitted",
                token=token_event["token"],
                context_order=context_order,
                detail="Token sampled",
            )
            if on_token is not None:
                on_token(token_event)
            if deadline is not None and time.perf_counter() >= deadline:
                termination_reason = "max_runtime"
                break
            if chosen in FINAL_PUNCTUATION:
                termination_reason = "sentence_boundary"
                break
            if len(generated_tokens) >= settings.max_tokens:
                termination_reason = "max_tokens"
                break
            self._remember_generated_phrases(generated_tokens, seen_phrases)

        final_assessment = assessment_from_tokens(
            [*prompt_tokens, *generated_tokens]
        )
        final_tokens = [*prompt_tokens, *generated_tokens]
        if (
            final_assessment.complete
            and termination_reason not in {"max_runtime", "interrupted"}
            and len(generated_tokens) < settings.max_tokens
            and (not final_tokens or final_tokens[-1] not in FINAL_PUNCTUATION)
        ):
            previous_text = self._render(prompt, generated_tokens)
            generated_tokens.append(".")
            token_diagnostics.append({
                "token": ".",
                "context_order": None,
                "backoff_status": "synthetic_sentence_boundary",
                "unigram_backoff": False,
                "sampling_probability": 0.0,
                "synthetic": True,
            })
            if self._active_profile is not None:
                self._active_profile["current_output_token_count"] = len(
                    generated_tokens
                )
            rendered_text = self._render(prompt, generated_tokens)
            if on_token is not None:
                on_token({
                    "token": ".",
                    "text": rendered_text,
                    "delta": (
                        rendered_text[len(previous_text):]
                        if rendered_text.startswith(previous_text)
                        else rendered_text
                    ),
                    "generated_token_count": len(generated_tokens),
                    "max_tokens": settings.max_tokens,
                    "context_order": None,
                    "synthetic": True,
                })
        if not generated_tokens:
            return None, termination_reason
        text = self._render(prompt, generated_tokens)
        complete = (
            final_assessment.complete
            and termination_reason not in {"max_runtime", "interrupted"}
        )
        return {
            "text": text,
            "completed": complete,
            "token_count": len(generated_tokens),
            "used_unigram_backoff": used_unigram_backoff,
            "unigram_backoff_token_count": unigram_backoff_token_count,
            "unigram_backoff_fraction": (
                unigram_backoff_token_count / prediction_count
                if prediction_count
                else 0.0
            ),
            "prediction_count": prediction_count,
            "context_orders_used": dict(context_orders_used),
            "token_diagnostics": token_diagnostics,
            "termination_reason": termination_reason,
        }, termination_reason

    def _context_evidence(
        self, history: list[str]
    ) -> tuple[dict[int, dict[str, int]], dict[int, list[str]]]:
        retrieval_start = time.perf_counter()
        contexts = {}
        for order in range(MAX_NGRAM_ORDER, 0, -1):
            context_size = order - 1
            context = history[-context_size:] if context_size else []
            if len(context) < context_size:
                context = [START_TOKEN] * (context_size - len(context)) + context
            contexts[order] = context
        cache_key = tuple(contexts[MAX_NGRAM_ORDER])
        cached = self._cache_get(self._context_cache, cache_key)
        if cached is not None:
            counts_by_order, cached_contexts = cached
            if self._active_profile is not None:
                self._active_profile["candidate_transitions_examined"] += sum(
                    len(order_counts) for order_counts in counts_by_order.values()
                )
                self._active_profile["candidate_retrieval_ms"] += (
                    time.perf_counter() - retrieval_start
                ) * 1000
            return counts_by_order, cached_contexts
        conditions = []
        parameters = []
        for order, context in contexts.items():
            conditions.append("(ngram_order=? AND context_json=?)")
            parameters.extend((
                order,
                json.dumps(context, ensure_ascii=False, separators=(",", ":")),
            ))
        self._check_deadline()
        try:
            rows = self._execute(
                "SELECT ngram_order,next_token,count FROM generation_counts WHERE "
                + " OR ".join(conditions),
                parameters,
            ).fetchall()
        finally:
            if self._active_profile is not None:
                self._active_profile["candidate_retrieval_ms"] += (
                    time.perf_counter() - retrieval_start
                ) * 1000
        counts_by_order = {}
        for row in rows:
            counts_by_order.setdefault(row["ngram_order"], {})[
                row["next_token"]
            ] = row["count"]
        contexts = {
            order: contexts[order]
            for order in counts_by_order
        }
        self._context_cache_put(cache_key, (counts_by_order, contexts))
        if self._active_profile is not None:
            self._active_profile["candidate_transitions_examined"] += sum(
                len(order_counts) for order_counts in counts_by_order.values()
            )
        return counts_by_order, contexts

    def _candidate_counts(
        self, history: list[str]
    ) -> tuple[dict[str, int], int | None, list[str]]:
        counts_by_order, contexts = self._context_evidence(history)
        if not counts_by_order:
            return {}, None, []
        order = max(counts_by_order)
        return counts_by_order[order], order, contexts[order]

    @staticmethod
    def _normalize_distribution(
        weights: dict[str, float],
        deadline: float | None = None,
    ) -> dict[str, float]:
        if deadline is not None and time.perf_counter() >= deadline:
            raise _GenerationDeadlineReached
        total = math.fsum(weights.values())
        if total <= 0:
            return {}
        normalized = {}
        for index, (token, weight) in enumerate(weights.items()):
            if index % 256 == 0 and deadline is not None:
                if time.perf_counter() >= deadline:
                    raise _GenerationDeadlineReached
            normalized[token] = weight / total
        return normalized

    def _hierarchical_context_distribution(
        self,
        counts_by_order: dict[int, dict[str, int]],
        deadline: float | None = None,
    ) -> dict[str, float]:
        distribution = {}
        for order in range(1, MAX_NGRAM_ORDER + 1):
            self._check_deadline(deadline)
            counts = counts_by_order.get(order)
            if not counts:
                continue
            total = 0
            local = {}
            for index, (token, count) in enumerate(counts.items()):
                if index % 256 == 0:
                    self._check_deadline(deadline)
                total += count
                if count > 0:
                    local[token] = count
            local = {
                token: count / total
                for token, count in local.items()
            }
            if not distribution:
                distribution = local
                continue
            local_weight = total / (total + BACKOFF_STRENGTH.get(order, 1.0))
            combined = {}
            for index, token in enumerate(distribution.keys() | local.keys()):
                if index % 256 == 0:
                    self._check_deadline(deadline)
                combined[token] = (
                    local_weight * local.get(token, 0.0)
                    + (1.0 - local_weight) * distribution.get(token, 0.0)
                )
            distribution = self._normalize_distribution(combined, deadline)
        return distribution

    def _grammar_adjusted_distribution(
        self,
        history: list[str],
        contextual: dict[str, float],
        deadline: float | None = None,
        include_details: bool = True,
    ) -> tuple[dict[str, float], dict[str, dict], dict[str, float]]:
        subject_context = generation_subject_context(history)

        def apply_subject_guidance(distribution: dict, influence: dict) -> dict:
            adjusted = {}
            for token, probability in distribution.items():
                factor = candidate_grammar_multiplier_for_subject(
                    subject_context,
                    token,
                )
                adjusted[token] = probability * factor
                if include_details:
                    detail = influence.setdefault(token, {
                        "applied": False,
                        "category_fit": 0.0,
                        "weight_multiplier": 1.0,
                        "english_grammar_multiplier": 1.0,
                        "categories": [],
                    })
                    detail["applied"] = detail["applied"] or factor != 1.0
                    detail["weight_multiplier"] = (
                        detail.get("weight_multiplier", 1.0) * factor
                    )
                    detail["english_grammar_multiplier"] = (
                        detail.get("english_grammar_multiplier", 1.0) * factor
                    )
                    detail["contextual_grammar_multiplier"] = factor
            return self._normalize_distribution(adjusted, deadline)

        if not contextual or self.analysis is None:
            influence = ({
                token: {
                    "applied": False,
                    "category_fit": 0.0,
                    "weight_multiplier": 1.0,
                    "categories": [],
                }
                for token in contextual
            } if include_details else {})
            return (
                apply_subject_guidance(contextual, influence),
                influence,
                {},
            )
        self._report_progress(
            "probability_calculation",
            candidate_count=len(contextual),
            detail="Scoring candidates and normalizing probabilities",
        )
        sentence_history = self._sentence_history(history)
        history_categories = self._category_hypotheses(
            set(sentence_history) - PUNCTUATION,
            deadline,
        )
        priors = self._grammar_category_priors(
            history,
            history_categories,
            deadline,
        )
        if not priors:
            influence = ({
                token: {
                    "applied": False,
                    "category_fit": 0.0,
                    "weight_multiplier": 1.0,
                    "categories": [],
                }
                for token in contextual
            } if include_details else {})
            return (
                apply_subject_guidance(contextual, influence),
                influence,
                priors,
            )

        candidates = [
            token
            for token in contextual
            if token not in {START_TOKEN, END_TOKEN}
        ]
        lexical_candidates = [
            (token, probability)
            for token, probability in contextual.items()
            if WORD_RE.fullmatch(token)
        ]
        lexical_mass = sum(probability for _, probability in lexical_candidates)
        cache_all_candidates = len(lexical_candidates) <= CATEGORY_CACHE_SIZE
        top_candidates = heapq.nlargest(
            (
                MAX_CONTEXTUAL_GRAMMAR_CANDIDATES
                if cache_all_candidates
                else CATEGORY_CACHE_SIZE
            ),
            lexical_candidates,
            key=lambda row: row[1],
        )
        contextual_candidate_tokens = set()
        contextual_mass = 0.0
        target_mass = lexical_mass * CONTEXTUAL_GRAMMAR_PROBABILITY_MASS
        for token, probability in top_candidates[
            :MAX_CONTEXTUAL_GRAMMAR_CANDIDATES
        ]:
            contextual_candidate_tokens.add(token)
            contextual_mass += probability
            if contextual_mass >= target_mass:
                break
        if contextual_mass < target_mass:
            contextual_candidate_tokens = {
                token for token, _ in lexical_candidates
            }
            contextual_mass = lexical_mass
        if self._active_profile is not None:
            self._active_profile["contextual_grammar_candidate_count"] += len(
                contextual_candidate_tokens
            )
            self._active_profile[
                "contextual_grammar_skipped_candidate_count"
            ] += len(lexical_candidates) - len(contextual_candidate_tokens)
            self._active_profile["contextual_grammar_probability_mass"] += (
                contextual_mass / lexical_mass if lexical_mass else 0.0
            )
            self._active_profile["contextual_grammar_scoring_calls"] += 1
        priority_tokens = None
        if not cache_all_candidates:
            priority_tokens = {
                token for token, _ in top_candidates
            } | set(sentence_history)
        categories_by_token = self._category_hypotheses(
            candidates,
            deadline,
            cache_tokens=priority_tokens,
        )
        prefix = self._contextual_prefix(history)
        successor_support = self._successor_category_support(prefix, deadline)
        previous_word = prefix[-1] if prefix else None

        adjusted_weights = {}
        influence = {}
        local_context_cache = {}
        category_score_cache = {}
        category_adjustment_cache = {}
        prior_baseline = sum(priors.values()) / len(GRAMMAR_TAGS)
        for token, probability in contextual.items():
            self._check_deadline(deadline)
            category_rows = categories_by_token.get(token, ())
            category_key = id(category_rows)
            category_scores = category_score_cache.get(category_key)
            if category_scores is None:
                category_scores = {
                    row["category"]: max(0.0, row["confidence"])
                    for row in category_rows
                }
                category_score_cache[category_key] = category_scores
            if token in contextual_candidate_tokens:
                category_scores = dict(category_scores)
                local_known = [
                    row for row in category_rows
                    if row["confidence"] >= 0.02
                ]
                signature = self.analysis._local_candidate_signature(
                    token,
                    local_known,
                )
                if signature in local_context_cache:
                    contextual_categories = local_context_cache[signature]
                else:
                    contextual_key = (tuple(prefix), signature)
                    contextual_categories = self._cache_get(
                        self._contextual_category_cache,
                        contextual_key,
                    )
                    if contextual_categories is None:
                        contextual_categories = self._contextual_category_hypotheses(
                            prefix,
                            token,
                            categories_by_token,
                            successor_support,
                        )
                        self._cache_put(
                            self._contextual_category_cache,
                            contextual_key,
                            contextual_categories,
                            CONTEXTUAL_CATEGORY_CACHE_SIZE,
                        )
                    local_context_cache[signature] = contextual_categories
            else:
                contextual_categories = {}
            for category, score in contextual_categories.items():
                category_scores[category] = max(
                    category_scores.get(category, 0.0),
                    score,
                )
            adjustment = (
                category_adjustment_cache.get(category_key)
                if not contextual_categories
                else None
            )
            if adjustment is None:
                confidence_total = sum(category_scores.values())
                category_fit = 0.0
                if confidence_total:
                    category_fit = sum(
                        score / confidence_total * priors.get(category, 0.0)
                        for category, score in category_scores.items()
                    ) * min(1.0, confidence_total)
                    multiplier = min(
                        1.8,
                        max(
                            0.55,
                            math.exp(2.0 * (category_fit - prior_baseline)),
                        ),
                    )
                else:
                    multiplier = 1.0
                if not contextual_categories:
                    category_adjustment_cache[category_key] = (
                        confidence_total,
                        category_fit,
                        multiplier,
                    )
            else:
                confidence_total, category_fit, multiplier = adjustment
            english_multiplier = candidate_grammar_multiplier_for_previous(
                previous_word,
                token,
            )
            contextual_grammar_multiplier = (
                candidate_grammar_multiplier_for_subject(
                    subject_context,
                    token,
                )
            )
            adjusted_weights[token] = (
                probability
                * multiplier
                * english_multiplier
                * contextual_grammar_multiplier
            )
            if include_details:
                influence[token] = {
                    "applied": (
                        multiplier != 1.0
                        or english_multiplier != 1.0
                        or contextual_grammar_multiplier != 1.0
                    ),
                    "category_fit": category_fit,
                    "weight_multiplier": (
                        multiplier
                        * english_multiplier
                        * contextual_grammar_multiplier
                    ),
                    "english_grammar_multiplier": (
                        english_multiplier * contextual_grammar_multiplier
                    ),
                    "contextual_grammar_multiplier": contextual_grammar_multiplier,
                    "category_probability_scope": (
                        "normalized over observed/contextual hypotheses; "
                        "not probability of truth"
                    ),
                    "categories": [
                        {
                            "category": category,
                            "confidence": score,
                            "hypothesis_probability": score / confidence_total,
                            "prior": priors.get(category, 0.0),
                        }
                        for category, score in sorted(category_scores.items())
                    ],
                }
        return (
            self._normalize_distribution(adjusted_weights, deadline),
            influence,
            priors,
        )

    @staticmethod
    def _sentence_history(history: list[str]) -> list[str]:
        sentence_start = max(
            (index + 1 for index, token in enumerate(history)
             if token in FINAL_PUNCTUATION),
            default=0,
        )
        return [
            token for token in history[sentence_start:]
            if token not in {START_TOKEN, END_TOKEN}
        ][-20:]

    @staticmethod
    def _contextual_prefix(history: list[str]) -> list[str]:
        sentence_start = max(
            (index + 1 for index, token in enumerate(history)
             if token in FINAL_PUNCTUATION),
            default=0,
        )
        return [
            token for token in history[sentence_start:]
            if WORD_RE.fullmatch(token)
        ]

    def _category_hypotheses(
        self,
        word_tokens: set[str] | list[str],
        deadline: float | None = None,
        cache_tokens: set[str] | None = None,
    ) -> dict[str, tuple[dict, ...]]:
        result = {}
        missing = []
        ordered_tokens = (
            sorted(word_tokens)
            if isinstance(word_tokens, set)
            else list(dict.fromkeys(word_tokens))
        )
        if cache_tokens is not None:
            priority = sorted(set(ordered_tokens) & cache_tokens)
            priority_set = set(priority)
            ordered_tokens = priority + [
                token for token in ordered_tokens if token not in priority_set
            ]
        for token in ordered_tokens:
            cached = self._cache_get(self._category_cache, token)
            if cached is None:
                missing.append(token)
            else:
                result[token] = cached

        if not missing:
            return result

        rows = None
        if len(missing) > CATEGORY_LOOKUP_BATCH_SIZE:
            self._check_deadline(deadline)
            try:
                rows = self._execute(
                    "SELECT hypotheses.token,category,confidence,evidence_count "
                    "FROM json_each(?) AS candidates "
                    "JOIN category_hypotheses AS hypotheses "
                    "ON hypotheses.token=candidates.value",
                    (
                        json.dumps(
                            missing,
                            ensure_ascii=False,
                            separators=(",", ":"),
                        ),
                    ),
                ).fetchall()
            except sqlite3.OperationalError as error:
                if "no such table: json_each" not in str(error).casefold():
                    raise

        batches = (
            [missing]
            if rows is not None
            else [
                missing[start:start + CATEGORY_LOOKUP_BATCH_SIZE]
                for start in range(
                    0, len(missing), CATEGORY_LOOKUP_BATCH_SIZE
                )
            ]
        )
        shared_category_rows = {}
        for batch in batches:
            self._check_deadline(deadline)
            if rows is None:
                placeholders = ",".join("?" for _ in batch)
                batch_rows = self._execute(
                    "SELECT token,category,confidence,evidence_count "
                    "FROM category_hypotheses "
                    f"WHERE token IN ({placeholders})",
                    batch,
                ).fetchall()
            else:
                batch_rows = rows
            grouped = {}
            for row in batch_rows:
                grouped.setdefault(row["token"], []).append(row)
            for token in batch:
                token_rows = grouped.get(token, ())
                signature = tuple(
                    (
                        row["category"],
                        row["confidence"],
                        row["evidence_count"],
                    )
                    for row in token_rows
                )
                cached_rows = shared_category_rows.get(signature)
                if cached_rows is None:
                    cached_rows = tuple(
                        {
                            "category": category,
                            "confidence": confidence,
                            "evidence_count": evidence_count,
                        }
                        for category, confidence, evidence_count in signature
                    )
                    shared_category_rows[signature] = cached_rows
                if cache_tokens is None or token in cache_tokens:
                    self._cache_put(
                        self._category_cache,
                        token,
                        cached_rows,
                        CATEGORY_CACHE_SIZE,
                    )
                result[token] = cached_rows
        return result

    def _successor_category_support(
        self, prefix: list[str], deadline: float | None = None
    ) -> dict[tuple[str, str], float]:
        if self.analysis is None or not prefix:
            return {}
        cache_key = tuple(sorted(set(prefix)))
        cached = self._cache_get(self._successor_cache, cache_key)
        if cached is not None:
            return cached
        self._check_deadline(deadline)
        if self._active_profile is not None:
            self._active_profile["database_queries"] += 1
        support = self.analysis._successor_category_support(set(prefix))
        self._cache_put(
            self._successor_cache,
            cache_key,
            support,
            SUCCESSOR_CACHE_SIZE,
        )
        return support

    def _contextual_category_hypotheses(
        self,
        prefix: list[str],
        candidate: str,
        categories_by_token: dict[str, list[dict]],
        successor_support: dict[tuple[str, str], float],
    ) -> dict[str, float]:
        if self.analysis is None or not WORD_RE.fullmatch(candidate):
            return {}
        words = [
            {"normalized": token, "token_index": index}
            for index, token in enumerate([*prefix, candidate])
        ]
        known = {
            token: [
                row for row in categories_by_token.get(token, [])
                if row["confidence"] >= 0.02
            ]
            for token in {item["normalized"] for item in words}
        }
        local = self.analysis._local_candidates(
            words,
            known,
            successor_support,
        )
        target_index = len(words) - 1
        scores = {
            row["category"]: max(0.0, row["confidence"])
            for row in known.get(candidate, [])
        }
        for row in local.get(target_index, []):
            category = row["category"]
            scores[category] = max(scores.get(category, 0.0), row["confidence"])
        return scores

    def _prediction_distribution(
        self,
        history: list[str],
        temperature: float = 1.0,
        top_k: int | None = None,
        top_p: float | None = None,
        excluded_tokens: set[str] | None = None,
        repeat_state: tuple[list[str], set[tuple[str, ...]]] | None = None,
        deadline: float | None = None,
        ranked: bool = True,
        include_candidate_details: bool = True,
        allowed_tokens: set[str] | None = None,
    ) -> dict:
        cache_key = None
        if self._active_profile is not None:
            self._check_deadline(deadline)
            repeat_key = None
            if repeat_state:
                repeat_key = (
                    tuple(repeat_state[0]),
                    tuple(sorted(repeat_state[1])),
                )
            cache_key = (
                tuple(history),
                temperature,
                top_k,
                top_p,
                tuple(sorted(excluded_tokens or ())),
                tuple(sorted(allowed_tokens or ())),
                repeat_key,
                ranked,
                include_candidate_details,
            )
            cached = self._cache_get(self._distribution_cache, cache_key)
            if cached is not None:
                return cached
        counts_by_order, contexts = self._context_evidence(history)
        if not counts_by_order:
            result = {
                "candidates": [],
                "contextual_distribution": {},
                "context_order": None,
                "context_orders_used": [],
                "context": [],
                "backoff_status": "no_evidence",
                "grammar_guidance": {},
                "grammar_guidance_strength": 0.0,
                "grammar_influence_applied": False,
            }
            if cache_key is not None:
                self._distribution_cache_put(cache_key, result)
            return result

        self._report_progress(
            "probability_calculation",
            candidate_count=sum(
                len(order_counts) for order_counts in counts_by_order.values()
            ),
            context_order=max(counts_by_order),
            detail="Combining context evidence and grammar scores",
        )
        probability_start = time.perf_counter()
        try:
            contextual = self._hierarchical_context_distribution(
                counts_by_order,
                deadline,
            )
            grammar_adjusted, influence, priors = self._grammar_adjusted_distribution(
                history,
                contextual,
                deadline,
                include_candidate_details,
            )
            highest_order = max(counts_by_order)
            if repeat_state:
                generated_tokens, seen_phrases = repeat_state
                excluded_tokens = (
                    self._repeated_tokens(generated_tokens, seen_phrases)
                    & contextual.keys()
                )
            adjusted_for_sampling = {
                token: probability
                for token, probability in grammar_adjusted.items()
                if (
                    (not excluded_tokens or token not in excluded_tokens)
                    and (allowed_tokens is None or token in allowed_tokens)
                )
            }
            self._check_deadline(deadline)
            self._report_progress(
                "sampling",
                candidate_count=len(adjusted_for_sampling),
                context_order=highest_order,
                detail="Applying temperature and sampling filters",
            )
            sampling = sampling_probabilities(
                adjusted_for_sampling,
                temperature=temperature,
                top_k=top_k,
                top_p=top_p,
                sort_candidates=ranked,
                deadline=deadline,
            )
            self._check_deadline(deadline)
            candidates = []
            for item in sampling:
                self._check_deadline(deadline)
                token = item["token"]
                final_probability = item["probability"]
                if not include_candidate_details:
                    candidates.append({
                        "token": token,
                        "final_sampling_probability": final_probability,
                    })
                    continue
                observed_counts = {
                    str(order): counts_by_order.get(order, {}).get(token, 0)
                    for order in range(1, highest_order + 1)
                }
                raw_count = counts_by_order[highest_order].get(token, 0)
                evidence_orders = [
                    order
                    for order, count in observed_counts.items()
                    if count
                ]
                candidates.append({
                    "token": token,
                    "count": raw_count,
                    "raw_observed_count": raw_count,
                    "observed_counts_by_order": observed_counts,
                    "contextual_probability": contextual.get(token, 0.0),
                    "grammar_adjusted_probability": grammar_adjusted.get(token, 0.0),
                    "final_sampling_probability": final_probability,
                    "sampling_weight": grammar_adjusted.get(token, 0.0),
                    "probability": final_probability,
                    "contextual_source": (
                        "unigram_only"
                        if highest_order == 1
                        else (
                            "longest_context"
                            if raw_count
                            else "shorter_context_backoff"
                        )
                    ),
                    "evidence_orders": evidence_orders,
                    "grammar_influence": influence.get(token, {
                        "applied": False,
                        "category_fit": 0.0,
                        "weight_multiplier": 1.0,
                        "categories": [],
                    }),
                })
        finally:
            if self._active_profile is not None:
                self._active_profile["probability_calculation_ms"] += (
                    time.perf_counter() - probability_start
                ) * 1000
        backoff_status = {
            1: "unigram_only",
            2: "backed_off_to_bigram",
            3: "trigram_with_lower_order_smoothing",
        }[highest_order]
        result = {
            "candidates": candidates,
            "contextual_distribution": (
                contextual if include_candidate_details else {}
            ),
            "context_order": highest_order,
            "context_orders_used": sorted(counts_by_order),
            "context": contexts[highest_order],
            "backoff_status": backoff_status,
            "grammar_guidance": priors if include_candidate_details else {},
            "grammar_guidance_strength": (
                sum(priors.values()) if include_candidate_details else 0.0
            ),
            "grammar_influence_applied": (
                any(detail["applied"] for detail in influence.values())
                if include_candidate_details
                else False
            ),
        }
        if cache_key is not None:
            self._distribution_cache_put(cache_key, result)
        return result

    def _grammar_category_priors(
        self,
        history: list[str],
        categories_by_token: dict[str, list[dict]] | None = None,
        deadline: float | None = None,
    ) -> dict[str, float]:
        if self.analysis is None:
            return {}
        word_history = self._sentence_history(history)
        if self._grammar_rows_cache is None:
            self._grammar_prior_cache.clear()
        cache_key = tuple(word_history)
        cached = self._cache_get(self._grammar_prior_cache, cache_key)
        if cached is not None:
            return cached
        observed_tokens = sorted(set(word_history) - PUNCTUATION)
        if categories_by_token is None:
            categories_by_token = self._category_hypotheses(
                observed_tokens,
                deadline,
            )
        category_distributions = {}
        for token in observed_tokens:
            category_scores = {
                row["category"]: max(0.0, row["confidence"])
                for row in categories_by_token.get(token, [])
            }
            score_total = sum(category_scores.values())
            if score_total:
                category_distributions[token] = {
                    category: score / score_total * min(1.0, score_total)
                    for category, score in category_scores.items()
                }

        suffix_items = []
        for token in reversed(word_history):
            if token in PUNCTUATION or token not in category_distributions:
                break
            suffix_items.append(category_distributions[token])
            if len(suffix_items) == 4:
                break
        if not suffix_items:
            self._cache_put(
                self._grammar_prior_cache,
                cache_key,
                {},
                GRAMMAR_PRIOR_CACHE_SIZE,
            )
            return {}
        if self._grammar_rows_cache is None:
            self._check_deadline(deadline)
            self._grammar_rows_cache = [
                dict(row) for row in self._execute(
                    "SELECT pattern,support_count,exception_count,confidence "
                    "FROM grammar_candidates WHERE support_count>=2 "
                    "ORDER BY support_count DESC LIMIT 200"
                ).fetchall()
            ]
        rows = self._grammar_rows_cache
        scores = Counter()
        for row in rows:
            self._check_deadline(deadline)
            pattern = row["pattern"].split()
            for suffix_length in range(1, len(suffix_items) + 1):
                matched_categories = list(
                    reversed(suffix_items[:suffix_length])
                )
                for start in range(len(pattern) - suffix_length):
                    probability = 1.0
                    for offset, category_scores in enumerate(matched_categories):
                        category = GRAMMAR_TAGS.get(
                            pattern[start + offset]
                        )
                        probability *= category_scores.get(category, 0.0)
                    if probability <= 0:
                        continue
                    next_category = GRAMMAR_TAGS.get(
                        pattern[start + suffix_length]
                    )
                    if next_category:
                        scores[next_category] += (
                            row["support_count"]
                            * row["confidence"]
                            / (1 + row["exception_count"])
                            * probability
                        )
        total = sum(scores.values())
        if not total:
            priors = {}
        else:
            strength = total / (total + 4.0)
            priors = {
                category: score / total * strength
                for category, score in scores.items()
            }
        self._cache_put(
            self._grammar_prior_cache,
            cache_key,
            priors,
            GRAMMAR_PRIOR_CACHE_SIZE,
        )
        return priors

    @staticmethod
    def _repeated_tokens(
        generated: list[str],
        seen_phrases: set[tuple[str, ...]],
    ) -> set[str]:
        word_tail = []
        for token in reversed(generated):
            if WORD_RE.fullmatch(token):
                word_tail.append(token)
                if len(word_tail) == 2:
                    break
        word_tail.reverse()
        excluded = {word_tail[-1]} if word_tail else set()
        for size in (2, 3):
            if len(word_tail) < size - 1:
                continue
            prefix = tuple(word_tail[-size + 1:])
            excluded.update(
                phrase[-1]
                for phrase in seen_phrases
                if len(phrase) == size and phrase[:-1] == prefix
            )
        return excluded

    @staticmethod
    def _remember_generated_phrases(
        generated: list[str],
        seen_phrases: set[tuple[str, ...]],
    ) -> None:
        word_tokens = []
        for token in reversed(generated):
            if WORD_RE.fullmatch(token):
                word_tokens.append(token)
                if len(word_tokens) == 3:
                    break
        word_tokens.reverse()
        for size in (2, 3):
            if len(word_tokens) >= size:
                seen_phrases.add(tuple(word_tokens[-size:]))

    @staticmethod
    def _sample(
        distribution: list[dict],
        rng: random.Random,
        return_candidate: bool = False,
    ) -> str | dict:
        draw = rng.random()
        cumulative = 0.0
        for candidate in distribution:
            cumulative += (
                candidate["probability"]
                if "probability" in candidate
                else candidate["final_sampling_probability"]
            )
            if draw < cumulative:
                return candidate if return_candidate else candidate["token"]
        candidate = distribution[-1]
        return candidate if return_candidate else candidate["token"]

    @staticmethod
    def _sentence_tokens(sentence: str) -> list[str]:
        result = tokens(sentence)
        if result and result[-1] not in FINAL_PUNCTUATION:
            result.append(".")
        return result

    @staticmethod
    def _display_token(token: str) -> str:
        return "<END>" if token == END_TOKEN else token

    @staticmethod
    def _render_tokens(output_tokens: list[str]) -> str:
        rendered = ""
        opening = {"(", "[", "{", "“", "‘", '"'}
        closing = PUNCTUATION | {")", "]", "}", "”", "’", '"'}
        for token in output_tokens:
            if not rendered:
                rendered = token
            elif token in closing:
                rendered = rendered.rstrip() + token
            elif rendered[-1] in opening:
                rendered += token
            else:
                rendered += " " + token
        return rendered

    def _render(self, prompt: str, generated_tokens: list[str]) -> str:
        suffix = self._render_tokens(generated_tokens)
        if not prompt.strip():
            return suffix[:1].upper() + suffix[1:] if suffix else suffix
        prompt = prompt.strip()
        if not suffix:
            return prompt
        if suffix[0] in PUNCTUATION:
            return prompt + suffix
        return f"{prompt} {suffix}"
