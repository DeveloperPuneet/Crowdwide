import json
import time
import tracemalloc
from collections import Counter

from .generation import START_TOKEN, GenerationSettings
from .text import WORD_RE, tokens


class GenerationEvaluator:
    def __init__(self, engine):
        self.engine = engine

    def evaluate(
        self,
        heldout_sentences: list[str],
        top_k: int = 5,
        generations_per_temperature: int = 3,
        seed: int = 1000,
    ) -> dict:
        heldout = [sentence.strip() for sentence in heldout_sentences if sentence.strip()]
        if not heldout:
            raise ValueError("evaluation requires at least one held-out sentence")
        if top_k < 1:
            raise ValueError("top_k must be a positive integer")
        if not 1 <= generations_per_temperature <= 20:
            raise ValueError("generations_per_temperature must be between 1 and 20")
        self._reject_training_overlap(heldout)

        was_tracing = tracemalloc.is_tracing()
        if not was_tracing:
            tracemalloc.start()
        _, peak_before = tracemalloc.get_traced_memory()
        started = time.perf_counter()
        try:
            next_token_metrics = self._evaluate_next_tokens(heldout, top_k)
            temperature_comparison = []
            for temperature_index, temperature in enumerate((0.5, 1.0, 1.5)):
                outputs = []
                generation_started = time.perf_counter()
                for sample_index in range(generations_per_temperature):
                    result = self.engine.generate(
                        settings=GenerationSettings(
                            temperature=temperature,
                            top_k=top_k,
                            seed=seed + temperature_index * 100 + sample_index,
                            max_tokens=30,
                        )
                    )
                    outputs.extend(result["outputs"])
                generation_elapsed = time.perf_counter() - generation_started
                temperature_comparison.append({
                    "temperature": temperature,
                    **self._generation_metrics(outputs, generation_elapsed),
                })
            elapsed_ms = (time.perf_counter() - started) * 1000
            _, peak_after = tracemalloc.get_traced_memory()
            peak_growth = max(0, peak_after - peak_before)
        finally:
            if not was_tracing:
                tracemalloc.stop()

        metrics = {
            "heldout_sentence_count": len(heldout),
            "heldout_exact_training_overlap": 0,
            **next_token_metrics,
            "temperature_comparison": temperature_comparison,
            "evaluation_duration_ms": elapsed_ms,
            "tracemalloc_peak_growth_bytes": peak_growth,
            "interpretation": (
                "These are held-out statistical prediction and surface-generation "
                "metrics, not measures of language understanding. Memory reports "
                "Python allocations during evaluation, not total process RSS."
            ),
        }
        with self.engine.con:
            self.engine.con.execute(
                "INSERT INTO generation_evaluation_history(metrics_json) VALUES(?)",
                (json.dumps(metrics, ensure_ascii=False, sort_keys=True),),
            )
        return metrics

    def _evaluate_next_tokens(self, sentences: list[str], top_k: int) -> dict:
        evaluated = 0
        top_one_correct = 0
        top_k_correct = 0
        unseen_contexts = 0
        bigram_backoffs = 0
        trigram_contexts = 0
        for sentence in sentences:
            history = [START_TOKEN, START_TOKEN]
            for expected in self.engine._sentence_tokens(sentence):
                prediction = self.engine._prediction_distribution(
                    history,
                    include_candidate_details=False,
                )
                order = prediction["context_order"]
                ranked = [
                    candidate["token"]
                    for candidate in prediction["candidates"]
                ]
                if order == 1 or not ranked:
                    unseen_contexts += 1
                elif order == 2:
                    bigram_backoffs += 1
                elif order == 3:
                    trigram_contexts += 1
                evaluated += 1
                if ranked and ranked[0] == expected:
                    top_one_correct += 1
                if expected in ranked[:top_k]:
                    top_k_correct += 1
                history.append(expected)
        return {
            "evaluated_next_tokens": evaluated,
            "next_token_accuracy": (
                top_one_correct / evaluated if evaluated else 0.0
            ),
            "top_k": top_k,
            "top_k_accuracy": top_k_correct / evaluated if evaluated else 0.0,
            "unigram_backoff_or_unknown_contexts": unseen_contexts,
            "bigram_backoff_contexts": bigram_backoffs,
            "trigram_contexts": trigram_contexts,
        }

    def _generation_metrics(self, outputs: list[dict], elapsed: float) -> dict:
        output_tokens = [
            [
                token for token in tokens(output["text"])
                if WORD_RE.fullmatch(token)
            ]
            for output in outputs
        ]
        flat_tokens = [token for row in output_tokens for token in row]
        bigrams = [
            [
                (row[index], row[index + 1])
                for index in range(len(row) - 1)
            ]
            for row in output_tokens
        ]
        total_bigrams = sum(len(row) for row in bigrams)
        repeated_bigrams = sum(len(row) - len(set(row)) for row in bigrams)
        total_generated_tokens = sum(output["token_count"] for output in outputs)
        compatibility_count = sum(
            self.engine.evaluate_grammar_compatibility(output["text"])
            for output in outputs
        )
        termination_reasons = Counter(
            output["termination_reason"] for output in outputs
        )
        predictions = sum(output["prediction_count"] for output in outputs)
        unigram_backoff_tokens = sum(
            output["unigram_backoff_token_count"] for output in outputs
        )
        return {
            "generated_candidates": len(outputs),
            "repetition_rate": (
                repeated_bigrams / total_bigrams if total_bigrams else 0.0
            ),
            "vocabulary_diversity": (
                len(set(flat_tokens)) / len(flat_tokens) if flat_tokens else 0.0
            ),
            "sentence_completion_rate": (
                sum(output["completed"] for output in outputs) / len(outputs)
                if outputs else 0.0
            ),
            "grammar_pattern_compatibility_rate": (
                compatibility_count / len(outputs) if outputs else 0.0
            ),
            "generation_speed_tokens_per_second": (
                total_generated_tokens / elapsed if elapsed > 0 else 0.0
            ),
            "unigram_backoff_token_rate": (
                unigram_backoff_tokens / predictions if predictions else 0.0
            ),
            "unigram_backoff_candidate_rate": (
                sum(output["used_unigram_backoff"] for output in outputs)
                / len(outputs)
                if outputs else 0.0
            ),
            "termination_reasons": dict(termination_reasons),
        }

    def _reject_training_overlap(self, sentences: list[str]) -> None:
        for sentence in sentences:
            row = self.engine.con.execute(
                "SELECT 1 FROM learned_sentences "
                "WHERE trim(text)=? COLLATE NOCASE LIMIT 1",
                (sentence,),
            ).fetchone()
            if row:
                raise ValueError(
                    "evaluation input contains a sentence already present in training data"
                )
