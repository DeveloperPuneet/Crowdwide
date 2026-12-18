import hashlib
import json
import math
import re
from collections import Counter, defaultdict
from difflib import SequenceMatcher

from .text import (
    ADJECTIVES,
    AUXILIARIES,
    CONJUNCTIONS,
    DETERMINERS,
    NEGATIONS,
    PREPOSITIONS,
    PRONOUNS,
    TOKEN_RE,
    WORD_RE,
    VERBS,
)
from .linguistic_knowledge import analyze_english


CATEGORY_ABBREVIATIONS = {
    "DETERMINER": "DET",
    "AUXILIARY": "AUX",
    "ADJECTIVE": "ADJ",
    "ADVERB": "ADV",
    "PREPOSITION": "PREP",
    "CONJUNCTION": "CONJ",
    "PRONOUN": "PRON",
    "NOUN": "NOUN",
    "VERB": "VERB",
    "NEGATION": "NEG",
}
NOUN_SUFFIXES = ("tion", "ment", "ness", "ity", "ship")
ADJECTIVE_SUFFIXES = ("able", "ful", "ible", "ive", "less", "ous")
DEGREE_ADVERBS = {
    "almost", "enough", "extremely", "fairly", "highly", "quite",
    "rather", "remarkably", "so", "too", "very",
}
COPULAR_FORMS = {"am", "are", "be", "been", "being", "is", "was", "were"}
CONTEXT_WINDOW = 12
DIRECTIONAL_CONTEXT_WINDOW = 2
SENTENCE_CONTEXT_WINDOW = 6
MAX_CONTEXT_WORDS_PER_SENTENCE = 100
CATEGORY_EVIDENCE_QUALITY = {
    "sentence_final_position": 0.05,
    "pre_predicate_position": 0.10,
    "initial_subject_position": 0.10,
    "short_subject_distribution": 0.15,
    "short_subject_position": 0.15,
    "noun_morphology": 0.30,
    "adjective_morphology": 0.30,
    "verb_morphology": 0.30,
    "predicate_morphology": 0.30,
    "adverb_morphology": 0.35,
    "post_auxiliary_modifier_position": 0.25,
    "coordinated_phrase_position": 0.60,
    "repeated_nominal_context": 0.85,
    "repeated_coordinated_position": 0.85,
    "between_phrase_contexts": 0.85,
    "between_subject_and_predicate": 0.90,
    "repeated_post_auxiliary_context": 0.90,
    "subject_object_distribution": 0.80,
    "determiner_noun_sequence": 0.95,
    "determiner_modifier_noun_sequence": 0.95,
    "auxiliary_complement_position": 0.90,
    "repeated_terminal_object_context": 0.85,
}


def sentence_evidence_key(sentence: str) -> str:
    normalized = " ".join(sentence.casefold().split())
    return hashlib.sha256(normalized.encode("utf-8")).hexdigest()


def evidence_quality(evidence_type: str, fallback_weight: float = 0.25) -> float:
    return CATEGORY_EVIDENCE_QUALITY.get(
        evidence_type,
        min(0.35, max(0.05, fallback_weight)),
    )


class LanguageAnalysis:
    def __init__(self, con):
        self.con = con

    def learn_document(
        self,
        document_id: int,
        sentences: list[str],
        sentence_offset: int = 0,
        progress_callback=None,
    ) -> None:
        records = []
        for sentence_index, sentence in enumerate(sentences):
            token_data = self._token_data(sentence)
            sentence_type = self._surface_sentence_type(sentence)
            cursor = self.con.execute(
                "INSERT INTO learned_sentences"
                "(document_id,sentence_index,text,sentence_type) VALUES(?,?,?,?)",
                (
                    document_id,
                    sentence_offset + sentence_index,
                    sentence,
                    sentence_type,
                ),
            )
            sentence_id = cursor.lastrowid
            token_rows = []
            word_position = 0
            word_data = []
            for token_index, item in enumerate(token_data):
                is_word = bool(WORD_RE.fullmatch(item["normalized"]))
                position = word_position if is_word else None
                if is_word:
                    word_data.append({
                        **item,
                        "token_index": token_index,
                        "word_position": word_position,
                    })
                    word_position += 1
                token_rows.append((
                    sentence_id,
                    token_index,
                    position,
                    item["surface"],
                    item["normalized"],
                    int(is_word),
                    int(is_word and position == 0),
                ))
            self.con.executemany(
                "INSERT INTO sentence_tokens"
                "(sentence_id,token_index,word_position,surface,normalized,is_word,"
                "is_sentence_initial) VALUES(?,?,?,?,?,?,?)",
                token_rows,
            )
            record = {
                "sentence_id": sentence_id,
                "sentence": sentence,
                "sentence_index": sentence_index,
                "tokens": token_data,
                "words": word_data,
            }
            records.append(record)
            self._store_context(record)
            if progress_callback and (
                (sentence_index + 1) % 25 == 0
                or sentence_index + 1 == len(sentences)
            ):
                progress_callback({
                    "stage": "sentence_analysis",
                    "sentences_processed": sentence_index + 1,
                    "sentences_total": len(sentences),
                })

        evidence = self._category_evidence(records)
        if progress_callback:
            progress_callback({
                "stage": "category_evidence",
                "category_observations": len(evidence),
                "sentences_processed": len(records),
                "sentences_total": len(records),
            })
        touched_tokens = set()
        records_by_id = {record["sentence_id"]: record for record in records}
        seen_evidence = set()
        seen_unique_evidence = set()
        summary_rows = []
        for item in evidence:
            identity = (
                item["sentence_id"],
                item["token_index"],
                item["category"],
                item["evidence_type"],
            )
            if identity in seen_evidence:
                continue
            seen_evidence.add(identity)
            record = records_by_id[item["sentence_id"]]
            unique_identity = (
                item["token"],
                item["category"],
                item["evidence_type"],
                sentence_evidence_key(record["sentence"]),
                item["token_index"],
            )
            if unique_identity not in seen_unique_evidence:
                exists = self.con.execute(
                    "SELECT 1 FROM category_evidence_summary "
                    "WHERE token=? AND category=? AND evidence_type=? "
                    "AND sentence_hash=? AND token_index=?",
                    unique_identity,
                ).fetchone()
                if not exists:
                    self.con.execute(
                        "INSERT OR IGNORE INTO category_evidence"
                        "(sentence_id,token_index,token,category,evidence_type,"
                        "context_json,example,weight) VALUES(?,?,?,?,?,?,?,?)",
                        (
                            item["sentence_id"],
                            item["token_index"],
                            item["token"],
                            item["category"],
                            item["evidence_type"],
                            json.dumps(item["context"], ensure_ascii=False),
                            item["example"],
                            item["weight"],
                        ),
                    )
                seen_unique_evidence.add(unique_identity)
            touched_tokens.add(item["token"])
            summary_rows.append((
                item["token"],
                item["category"],
                item["evidence_type"],
                unique_identity[3],
                item["token_index"],
                item["example"],
                json.dumps(item["context"], ensure_ascii=False),
                evidence_quality(item["evidence_type"], item["weight"]),
            ))
        if summary_rows:
            self.con.executemany(
                "INSERT INTO category_evidence_summary"
                "(token,category,evidence_type,sentence_hash,token_index,example,"
                "context_json,quality_weight,occurrence_count) "
                "VALUES(?,?,?,?,?,?,?,?,1) "
                "ON CONFLICT(token,category,evidence_type,sentence_hash,token_index) "
                "DO UPDATE SET occurrence_count=occurrence_count+1",
                summary_rows,
            )
        self._refresh_hypotheses(touched_tokens)

        for record_index, record in enumerate(records, start=1):
            analysis = self._analyze(record["sentence"], persist=False)
            self.con.execute(
                "UPDATE learned_sentences SET sentence_type=? WHERE sentence_id=?",
                (analysis["sentence_type"], record["sentence_id"]),
            )
            self._learn_grammar(record, analysis)
            if progress_callback and (
                record_index % 25 == 0 or record_index == len(records)
            ):
                progress_callback({
                    "stage": "grammar_patterns",
                    "grammar_observations": record_index,
                    "sentences_processed": record_index,
                    "sentences_total": len(records),
                })

        self.con.execute(
            "INSERT INTO learning_events(document_id,event_type,details_json) "
            "VALUES(?,?,?)",
            (
                document_id,
                "document_learned",
                json.dumps({
                    "sentence_count": len(records),
                    "word_occurrences": sum(len(row["words"]) for row in records),
                    "category_evidence": len(evidence),
                }),
            ),
        )

    def categories(self, limit: int = 30) -> list[dict]:
        rows = self.con.execute(
            "SELECT token,category,evidence_count,confidence,updated_at "
            "FROM category_hypotheses "
            "ORDER BY confidence DESC,evidence_count DESC,token,category LIMIT ?",
            (limit,),
        ).fetchall()
        results = []
        for row in rows:
            totals = self.con.execute(
                "SELECT COUNT(DISTINCT sentence_hash) AS unique_sentences,"
                "COALESCE(SUM(occurrence_count),0) AS occurrences "
                "FROM category_evidence_summary "
                "WHERE token=? AND category=?",
                (row["token"], row["category"]),
            ).fetchone()
            evidence_rows = self.con.execute(
                "SELECT example,evidence_type,"
                "SUM(occurrence_count) AS occurrence_count "
                "FROM category_evidence_summary "
                "WHERE token=? AND category=? "
                "GROUP BY example,evidence_type "
                "ORDER BY MAX(quality_weight) DESC,example,evidence_type LIMIT 5",
                (row["token"], row["category"]),
            ).fetchall()
            results.append({
                "token": row["token"],
                "category": row["category"],
                "evidence_count": row["evidence_count"],
                "unique_evidence_count": row["evidence_count"],
                "unique_sentence_count": totals["unique_sentences"],
                "occurrence_count": totals["occurrences"],
                "confidence": row["confidence"],
                "confidence_type": "heuristic_evidence_score",
                "examples": [dict(example) for example in evidence_rows],
            })
        return results

    def evaluate_categories(self, examples: list[dict]) -> dict:
        if not examples:
            raise ValueError("category evaluation requires labeled examples")
        correct = 0
        scores = []
        bins = [
            {"lower": index / 5, "upper": (index + 1) / 5, "count": 0,
             "correct": 0, "score_total": 0.0}
            for index in range(5)
        ]
        for example in examples:
            sentence = example["sentence"].strip()
            token = example["token"].casefold()
            expected = example["category"]
            if not sentence or not token or not expected:
                raise ValueError(
                    "each category example needs sentence, token, and category"
                )
            training_match = self.con.execute(
                "SELECT 1 FROM learned_sentences WHERE trim(text)=? COLLATE NOCASE "
                "LIMIT 1",
                (sentence,),
            ).fetchone()
            if training_match:
                raise ValueError("category evaluation contains a training sentence")
            analysis = self._analyze(sentence, persist=False)
            targets = [
                item for item in analysis["tokens"]
                if item["is_word"] and item["text"].casefold() == token
            ]
            if len(targets) != 1:
                raise ValueError(
                    "each category example must contain its target token exactly once"
                )
            candidates = targets[0]["categories"]
            if not candidates:
                predicted = None
                score = 0.0
            else:
                predicted_candidate = max(
                    candidates,
                    key=lambda candidate: max(
                        candidate["confidence"],
                        candidate.get("contextual_confidence", 0.0),
                    ),
                )
                predicted = predicted_candidate["category"]
                score = max(
                    predicted_candidate["confidence"],
                    predicted_candidate.get("contextual_confidence", 0.0),
                )
            is_correct = predicted == expected
            correct += int(is_correct)
            scores.append(score)
            bin_index = min(4, int(score * 5))
            bucket = bins[bin_index]
            bucket["count"] += 1
            bucket["correct"] += int(is_correct)
            bucket["score_total"] += score

        calibration_bins = []
        weighted_gap = 0.0
        for bucket in bins:
            if not bucket["count"]:
                continue
            mean_score = bucket["score_total"] / bucket["count"]
            accuracy = bucket["correct"] / bucket["count"]
            weighted_gap += abs(mean_score - accuracy) * bucket["count"]
            calibration_bins.append({
                "range": [bucket["lower"], bucket["upper"]],
                "count": bucket["count"],
                "mean_heuristic_score": mean_score,
                "accuracy": accuracy,
            })
        return {
            "examples": len(examples),
            "correct": correct,
            "accuracy": correct / len(examples),
            "mean_heuristic_score": sum(scores) / len(scores),
            "heuristic_score_calibration": {
                "weighted_score_accuracy_gap": weighted_gap / len(examples),
                "bins": calibration_bins,
                "interpretation": (
                    "Bins compare the heuristic evidence score with observed "
                    "accuracy; the score is not a probability."
                ),
            },
        }

    def grammar(self, limit: int = 20) -> list[dict]:
        from .config import MIN_PATTERN_COUNT

        rows = self.con.execute(
            "SELECT candidate_id,pattern,construction,support_count,"
            "exception_count,variation_count,confidence FROM grammar_candidates "
            "WHERE support_count>=? "
            "ORDER BY support_count DESC,confidence DESC,pattern LIMIT ?",
            (MIN_PATTERN_COUNT, limit),
        ).fetchall()
        results = []
        for row in rows:
            evidence_rows = self.con.execute(
                "SELECT evidence_type,example FROM grammar_evidence "
                "WHERE candidate_id=? ORDER BY "
                "CASE evidence_type WHEN 'support' THEN 0 "
                "WHEN 'exception' THEN 1 ELSE 2 END,evidence_id DESC LIMIT 9",
                (row["candidate_id"],),
            ).fetchall()
            results.append({
                "pattern": row["pattern"],
                "construction": row["construction"],
                "support_count": row["support_count"],
                "exception_count": row["exception_count"],
                "variation_count": row["variation_count"],
                "confidence": row["confidence"],
                "supporting_examples": [
                    row["example"] for row in evidence_rows
                    if row["evidence_type"] == "support"
                ],
                "exceptions": [
                    row["example"] for row in evidence_rows
                    if row["evidence_type"] == "exception"
                ],
                "variations": [
                    row["example"] for row in evidence_rows
                    if row["evidence_type"] == "variation"
                ],
            })
        return results

    def context(self, word: str, limit: int = 12) -> dict:
        token = word.casefold()
        contexts = self.con.execute(
            "SELECT context_token,SUM(count) AS count FROM context_counts "
            "WHERE token=? AND relation='sentence' "
            "GROUP BY context_token ORDER BY count DESC,context_token LIMIT ?",
            (token, limit),
        ).fetchall()
        vector_rows = self.con.execute(
            "SELECT context_token,SUM(count) AS count FROM context_counts "
            "WHERE token=? AND relation='sentence' GROUP BY context_token "
            "ORDER BY count DESC LIMIT 200",
            (token,),
        ).fetchall()
        vector = {row["context_token"]: row["count"] for row in vector_rows}
        similar_words = self._similar_context_words(token, vector, limit)
        usage_groups = self._usage_groups(token)
        return {
            "word": token,
            "evidence_count": sum(vector.values()),
            "contexts": [dict(row) for row in contexts],
            "similar_context_words": similar_words,
            "usage_groups": usage_groups,
            "ambiguous_contexts": len(usage_groups) > 1,
            "interpretation": "Context clusters are distributional hypotheses, not semantic senses.",
        }

    def analyze_sentence(self, sentence: str) -> dict:
        parts = [part for part in self._split_sentence(sentence) if part]
        if len(parts) != 1:
            raise ValueError("analyze_sentence expects exactly one non-empty sentence")
        result = self._analyze(parts[0], persist=True)
        return result

    def similarity(self, sentence_one: str, sentence_two: str) -> dict:
        first = self.analyze_sentence(sentence_one)
        second = self.analyze_sentence(sentence_two)
        first_words = {item["text"].casefold() for item in first["tokens"] if item["is_word"]}
        second_words = {item["text"].casefold() for item in second["tokens"] if item["is_word"]}
        union = first_words | second_words
        lexical = len(first_words & second_words) / len(union) if union else 1.0
        structure = SequenceMatcher(
            a=first["pattern"].split(),
            b=second["pattern"].split(),
        ).ratio()
        contextual = self._sentence_context_similarity(first_words, second_words)
        overall = 1.0 if sentence_one.strip() == sentence_two.strip() else (
            0.4 * lexical + 0.3 * structure + 0.3 * contextual
        )
        with self.con:
            self.con.execute(
                "INSERT INTO similarity_history"
                "(sentence_one,sentence_two,lexical_score,structure_score,"
                "contextual_score,overall_score) VALUES(?,?,?,?,?,?)",
                (
                    sentence_one,
                    sentence_two,
                    lexical,
                    structure,
                    contextual,
                    overall,
                ),
            )
            self.con.execute(
                "INSERT INTO learning_events(event_type,details_json) VALUES(?,?)",
                (
                    "sentence_similarity",
                    json.dumps({
                        "lexical_score": lexical,
                        "structure_score": structure,
                        "contextual_score": contextual,
                        "overall_score": overall,
                    }),
                ),
            )
        return {
            "sentence_one": sentence_one,
            "sentence_two": sentence_two,
            "lexical_overlap": lexical,
            "structure_similarity": structure,
            "contextual_similarity": contextual,
            "overall_distributional_similarity": overall,
            "interpretation": "Scores describe lexical, structural, and observed-context overlap; not semantic understanding.",
        }

    def _analyze(self, sentence: str, persist: bool) -> dict:
        token_data = self._token_data(sentence)
        word_items = [
            {**item, "token_index": i}
            for i, item in enumerate(token_data)
            if WORD_RE.fullmatch(item["normalized"])
        ]
        known = self._known_categories({item["normalized"] for item in word_items})
        local = self._local_candidates(word_items, known)
        analysis_tokens = []
        for index, item in enumerate(token_data):
            if not WORD_RE.fullmatch(item["normalized"]):
                analysis_tokens.append({
                    "text": item["surface"],
                    "is_word": False,
                    "categories": [],
                })
                continue
            candidates = list(known.get(item["normalized"], []))
            for candidate in local.get(index, []):
                existing = next(
                    (
                        row for row in candidates
                        if row["category"] == candidate["category"]
                    ),
                    None,
                )
                if existing is None:
                    candidates.append(candidate)
                elif candidate["confidence"] > existing["confidence"]:
                    existing["contextual_confidence"] = candidate["confidence"]
                    existing["contextual_evidence"] = candidate["evidence"]

            word_index = next(
                (
                    position
                    for position, word_item in enumerate(word_items)
                    if word_item["token_index"] == index
                ),
                None,
            )
            if word_index is not None:
                previous_category = (
                    analysis_tokens[-1]["categories"][0]["category"]
                    if analysis_tokens
                    and analysis_tokens[-1]["is_word"]
                    and analysis_tokens[-1]["categories"]
                    else None
                )
                following_norm = (
                    word_items[word_index + 1]["normalized"]
                    if word_index + 1 < len(word_items)
                    else None
                )
                previous_norm = (
                    word_items[word_index - 1]["normalized"]
                    if word_index > 0
                    else None
                )
                token = item["normalized"]

                def contextualize(
                    category: str,
                    confidence: float,
                    evidence: str,
                    preferred: bool = False,
                ):
                    existing = next(
                        (
                            row for row in candidates
                            if row["category"] == category
                        ),
                        None,
                    )
                    if existing is None:
                        existing = self._inferred(
                            category,
                            confidence,
                            evidence,
                        )
                        candidates.append(existing)
                    else:
                        existing["contextual_confidence"] = confidence
                    existing["contextual_evidence"] = evidence
                    if preferred:
                        for row in candidates:
                            if row is not existing:
                                row.pop("contextual_preferred", None)
                        existing["contextual_preferred"] = True

                def force(category: str, confidence: float, evidence: str):
                    if not evidence.startswith("closed-class"):
                        confidence = min(confidence, 0.65)
                    contextualize(
                        category,
                        confidence,
                        evidence,
                        preferred=True,
                    )

                if token == "both":
                    if (
                        following_norm is None
                        or following_norm in AUXILIARIES
                        or following_norm in VERBS
                    ):
                        force("PRONOUN", 0.65, "quantifier-pronoun context")
                    else:
                        force("DETERMINER", 0.65, "quantifier-noun context")
                elif token in DEGREE_ADVERBS:
                    force("ADVERB", 0.65, "degree-adverb modifier context")
                elif token.endswith("ly"):
                    force("ADVERB", 0.68, "adverb morphology in modifier context")
                elif (
                    following_norm is None
                    and previous_norm
                    and previous_norm.endswith(("ed", "ing"))
                ):
                    force("ADVERB", 0.68, "post-morphological-predicate modifier")
                elif previous_category == "ADVERB":
                    force("ADJECTIVE", 0.68, "adverb-modifier context")
                elif previous_category == "AUXILIARY":
                    if (
                        token.endswith("ed")
                        and following_norm in PREPOSITIONS
                        and word_index + 2 < len(word_items)
                    ):
                        force(
                            "VERB",
                            0.65,
                            "auxiliary-participle passive-agent context",
                        )
                    else:
                        force("ADJECTIVE", 0.68, "auxiliary-complement context")
                elif previous_category == "PREPOSITION":
                    force("NOUN", 0.68, "preposition-object context")
                elif previous_category == "DETERMINER":
                    if (
                        following_norm in VERBS
                        or following_norm in AUXILIARIES
                        or (
                            following_norm
                            and following_norm.endswith(("ed", "ing"))
                        )
                    ):
                        force("NOUN", 0.68, "determiner-subject-predicate context")
                    elif token.endswith(("ed", "ing")):
                        force("ADJECTIVE", 0.68, "determiner-modifier participle")
                    elif following_norm and following_norm.endswith("s"):
                        force("NOUN", 0.68, "determiner-noun-plural context")
                    elif following_norm:
                        force("ADJECTIVE", 0.68, "determiner-modifier context")
                elif previous_category in {"NOUN", "PRONOUN"}:
                    if (
                        following_norm is None
                        or following_norm in PREPOSITIONS
                        or following_norm.endswith("ly")
                    ):
                        force("VERB", 0.68, "subject-predicate context")
                    elif following_norm:
                        force("VERB", 0.68, "subject-predicate-object context")
                elif previous_category == "VERB":
                    if following_norm is not None:
                        force("ADJECTIVE", 0.62, "verb-adjective-object modifier context")
                    elif word_index == len(word_items) - 1:
                        force("NOUN", 0.68, "predicate-object context")
                elif previous_category == "ADJECTIVE" and following_norm is None:
                    force("NOUN", 0.68, "adjective-noun final position")
                elif previous_category == "ADJECTIVE" and following_norm in VERBS:
                    force("NOUN", 0.68, "adjective-noun-predicate context")

                if word_index == 0 and following_norm in VERBS:
                    force("NOUN", 0.68, "initial subject before predicate")

                if token in DETERMINERS:
                    force("DETERMINER", 0.82, "closed-class determiner")
                elif token in AUXILIARIES:
                    force("AUXILIARY", 0.82, "closed-class auxiliary")
                elif token in PREPOSITIONS:
                    force("PREPOSITION", 0.82, "closed-class preposition")
                elif token in PRONOUNS:
                    force("PRONOUN", 0.82, "closed-class pronoun")
                elif token in CONJUNCTIONS:
                    force("CONJUNCTION", 0.82, "closed-class conjunction")
                elif token in NEGATIONS:
                    force("NEGATION", 0.82, "closed-class negation")
                elif token in ADJECTIVES:
                    force("ADJECTIVE", 0.72, "closed-class adjective")
                elif token in VERBS:
                    force("VERB", 0.72, "closed-class verb")
            candidates.sort(
                key=lambda row: (
                    bool(row.get("contextual_preferred")),
                    row.get("contextual_confidence", row["confidence"])
                    if row.get("contextual_preferred")
                    else max(
                        row["confidence"],
                        row.get("contextual_confidence", 0.0),
                    ),
                ),
                reverse=True,
            )
            if len(candidates) == 1:
                candidates[0]["probability_scope"] = "single_structural_hypothesis"
            category_weights = [
                row.get("contextual_confidence", row["confidence"])
                if row.get("contextual_preferred")
                else max(row["confidence"], row.get("contextual_confidence", 0.0))
                for row in candidates
            ]
            total_category_weight = sum(category_weights)
            for candidate, weight in zip(candidates, category_weights):
                candidate["category_probability"] = (
                    weight / total_category_weight
                    if total_category_weight
                    else 0.0
                )
            analysis_tokens.append({
                "text": item["surface"],
                "is_word": True,
                "categories": candidates,
                "probability_scope": (
                    "normalized across listed hypotheses; not probability of truth"
                    if candidates else None
                ),
            })

        self._refine_structural_categories(analysis_tokens)
        pattern_parts = []
        for item in analysis_tokens:
            if not item["is_word"]:
                pattern_parts.append(item["text"])
            elif item["categories"]:
                category = item["categories"][0]["category"]
                pattern_parts.append(CATEGORY_ABBREVIATIONS.get(category, category))
            else:
                pattern_parts.append("WORD")
        pattern = " ".join(pattern_parts)
        grammar_pattern = self._grammar_signature(analysis_tokens)
        sentence_type, type_confidence, type_evidence = self._sentence_type(
            sentence, analysis_tokens
        )
        roles = self._roles(analysis_tokens)
        phrase_hypotheses = self._phrase_hypotheses(roles, analysis_tokens)
        grammar = self.con.execute(
            "SELECT pattern,construction,support_count,exception_count,"
            "variation_count,confidence "
            "FROM grammar_candidates WHERE pattern=?",
            (grammar_pattern,),
        ).fetchone()
        grammar_hypotheses = self._nearest_grammar(grammar_pattern, grammar)
        grammar_hypothesis = dict(grammar) if grammar else None
        closest_grammar_hypothesis = (
            grammar_hypotheses[0] if grammar_hypotheses else None
        )
        tag_confidences = [
            (
                item["categories"][0].get(
                    "contextual_confidence",
                    item["categories"][0]["confidence"],
                )
                if item["categories"][0].get("contextual_preferred")
                else item["categories"][0]["confidence"]
            )
            for item in analysis_tokens
            if item["is_word"] and item["categories"]
        ]
        confidence = (
            (sum(tag_confidences) / len(tag_confidences)) * 0.6
            if tag_confidences
            else 0.0
        )
        if grammar:
            confidence = 0.4 * grammar["confidence"] + confidence
        elif (
            closest_grammar_hypothesis
            and closest_grammar_hypothesis["similarity"] >= 0.70
        ):
            confidence += (
                0.2
                * closest_grammar_hypothesis["confidence"]
                * closest_grammar_hypothesis["similarity"]
            )
        result = {
            "sentence": sentence,
            "sentence_type": sentence_type,
            "sentence_type_confidence": type_confidence,
            "sentence_type_evidence": type_evidence,
            "tokens": analysis_tokens,
            "pattern": pattern,
            "roles": roles,
            "phrase_hypotheses": phrase_hypotheses,
            "linguistic_knowledge": analyze_english(sentence),
            "grammar_hypothesis": grammar_hypothesis,
            "grammar_hypotheses": grammar_hypotheses,
            "grammar_match_status": (
                "exact_match"
                if grammar
                else (
                    "similar_pattern"
                    if grammar_hypotheses
                    else "unresolved"
                )
            ),
            "confidence": min(confidence, 1.0),
            "interpretation": "Categories and roles are evidence-backed hypotheses, not complete language understanding.",
        }
        if persist:
            with self.con:
                self.con.execute(
                    "INSERT INTO sentence_analysis_history(sentence,analysis_json) "
                    "VALUES(?,?)",
                    (sentence, json.dumps(result, ensure_ascii=False)),
                )
                self.con.execute(
                    "INSERT INTO learning_events(event_type,details_json) VALUES(?,?)",
                    (
                        "sentence_analyzed",
                        json.dumps({
                            "pattern": pattern,
                            "sentence_type": sentence_type,
                            "confidence": result["confidence"],
                        }),
                    ),
                )
        return result

    def _category_evidence(self, records: list[dict]) -> list[dict]:
        possible_nouns = defaultdict(set)
        morphological_verbs = defaultdict(set)
        initial_profiles = defaultdict(list)

        for record in records:
            items = record["words"]
            if items:
                if len(items) > 1:
                    initial_profiles[items[0]["normalized"]].append(items[1]["normalized"])
                last = len(items) - 1
                possible_nouns[record["sentence_id"]].add(last)
                for position, item in enumerate(items):
                    word = item["normalized"]
                    if word.endswith(NOUN_SUFFIXES):
                        possible_nouns[record["sentence_id"]].add(position)
                    if word.endswith(("ing", "ed")):
                        morphological_verbs[record["sentence_id"]].add(position)
                    elif 0 < position < last and word.endswith("s"):
                        morphological_verbs[record["sentence_id"]].add(position)
                for position in morphological_verbs[record["sentence_id"]]:
                    if position > 0:
                        possible_nouns[record["sentence_id"]].add(position - 1)

        existing_profiles = self._initial_context_profiles(set(initial_profiles))
        current_noun_tokens = {
            record["words"][position]["normalized"]
            for record in records
            for position in possible_nouns[record["sentence_id"]]
            if position < len(record["words"]) - 1
        }
        known_noun_tokens = self._known_category_names(
            current_noun_tokens, "NOUN"
        )
        current_noun_tokens.update(known_noun_tokens)
        for record in records:
            items = record["words"]
            if (
                len(items) > 1
                and items[-1]["normalized"].endswith("s")
                and items[-2]["normalized"] in current_noun_tokens
            ):
                morphological_verbs[record["sentence_id"]].add(len(items) - 1)
                possible_nouns[record["sentence_id"]].discard(len(items) - 1)

        initial_predicate_counts = Counter()
        for record in records:
            items = record["words"]
            if len(items) < 2:
                continue
            verbs = morphological_verbs[record["sentence_id"]]
            if 1 in verbs or (
                len(items) > 2
                and 2 in verbs
                and items[1]["normalized"] not in current_noun_tokens
            ):
                initial_predicate_counts[items[0]["normalized"]] += 1

        predicate_contexts = defaultdict(set)
        for record in records:
            items = record["words"]
            if len(items) >= 3 and 2 in possible_nouns[record["sentence_id"]]:
                predicate_contexts[items[1]["normalized"]].add(
                    items[2]["normalized"]
                )
        predicate_context_tokens = {
            token for token, contexts in predicate_contexts.items()
            if len(contexts) >= 2
        }
        initial_determiners = set()
        phrase_profiles = defaultdict(Counter)
        for record in records:
            items = record["words"]
            if not items:
                continue
            for position in possible_nouns[record["sentence_id"]]:
                if 1 <= position <= 3:
                    phrase_profiles[items[0]["normalized"]][
                        items[position]["normalized"]
                    ] += 1

        for token, contexts in existing_profiles.items():
            combined_contexts = Counter(contexts)
            combined_contexts.update(phrase_profiles.get(token, {}))
            distinct = set(combined_contexts)
            occurrence_count = sum(contexts.values())
            current_nouns = {
                record["words"][position]["normalized"]
                for record in records
                for position in possible_nouns[record["sentence_id"]]
            }
            known_nouns = self._known_category_names(distinct, "NOUN")
            noun_contexts = (
                distinct & (current_nouns | known_nouns)
            ) - predicate_context_tokens
            predicate_count = initial_predicate_counts[token]
            predicate_subject_context = (
                predicate_count >= 2
                and predicate_count * 2 >= occurrence_count
            ) or (
                len(token) <= 3
                and predicate_count > 0
                and predicate_count * 3 >= occurrence_count
            )
            repeated_predicate_context = any(
                context in predicate_context_tokens and count >= 2
                for context, count in combined_contexts.items()
            )
            if (
                occurrence_count >= 2
                and len(distinct) >= 2
                and noun_contexts
                and not predicate_subject_context
                and not repeated_predicate_context
            ):
                if len(noun_contexts) / len(distinct) >= 0.5:
                    initial_determiners.add(token)

        for record in records:
            items = record["words"]
            nouns = possible_nouns[record["sentence_id"]]
            for position in range(1, len(items)):
                    if (
                        items[position - 1]["normalized"] in initial_determiners
                        and items[position]["normalized"].endswith("s")
                    ):
                        nouns.add(position)

        for record in records:
            if record["words"] and record["words"][0]["normalized"] not in initial_determiners:
                possible_nouns[record["sentence_id"]].add(0)
                items = record["words"]
                if len(items) > 2:
                    if len(items[0]["normalized"]) <= 4 and (
                        items[2]["normalized"].endswith(("ing", "ed"))
                        or items[2]["normalized"] in {
                            items[-1]["normalized"]
                        }
                    ):
                        morphological_verbs[record["sentence_id"]].add(1)
                    elif len(items[0]["normalized"]) > 4:
                        morphological_verbs[record["sentence_id"]].add(1)

        pre_noun_contexts = defaultdict(list)
        for record in records:
            items = record["words"]
            nouns = possible_nouns[record["sentence_id"]]
            for position in nouns:
                if position > 0:
                    previous = items[position - 2]["normalized"] if position > 1 else None
                    pre_noun_contexts[items[position - 1]["normalized"]].append(
                        (previous, items[position]["normalized"])
                    )
        repeated_pre_noun = set()
        for token, contexts in pre_noun_contexts.items():
            previous_words = {previous for previous, _ in contexts}
            non_initial_previous_words = previous_words - {None}
            following_words = {following for _, following in contexts}
            repeated = len(contexts) >= 2 and (
                (
                    token in initial_determiners
                    and len(following_words) >= 2
                )
                or (
                    len(non_initial_previous_words) == 1
                    and (
                        next(iter(non_initial_previous_words))
                        not in initial_determiners
                        or next(iter(non_initial_previous_words)).endswith(
                            ("s", "ed", "ing")
                        )
                    )
                )
            )
            if repeated:
                repeated_pre_noun.add(token)

        determiners_by_sentence = {}
        auxiliary_positions = defaultdict(set)
        document_determiners = set()
        for record in records:
            items = record["words"]
            nouns = possible_nouns[record["sentence_id"]]
            verbs = morphological_verbs[record["sentence_id"]]
            determiners = set()
            for position, item in enumerate(items):
                token = item["normalized"]
                if position == 0 and token in initial_determiners:
                    determiners.add(position)
                if (
                    position + 1 in nouns
                    and token in repeated_pre_noun
                ):
                    determiners.add(position)
            document_determiners.update(
                items[position]["normalized"] for position in determiners
            )
            determiners_by_sentence[record["sentence_id"]] = determiners
            for position in range(len(items)):
                next_is_predicate = (
                    position + 1 in determiners
                    or position + 1 in verbs
                    or position + 1 in nouns
                    or (
                        position + 2 < len(items)
                        and (
                            position + 2 in determiners
                            or position + 2 in verbs
                        )
                    )
                )
                if (
                    position > 0
                    and position + 1 < len(items)
                    and position - 1 in nouns
                    and next_is_predicate
                ):
                    auxiliary_positions[record["sentence_id"]].add(position)
                if (
                    position == 1
                    and len(items) > 2
                    and len(items[0]["normalized"]) <= 4
                    and position + 1 in verbs
                    and 0 not in determiners
                ):
                    auxiliary_positions[record["sentence_id"]].add(position)

        post_aux_counts = Counter()
        post_aux_predecessors = defaultdict(set)
        for record in records:
            items = record["words"]
            determiners = determiners_by_sentence[record["sentence_id"]]
            verbs = morphological_verbs[record["sentence_id"]]
            for position in auxiliary_positions[record["sentence_id"]]:
                if (
                    position + 2 < len(items)
                    and (
                        position + 2 in determiners
                        or position + 2 in verbs
                    )
                ):
                    token = items[position + 1]["normalized"]
                    post_aux_counts[token] += 1
                    post_aux_predecessors[token].add(items[position]["normalized"])
        terminal_pair_contexts = defaultdict(list)
        terminal_pair_predicate_contexts = defaultdict(set)
        for record in records:
            items = record["words"]
            if len(items) >= 3:
                position = len(items) - 2
                token = items[position]["normalized"]
                if token not in post_aux_counts:
                    terminal_pair_contexts[token].append((
                        items[position - 1]["normalized"],
                        items[position + 1]["normalized"],
                    ))
                    if (
                        position - 1 in morphological_verbs[record["sentence_id"]]
                        or position - 1 in auxiliary_positions[record["sentence_id"]]
                    ):
                        terminal_pair_predicate_contexts[token].add(
                            record["sentence_id"]
                        )
        coordinating_tokens = {
            token for token, contexts in terminal_pair_contexts.items()
            if len(contexts) >= 2
            and len({left for left, _ in contexts}) >= 2
            and len({right for _, right in contexts}) >= 2
            and len(terminal_pair_predicate_contexts[token]) * 2 < len(contexts)
            and token not in document_determiners
        }
        coordinator_positions = {
            (record["sentence_id"], len(record["words"]) - 2)
            for record in records
            if len(record["words"]) >= 3
            and record["words"][-2]["normalized"] in coordinating_tokens
        }
        negation_tokens = {
            token for token, count in post_aux_counts.items()
            if (
                count >= 2
                and len(post_aux_predecessors[token]) == 1
                and token not in document_determiners
            )
        }

        token_role_sentences = defaultdict(lambda: defaultdict(set))
        for record in records:
            items = record["words"]
            determiners = determiners_by_sentence[record["sentence_id"]]
            auxiliaries = auxiliary_positions[record["sentence_id"]]
            for position, item in enumerate(items):
                if position == 0 and position not in determiners:
                    token_role_sentences[item["normalized"]]["subject"].add(
                        record["sentence_id"]
                    )
                if position == len(items) - 1 or (
                    position > 0 and position - 1 in auxiliaries
                ):
                    token_role_sentences[item["normalized"]]["object"].add(
                        record["sentence_id"]
                    )
        pronoun_tokens = {
            token for token, roles in token_role_sentences.items()
            if len(token) <= 4
            and any(
                subject_sentence != object_sentence
                for subject_sentence in roles["subject"]
                for object_sentence in roles["object"]
            )
        }

        evidence = []
        seen_evidence = set()
        for record in records:
            items = record["words"]
            nouns = possible_nouns[record["sentence_id"]]
            verbs = morphological_verbs[record["sentence_id"]]
            determiners = determiners_by_sentence[record["sentence_id"]]
            auxiliaries = auxiliary_positions[record["sentence_id"]]
            for position, item in enumerate(items):
                token = item["normalized"]
                previous = items[position - 1]["normalized"] if position else None
                following = items[position + 1]["normalized"] if position + 1 < len(items) else None
                categories = []

                def add(category, evidence_type, weight):
                    categories.append((category, evidence_type, weight))

                is_auxiliary = position in auxiliaries
                if position in determiners:
                    add("DETERMINER", "repeated_nominal_context", 0.8)
                if position in nouns:
                    evidence_type = (
                        "sentence_final_position"
                        if position == len(items) - 1
                        else "pre_predicate_position"
                    )
                    add("NOUN", evidence_type, 0.6)
                if token.endswith(NOUN_SUFFIXES):
                    add("NOUN", "noun_morphology", 0.65)
                if token.endswith(ADJECTIVE_SUFFIXES):
                    add("ADJECTIVE", "adjective_morphology", 0.65)
                if token.endswith("ly"):
                    add("ADVERB", "adverb_morphology", 0.75)
                if token.endswith(("ing", "ed")):
                    add("VERB", "verb_morphology", 0.65)
                if position in verbs:
                    add(
                        "VERB",
                        "predicate_morphology",
                        0.3 if is_auxiliary else 0.55,
                    )

                if position == 0 and position not in determiners:
                    add("NOUN", "initial_subject_position", 0.3)
                    if len(token) <= 4 and len(items) > 1:
                        add("PRONOUN", "short_subject_distribution", 0.35)
                preceding_determiners = [
                    determiner_position
                    for determiner_position in determiners
                    if 0 < position - determiner_position <= 3
                    and not any(
                        intervening in verbs
                        or intervening in auxiliaries
                        or intervening in nouns
                        for intervening in range(determiner_position + 1, position)
                    )
                ]
                if position in nouns and preceding_determiners:
                    evidence_type = (
                        "determiner_noun_sequence"
                        if position - max(preceding_determiners) == 1
                        else "determiner_modifier_noun_sequence"
                    )
                    add("NOUN", evidence_type, 0.95)
                if position not in nouns:
                    following_nouns = [
                        noun_position
                        for noun_position in nouns
                        if 0 < noun_position - position <= 2
                    ]
                    if any(
                        0 < position - determiner_position <= 2
                        and noun_position - determiner_position <= 3
                        and not any(
                            intervening in verbs or intervening in auxiliaries
                            for intervening in range(determiner_position + 1, noun_position)
                        )
                        for determiner_position in determiners
                        for noun_position in following_nouns
                    ):
                        add("ADJECTIVE", "determiner_modifier_noun_sequence", 0.95)

                if is_auxiliary:
                    add("AUXILIARY", "between_subject_and_predicate", 0.7)
                    auxiliary_positions[record["sentence_id"]].add(position)
                if (
                    position > 0
                    and position - 1 in auxiliaries
                    and position not in determiners
                    and position not in verbs
                    and not token.endswith(("ed", "ing"))
                ):
                    add("ADJECTIVE", "auxiliary_complement_position", 0.8)

                if (
                    position > 0
                    and position + 1 < len(items)
                    and position not in determiners
                    and token not in negation_tokens
                    and position not in auxiliaries
                    and (
                        (
                            position - 1 in verbs
                            and (position + 1 in determiners or position + 1 in nouns)
                        )
                        or (
                            position - 1 in nouns
                            and position + 1 in determiners
                        )
                    )
                ):
                    add("PREPOSITION", "between_phrase_contexts", 0.5)
                if (
                    len(items) >= 3
                    and position == len(items) - 2
                    and token in terminal_pair_contexts
                    and position + 1 in nouns
                    and token not in coordinating_tokens
                ):
                    add("PREPOSITION", "repeated_terminal_object_context", 0.85)
                if (record["sentence_id"], position) in coordinator_positions:
                    add("CONJUNCTION", "repeated_coordinated_position", 0.6)
                elif (
                    position > 0
                    and position + 1 < len(items)
                    and position not in determiners
                    and token not in negation_tokens
                    and position - 1 in nouns
                    and position + 1 in nouns
                ):
                    add("CONJUNCTION", "coordinated_phrase_position", 0.4)
                if (
                    position == 0
                    and token not in initial_determiners
                    and len(token) <= 4
                    and len(items) > 1
                ):
                    add("PRONOUN", "short_subject_position", 0.35)
                if token in pronoun_tokens:
                    add("PRONOUN", "subject_object_distribution", 0.6)
                if (
                    position > 0
                    and position - 1 in auxiliaries
                    and position not in determiners
                ):
                    add("ADVERB", "post_auxiliary_modifier_position", 0.25)
                if (
                    token in negation_tokens
                    and position > 0
                    and position - 1 in auxiliaries
                ):
                    add("NEGATION", "repeated_post_auxiliary_context", 0.65)

                for category, evidence_type, weight in categories:
                    identity = (
                        record["sentence_id"],
                        item["token_index"],
                        category,
                        evidence_type,
                    )
                    if identity in seen_evidence:
                        continue
                    seen_evidence.add(identity)
                    context = {
                        "previous": previous,
                        "next": following,
                        "word_position": position,
                    }
                    evidence.append({
                        "sentence_id": record["sentence_id"],
                        "token_index": item["token_index"],
                        "token": token,
                        "category": category,
                        "evidence_type": evidence_type,
                        "context": context,
                        "example": record["sentence"],
                        "weight": evidence_quality(evidence_type, weight),
                    })

        return evidence

    def _learn_grammar(self, record: dict, analysis: dict) -> None:
        pattern = self._grammar_signature(analysis["tokens"])
        construction = self._construction(analysis)
        self.con.execute(
            "INSERT OR IGNORE INTO grammar_candidates(pattern,construction) "
            "VALUES(?,?)",
            (pattern, construction),
        )
        candidate = self.con.execute(
            "SELECT candidate_id,construction FROM grammar_candidates WHERE pattern=?",
            (pattern,),
        ).fetchone()
        candidate_id = candidate["candidate_id"]
        roles_json = json.dumps(analysis["roles"], ensure_ascii=False)
        evidence_type = (
            "support" if candidate["construction"] == construction else "exception"
        )
        self.con.execute(
            "INSERT OR IGNORE INTO grammar_evidence"
            "(candidate_id,sentence_id,evidence_type,example,roles_json) "
            "VALUES(?,?,?,?,?)",
            (
                candidate_id,
                record["sentence_id"],
                evidence_type,
                record["sentence"],
                roles_json,
            ),
        )
        variants = self.con.execute(
            "SELECT candidate_id,pattern FROM grammar_candidates "
            "WHERE construction=? AND pattern<>? AND support_count>=1 LIMIT 20",
            (construction, pattern),
        ).fetchall()
        variants = [
            variant for variant in variants
            if SequenceMatcher(
                a=pattern.split(),
                b=variant["pattern"].split(),
            ).ratio() >= 0.65
        ]
        for variant in variants:
            self.con.execute(
                "INSERT OR IGNORE INTO grammar_evidence"
                "(candidate_id,sentence_id,evidence_type,example,roles_json) "
                "VALUES(?,?,'variation',?,?)",
                (
                    variant["candidate_id"],
                    record["sentence_id"],
                    record["sentence"],
                    roles_json,
                ),
            )
        self.con.execute(
            "UPDATE grammar_candidates SET "
            "support_count=(SELECT COUNT(*) FROM grammar_evidence "
            "WHERE candidate_id=? AND evidence_type='support'),"
            "exception_count=(SELECT COUNT(*) FROM grammar_evidence "
            "WHERE candidate_id=? AND evidence_type='exception'),"
            "variation_count=(SELECT COUNT(*) FROM grammar_evidence "
            "WHERE candidate_id=? AND evidence_type='variation'),"
            "confidence=CAST((SELECT COUNT(*) FROM grammar_evidence "
            "WHERE candidate_id=? AND evidence_type='support') AS REAL) / "
            "(1 + (SELECT COUNT(*) FROM grammar_evidence "
            "WHERE candidate_id=? AND evidence_type='support') + "
            "(SELECT COUNT(*) FROM grammar_evidence "
            "WHERE candidate_id=? AND evidence_type='exception')),"
            "updated_at=CURRENT_TIMESTAMP WHERE candidate_id=?",
            (
                candidate_id,
                candidate_id,
                candidate_id,
                candidate_id,
                candidate_id,
                candidate_id,
                candidate_id,
            ),
        )
        for variant in variants:
            self.con.execute(
                "UPDATE grammar_candidates SET variation_count=("
                "SELECT COUNT(*) FROM grammar_evidence "
                "WHERE candidate_id=? AND evidence_type='variation'),"
                "updated_at=CURRENT_TIMESTAMP WHERE candidate_id=?",
                (variant["candidate_id"], variant["candidate_id"]),
            )

    def _nearest_grammar(self, pattern: str, exact) -> list[dict]:
        from .config import MIN_PATTERN_COUNT

        if exact:
            return [{
                "pattern": exact["pattern"],
                "construction": exact["construction"],
                "support_count": exact["support_count"],
                "exception_count": exact["exception_count"],
                "variation_count": exact["variation_count"],
                "confidence": exact["confidence"],
                "similarity": 1.0,
                "exact": True,
            }]
        rows = self.con.execute(
            "SELECT pattern,construction,support_count,exception_count,"
            "variation_count,confidence FROM grammar_candidates "
            "WHERE support_count>=?",
            (MIN_PATTERN_COUNT,),
        ).fetchall()
        hypotheses = []
        for row in rows:
            score = SequenceMatcher(
                a=pattern.split(),
                b=row["pattern"].split(),
            ).ratio()
            hypotheses.append({
                **dict(row),
                "similarity": score,
                "exact": False,
            })
        return sorted(
            (row for row in hypotheses if row["similarity"] >= 0.5),
            key=lambda row: (-row["similarity"], -row["support_count"]),
        )[:3]

    def _refresh_hypotheses(self, tokens: set[str]) -> None:
        ordered_tokens = sorted(tokens)
        for start in range(0, len(ordered_tokens), 400):
            batch = ordered_tokens[start:start + 400]
            placeholders = ",".join("?" for _ in batch)
            rows = self.con.execute(
                "SELECT token,category,sentence_hash,COUNT(*) AS evidence_count,"
                "SUM(occurrence_count) AS occurrence_count,"
                "SUM(quality_weight) AS sentence_quality "
                "FROM category_evidence_summary "
                f"WHERE token IN ({placeholders}) "
                "GROUP BY token,category,sentence_hash",
                batch,
            ).fetchall()
            categories = defaultdict(lambda: {
                "evidence_count": 0,
                "unique_sentence_count": 0,
                "occurrence_count": 0,
                "support": 0.0,
            })
            for row in rows:
                aggregate = categories[(row["token"], row["category"])]
                aggregate["evidence_count"] += row["evidence_count"]
                aggregate["unique_sentence_count"] += 1
                aggregate["occurrence_count"] += row["occurrence_count"]
                aggregate["support"] += min(1.0, row["sentence_quality"])
            totals = defaultdict(float)
            for (token, _), aggregate in categories.items():
                totals[token] += aggregate["support"]
            for (token, category), aggregate in categories.items():
                support = aggregate["support"]
                relative_support = (
                    support / totals[token] if totals[token] else 0.0
                )
                evidence_strength = 1.0 - math.exp(-support / 2.0)
                mean_quality = (
                    support / aggregate["unique_sentence_count"]
                    if aggregate["unique_sentence_count"]
                    else 0.0
                )
                confidence = (
                    relative_support * evidence_strength * mean_quality
                )
                self.con.execute(
                    "INSERT INTO category_hypotheses"
                    "(token,category,evidence_count,confidence) VALUES(?,?,?,?) "
                    "ON CONFLICT(token,category) DO UPDATE SET "
                    "evidence_count=excluded.evidence_count,"
                    "confidence=excluded.confidence,updated_at=CURRENT_TIMESTAMP",
                    (
                        token,
                        category,
                        aggregate["evidence_count"],
                        confidence,
                    ),
                )

    def _known_categories(self, tokens: set[str]) -> dict[str, list[dict]]:
        if not tokens:
            return {}
        rows = []
        token_list = sorted(tokens)
        for start in range(0, len(token_list), 400):
            batch = token_list[start:start + 400]
            placeholders = ",".join("?" for _ in batch)
            rows.extend(self.con.execute(
                "SELECT token,category,evidence_count,confidence "
                "FROM category_hypotheses "
                f"WHERE token IN ({placeholders}) AND confidence>=0.02 "
                "ORDER BY confidence DESC",
                batch,
            ).fetchall())
        result = defaultdict(list)
        for row in rows:
            result[row["token"]].append({
                "category": row["category"],
                "evidence_count": row["evidence_count"],
                "confidence": row["confidence"],
                "source": "observed",
                "confidence_type": "heuristic_evidence_score",
            })
        return result

    def _successor_category_support(
        self, predecessor_tokens: set[str] | list[str]
    ) -> dict[tuple[str, str], float]:
        if not predecessor_tokens:
            return {}
        ordered_tokens = sorted(set(predecessor_tokens))
        placeholders = ",".join("?" for _ in ordered_tokens)
        rows = self.con.execute(
            "SELECT observations.token, hypotheses.category,"
            "SUM(observations.count * hypotheses.confidence) AS support "
            "FROM context_counts observations "
            "JOIN category_hypotheses hypotheses "
            "ON hypotheses.token=observations.context_token "
            "WHERE observations.token IN (" + placeholders + ") "
            "AND observations.relation='right' AND observations.distance=1 "
            "GROUP BY observations.token,hypotheses.category",
            ordered_tokens,
        ).fetchall()
        return {
            (row["token"], row["category"]): row["support"]
            for row in rows
        }

    @staticmethod
    def _local_candidate_signature(
        token: str, known_categories: list[dict]
    ) -> tuple:
        closed_class = tuple(sorted(
            category
            for category, lexicon in (
                ("DETERMINER", DETERMINERS),
                ("AUXILIARY", AUXILIARIES),
                ("PREPOSITION", PREPOSITIONS),
                ("PRONOUN", PRONOUNS),
                ("CONJUNCTION", CONJUNCTIONS),
                ("NEGATION", NEGATIONS),
                ("ADJECTIVE", ADJECTIVES),
                ("VERB", VERBS),
            )
            if token in lexicon
        ))
        morphology = (
            token.endswith("ly"),
            token.endswith(ADJECTIVE_SUFFIXES),
            token.endswith(("ing", "ed")),
            token.endswith(NOUN_SUFFIXES),
            token.endswith("s") and len(token) > 3,
        )
        observed = tuple(sorted(
            (row["category"], row["confidence"])
            for row in known_categories
        ))
        return closed_class, morphology, observed

    def _local_candidates(
        self,
        words: list[dict],
        known: dict[str, list[dict]],
        successor_category_support: dict[tuple[str, str], float] | None = None,
    ) -> dict[int, list[dict]]:
        candidates = defaultdict(dict)
        local_categories = defaultdict(set)

        def closed_class_categories(token: str) -> set[str]:
            categories = set()
            if token in DETERMINERS:
                categories.add("DETERMINER")
            if token in AUXILIARIES:
                categories.add("AUXILIARY")
            if token in PREPOSITIONS:
                categories.add("PREPOSITION")
            if token in PRONOUNS:
                categories.add("PRONOUN")
            if token in CONJUNCTIONS:
                categories.add("CONJUNCTION")
            if token in NEGATIONS:
                categories.add("NEGATION")
            if token in ADJECTIVES:
                categories.add("ADJECTIVE")
            if token in VERBS:
                categories.add("VERB")
            return categories

        def add(index: int, category: str, confidence: float, evidence: str) -> None:
            token_index = words[index]["token_index"]
            current = candidates[token_index].get(category)
            if current is None or confidence > current["confidence"]:
                candidates[token_index][category] = self._inferred(
                    category,
                    confidence,
                    evidence,
                )
            local_categories[index].add(category)

        def categories_at(index: int) -> set[str]:
            if not 0 <= index < len(words):
                return set()
            token = words[index]["normalized"]
            observed = closed_class_categories(token) | {
                row["category"]
                for row in known.get(token, [])
                if row["confidence"] >= (
                    0.02 if row["category"] == "PRONOUN" else 0.05
                )
            }
            return observed | local_categories[index]

        def category_strength(index: int, category: str) -> float:
            if not 0 <= index < len(words):
                return 0.0
            token = words[index]["normalized"]
            static_strength = 0.75 if category in closed_class_categories(token) else 0.0
            observed = max(
                (
                    row["confidence"]
                    for row in known.get(token, [])
                    if row["category"] == category
                ),
                default=0.0,
            )
            inferred = candidates[words[index]["token_index"]].get(category)
            return max(
                static_strength,
                observed,
                inferred["confidence"] if inferred else 0.0,
            )

        def observed_category_strength(index: int, category: str) -> float:
            if not 0 <= index < len(words):
                return 0.0
            token = words[index]["normalized"]
            static_strength = 0.75 if category in closed_class_categories(token) else 0.0
            observed_strength = max(
                (
                    row["confidence"]
                    for row in known.get(token, [])
                    if row["category"] == category
                ),
                default=0.0,
            )
            return max(static_strength, observed_strength)

        if successor_category_support is None:
            predecessor_tokens = {
                item["normalized"] for item in words[:-1]
            }
            successor_category_support = self._successor_category_support(
                predecessor_tokens
            )

        for index, item in enumerate(words):
            token = item["normalized"]
            if token in DETERMINERS:
                add(index, "DETERMINER", 0.82, "closed-class determiner")
            if token in AUXILIARIES:
                add(index, "AUXILIARY", 0.82, "closed-class auxiliary")
            if token in PREPOSITIONS:
                add(index, "PREPOSITION", 0.82, "closed-class preposition")
            if token in PRONOUNS:
                add(index, "PRONOUN", 0.82, "closed-class pronoun")
            if token in CONJUNCTIONS:
                add(index, "CONJUNCTION", 0.82, "closed-class conjunction")
            if token in NEGATIONS:
                add(index, "NEGATION", 0.82, "closed-class negation")
            if token in ADJECTIVES:
                add(index, "ADJECTIVE", 0.72, "closed-class adjective")
            if token in VERBS:
                add(index, "VERB", 0.72, "closed-class verb")
            if token.endswith("ly"):
                add(index, "ADVERB", 0.35, "adverb morphology")
            if token.endswith(ADJECTIVE_SUFFIXES):
                add(index, "ADJECTIVE", 0.32, "adjective morphology")
            if token.endswith(("ing", "ed")):
                add(index, "VERB", 0.30, "verb morphology")
            if token.endswith(NOUN_SUFFIXES):
                add(index, "NOUN", 0.30, "noun morphology")
            if token.endswith("s") and len(token) > 3:
                verb_strength = max(
                    (
                        row["confidence"]
                        for row in known.get(token, [])
                        if row["category"] in {"VERB", "AUXILIARY"}
                    ),
                    default=0.0,
                )
                if verb_strength < 0.25:
                    add(index, "NOUN", 0.30, "plural morphology")

        for index, item in enumerate(words):
            previous = categories_at(index - 1)
            following = categories_at(index + 1)
            following_two = categories_at(index + 2)
            at_start = index == 0
            at_end = index == len(words) - 1

            if token.endswith("ly"):
                candidates[words[index]["token_index"]].pop("NOUN", None)
                candidates[words[index]["token_index"]].pop("VERB", None)
                local_categories[index].discard("NOUN")
                local_categories[index].discard("VERB")
                add(index, "ADVERB", 0.68, "adverb morphology and suffix")

            if at_start and "DETERMINER" in closed_class_categories(token):
                add(index, "DETERMINER", 0.82, "initial closed-class determiner")
            if at_start and "VERB" in following:
                add(index, "NOUN", 0.68, "initial subject before predicate")
            if at_start and "VERB" in following and token.endswith("s"):
                add(index, "NOUN", 0.72, "plural subject before predicate")

            if index > 0 and "ADVERB" in categories_at(index - 1):
                if "NOUN" in following or "ADJECTIVE" in following:
                    add(index, "ADJECTIVE", 0.68, "adverb-adjective-noun sequence")
                    candidates[words[index]["token_index"]].pop("VERB", None)
                    candidates[words[index]["token_index"]].pop("NOUN", None)
                    local_categories[index].discard("VERB")
                    local_categories[index].discard("NOUN")
                elif not at_end:
                    add(index, "ADJECTIVE", 0.62, "adverb-modifier context")
                    candidates[words[index]["token_index"]].pop("VERB", None)
                    local_categories[index].discard("VERB")

            if index > 0 and "DETERMINER" in previous:
                if "NOUN" in following:
                    candidates[words[index]["token_index"]].pop("VERB", None)
                    candidates[words[index]["token_index"]].pop("NOUN", None)
                    local_categories[index].discard("VERB")
                    local_categories[index].discard("NOUN")
                    add(index, "ADJECTIVE", 0.68, "determiner-modifier-noun sequence")
                elif "VERB" in following:
                    candidates[words[index]["token_index"]].pop("ADJECTIVE", None)
                    candidates[words[index]["token_index"]].pop("VERB", None)
                    local_categories[index].discard("ADJECTIVE")
                    local_categories[index].discard("VERB")
                    add(index, "NOUN", 0.68, "determiner-subject-predicate sequence")

            if index > 0 and "DETERMINER" in previous:
                if "NOUN" in following:
                    add(index, "ADJECTIVE", 0.68, "determiner-modifier-noun sequence")

            if (
                index > 0
                and "ADJECTIVE" in previous
                and not at_end
            ):
                add(index, "NOUN", 0.68, "adjective-noun-predicate sequence")

            if (
                index > 0
                and "ADJECTIVE" in previous
                and at_end
            ):
                add(index, "NOUN", 0.62, "adjective-noun final position")

            if (
                index > 0
                and "NOUN" in previous
                and at_end
                and not category_strength(index - 1, "PRONOUN")
            ):
                add(index, "VERB", 0.68, "subject-predicate context")

            if (
                index > 0
                and previous & {"NOUN", "PRONOUN"}
                and "DETERMINER" not in previous
                and "ADVERB" not in previous
                and following & {"NOUN", "DETERMINER", "ADJECTIVE"}
            ):
                add(index, "VERB", 0.72, "subject-predicate-object context")

            if (
                index > 0
                and previous & {"NOUN", "PRONOUN"}
                and (
                    "PREPOSITION" in following
                    or "ADVERB" in following
                )
            ):
                add(index, "VERB", 0.68, "subject-predicate-complement context")

            if index > 0 and "AUXILIARY" in previous and at_end:
                add(index, "ADJECTIVE", 0.68, "auxiliary-adjective complement")

            if (
                index > 0
                and "VERB" in previous
                and "NOUN" in following
            ):
                add(index, "ADJECTIVE", 0.62, "verb-adjective-object modifier context")

            if "DETERMINER" in previous:
                if "NOUN" in following:
                    add(index, "ADJECTIVE", 0.62, "determiner-modifier-noun context")
                elif following & {"VERB", "AUXILIARY"} or at_end:
                    add(index, "NOUN", 0.58, "determiner-predicate context")
                else:
                    add(index, "NOUN", 0.32, "determiner context")

            if "PREPOSITION" in previous:
                add(index, "NOUN", 0.48, "preposition-object context")

            if "NOUN" in following:
                if at_start:
                    if category_strength(index + 1, "NOUN") >= 0.20:
                        add(index, "DETERMINER", 0.75, "initial nominal-phrase context")
                else:
                    if (
                        observed_category_strength(index, "DETERMINER") >= 0.15
                        and category_strength(index + 1, "NOUN") >= 0.20
                    ):
                        add(index, "DETERMINER", 0.75, "observed determiner-noun context")
                    observed_modifier_strength = max(
                        observed_category_strength(index - 1, "DETERMINER"),
                        observed_category_strength(index - 1, "ADJECTIVE"),
                    )
                    observed_subject_strength = max(
                        observed_category_strength(index - 1, "NOUN"),
                        observed_category_strength(index - 1, "PRONOUN"),
                    )
                    modifier_strength = max(
                        category_strength(index - 1, "DETERMINER"),
                        category_strength(index - 1, "ADJECTIVE"),
                    )
                    subject_strength = max(
                        category_strength(index - 1, "NOUN"),
                        category_strength(index - 1, "PRONOUN"),
                    )
                    if observed_subject_strength > observed_modifier_strength + 0.03 and (
                        token.endswith(("s", "ed", "ing"))
                        or "PRONOUN" in previous
                    ):
                        add(index, "VERB", 0.62, "subject-predicate-object context")
                    elif observed_modifier_strength > observed_subject_strength + 0.03:
                        add(index, "ADJECTIVE", 0.58, "modifier-noun context")
                    elif subject_strength > modifier_strength + 0.03 and (
                        token.endswith(("s", "ed", "ing"))
                        or "PRONOUN" in previous
                    ):
                        add(index, "VERB", 0.60, "subject-predicate-object context")
                    elif modifier_strength:
                        add(index, "ADJECTIVE", 0.58, "modifier-noun context")
                    elif (
                        category_strength(index + 1, "NOUN") >= 0.20
                        and observed_category_strength(index, "PREPOSITION") < 0.20
                        and (
                            not previous
                            or previous & {"VERB", "AUXILIARY"}
                        )
                    ):
                        add(index, "DETERMINER", 0.58, "predicate nominal-phrase context")

            if "DETERMINER" in following:
                if previous & {"NOUN", "PRONOUN"}:
                    observed_auxiliary_strength = observed_category_strength(
                        index, "AUXILIARY"
                    )
                    observed_verb_strength = observed_category_strength(index, "VERB")
                    if observed_auxiliary_strength > observed_verb_strength + 0.03:
                        add(index, "AUXILIARY", 0.55, "subject-auxiliary-object context")
                    else:
                        add(index, "VERB", 0.62, "subject followed by object phrase")
                elif previous & {"VERB", "AUXILIARY"}:
                    add(index, "PREPOSITION", 0.52, "predicate followed by noun phrase")
                elif at_start or (index == 1 and "NOUN" in categories_at(0)):
                    add(index, "VERB", 0.48, "initial predicate before object phrase")
                elif at_start:
                    add(index, "VERB", 0.40, "initial predicate before object phrase")

            previous_verb_strength = category_strength(index - 1, "VERB")
            previous_auxiliary_strength = category_strength(index - 1, "AUXILIARY")
            if previous & {"VERB", "AUXILIARY"}:
                if (
                    "VERB" in previous
                    and at_end
                    and not token.endswith("ly")
                ):
                    add(index, "NOUN", 0.68, "predicate-object context")
                if previous_verb_strength > previous_auxiliary_strength + 0.03:
                    add(index, "ADVERB", 0.65, "post-predicate modifier context")
                    if previous_auxiliary_strength:
                        add(index, "ADJECTIVE", 0.38, "alternative predicate-complement context")
                elif previous_auxiliary_strength > previous_verb_strength + 0.03:
                    current_adjective_strength = max(
                        (
                            row["confidence"]
                            for row in known.get(item["normalized"], [])
                            if row["category"] == "ADJECTIVE"
                        ),
                        default=0.0,
                    )
                    current_verb_strength = max(
                        (
                            row["confidence"]
                            for row in known.get(item["normalized"], [])
                            if row["category"] == "VERB"
                        ),
                        default=0.0,
                    )
                    if (
                        current_adjective_strength
                        > current_verb_strength + 0.03
                    ):
                        add(
                            index,
                            "ADJECTIVE",
                            0.62,
                            "supported predicate-complement context",
                        )
                        add(
                            index,
                            "VERB",
                            0.45,
                            "alternative auxiliary-verb context",
                        )
                    elif token.endswith("ing") and current_verb_strength < 0.20:
                        add(
                            index,
                            "ADJECTIVE",
                            0.62,
                            "participial predicate-complement context",
                        )
                        add(
                            index,
                            "VERB",
                            0.50,
                            "alternative auxiliary-verb context",
                        )
                    elif token.endswith(("ed", "ing")) or current_verb_strength >= 0.20:
                        add(index, "VERB", 0.58, "auxiliary-verb sequence")
                        add(index, "ADJECTIVE", 0.38, "alternative predicate-complement context")
                    else:
                        add(index, "ADJECTIVE", 0.62, "predicate-complement context")
                        if previous_verb_strength:
                            add(index, "ADVERB", 0.42, "alternative post-predicate modifier context")
                else:
                    add(index, "ADJECTIVE", 0.48, "uncertain predicate-complement context")
                    add(index, "ADVERB", 0.48, "uncertain post-predicate modifier context")

                if "VERB" in previous:
                    if following & {"NOUN", "DETERMINER"}:
                        add(index, "NOUN", 0.52, "predicate-object context")
                    elif (
                        at_end
                        and previous_verb_strength >= previous_auxiliary_strength
                        and not following & {"NOUN", "DETERMINER", "PRONOUN"}
                    ):
                        add(index, "ADVERB", 0.60, "post-predicate modifier context")
                    elif (
                        at_end
                        and previous_verb_strength >= 0.25
                        and previous_auxiliary_strength < 0.35
                    ):
                        add(index, "ADVERB", 0.65, "post-predicate modifier context")

                predecessor = words[index - 1]["normalized"] if index else None
                if (
                    predecessor
                    and "AUXILIARY" in previous
                    and previous_auxiliary_strength >= 0.45
                    and previous_auxiliary_strength > previous_verb_strength
                ):
                    adjective_support = successor_category_support.get(
                        (predecessor, "ADJECTIVE"), 0.0
                    )
                    verb_support = successor_category_support.get(
                        (predecessor, "VERB"), 0.0
                    )
                    total_support = adjective_support + verb_support
                    if total_support >= 1.0:
                        for category, support in (
                            ("ADJECTIVE", adjective_support),
                            ("VERB", verb_support),
                        ):
                            if support:
                                ratio = support / total_support
                                add(
                                    index,
                                    category,
                                    0.45 + 0.30 * ratio,
                                    "learned predicate-successor category distribution",
                                )

            if at_start and following & {"AUXILIARY", "VERB"}:
                add(index, "PRONOUN", 0.58, "subject-predicate context")
            if "PREPOSITION" in following and at_start:
                add(index, "PRONOUN", 0.48, "subject-complement context")

            if "DETERMINER" in following and "NOUN" in following_two and at_start:
                add(index, "DETERMINER", 0.58, "coordinated determiner-noun context")

        return {
            token_index: list(category_candidates.values())
            for token_index, category_candidates in candidates.items()
        }

    @staticmethod
    def _inferred(category: str, confidence: float, evidence: str) -> dict:
        return {
            "category": category,
            "evidence_count": 0,
            "confidence": confidence,
            "source": "inferred",
            "confidence_type": "local_context_heuristic",
            "evidence": evidence,
        }

    def _sentence_type(self, sentence: str, analysis_tokens: list[dict]) -> tuple[str, float, str]:
        stripped = sentence.rstrip()
        if stripped.endswith("?"):
            return "question", 1.0, "question mark"
        first = next((item for item in analysis_tokens if item["is_word"]), None)
        first_categories = {
            row["category"] for row in first["categories"]
        } if first else set()
        has_negation = any(
            category["category"] == "NEGATION"
            for item in analysis_tokens
            for category in item["categories"]
        )
        if has_negation:
            if first_categories & {"VERB", "AUXILIARY"}:
                return "negated_command", 0.65, "initial predicate candidate and learned negation"
            return "negated_statement", 0.75, "learned post-auxiliary negation context"
        if stripped.endswith("!"):
            if "VERB" in first_categories:
                return "command", 0.7, "exclamation punctuation and first-token verb candidate"
            word_tokens = [
                item for item in analysis_tokens if item["is_word"]
            ]
            if len(word_tokens) >= 3 and any(
                row["category"] == "DETERMINER"
                for row in word_tokens[1]["categories"]
            ):
                return "command", 0.45, "imperative-like unknown followed by determiner"
            return "exclamation", 0.7, "exclamation punctuation without an initial verb candidate"
        if first and first["categories"] and first["categories"][0]["category"] == "VERB":
            return "command", 0.45, "inferred initial verb"
        return "statement", 0.65, "declarative surface form"

    def _top_category(self, item: dict) -> str:
        if not item["categories"]:
            return "WORD"
        return item["categories"][0]["category"]

    def _main_verb_index(self, analysis_tokens: list[dict]) -> int | None:
        word_items = [
            (index, item)
            for index, item in enumerate(analysis_tokens)
            if item["is_word"]
        ]
        modal_or_support_auxiliaries = {
            "can", "could", "did", "do", "does", "had", "has", "have",
            "may", "might", "must", "shall", "should", "will", "would",
        }
        for local_index, (surface_index, item) in enumerate(word_items):
            auxiliary = item["text"].casefold()
            if auxiliary not in AUXILIARIES:
                continue
            for candidate_index in range(
                local_index + 1,
                min(len(word_items), local_index + 5),
            ):
                _, candidate = word_items[candidate_index]
                surface = candidate["text"].casefold()
                if (
                    surface in AUXILIARIES
                    or surface in NEGATIONS
                    or surface.endswith("ly")
                ):
                    continue
                category = self._top_category(candidate)
                followed_by_agent = (
                    candidate_index + 1 < len(word_items)
                    and word_items[candidate_index + 1][1]["text"].casefold()
                    == "by"
                )
                if (
                    surface in VERBS
                    or category == "VERB"
                    or (
                        surface.endswith("ing")
                        and (
                            category != "ADJECTIVE"
                            or (
                                candidate_index + 1 < len(word_items)
                                and self._top_category(
                                    word_items[candidate_index + 1][1]
                                ) in {"ADVERB", "DETERMINER", "NOUN"}
                            )
                        )
                    )
                    or (surface.endswith("ed") and followed_by_agent)
                    or (
                        auxiliary in modal_or_support_auxiliaries
                        and category not in {
                            "ADJECTIVE",
                            "DETERMINER",
                            "PREPOSITION",
                            "PRONOUN",
                        }
                    )
                ):
                    return word_items[candidate_index][0]
                break
            return surface_index
        for surface_index, item in word_items:
            category = self._top_category(item)
            surface = item["text"].casefold()
            if surface in VERBS or category == "VERB":
                return surface_index
        for surface_index, item in word_items:
            surface = item["text"].casefold()
            if surface.endswith(("ing", "ed")):
                return surface_index
        return None

    def _predicate_start_local(
        self,
        word_items: list[tuple[int, dict]],
        verb_local: int,
    ) -> int:
        start = verb_local
        while start > 0:
            previous = word_items[start - 1][1]
            category = self._top_category(previous)
            surface = previous["text"].casefold()
            if (
                category in {"AUXILIARY", "ADVERB", "NEGATION"}
                or surface in NEGATIONS
                or surface.endswith("ly")
            ):
                start -= 1
                continue
            break
        return start

    def _set_structural_category(
        self,
        item: dict,
        category: str,
        confidence: float,
        evidence: str,
    ) -> None:
        confidence = min(confidence, 0.65)
        candidate = next(
            (
                row for row in item["categories"]
                if row["category"] == category
            ),
            None,
        )
        if candidate is None:
            candidate = self._inferred(category, confidence, evidence)
            item["categories"].append(candidate)
        candidate["contextual_confidence"] = confidence
        candidate["contextual_evidence"] = evidence
        for row in item["categories"]:
            if row is not candidate:
                row.pop("contextual_preferred", None)
        candidate["contextual_preferred"] = True
        if candidate.get("source") == "inferred":
            candidate["confidence_type"] = "structural_context_heuristic"
        item["categories"].sort(
            key=lambda row: (
                bool(row.get("contextual_preferred")),
                row.get("contextual_confidence", row["confidence"])
                if row.get("contextual_preferred")
                else max(
                    row["confidence"],
                    row.get("contextual_confidence", 0.0),
                ),
            ),
            reverse=True,
        )
        weights = [
            row.get("contextual_confidence", row["confidence"])
            if row.get("contextual_preferred")
            else max(row["confidence"], row.get("contextual_confidence", 0.0))
            for row in item["categories"]
        ]
        total = sum(weights)
        for row, weight in zip(item["categories"], weights):
            row["category_probability"] = weight / total if total else 0.0
        item["probability_scope"] = (
            "normalized across listed contextual hypotheses; not probability of truth"
        )

    def _refine_structural_categories(
        self,
        analysis_tokens: list[dict],
    ) -> None:
        word_items = [
            (index, item)
            for index, item in enumerate(analysis_tokens)
            if item["is_word"]
        ]
        if not word_items:
            return
        verb_index = self._main_verb_index(analysis_tokens)

        if verb_index is not None:
            verb_local = next(
                position
                for position, (surface_index, _) in enumerate(word_items)
                if surface_index == verb_index
            )
            subject_end = self._predicate_start_local(word_items, verb_local)
            subject_items = word_items[:subject_end]
            head_index = next(
                (
                    surface_index
                    for surface_index, item in reversed(subject_items)
                    if self._top_category(item) not in {
                        "DETERMINER",
                        "AUXILIARY",
                        "PREPOSITION",
                        "CONJUNCTION",
                        "NEGATION",
                    }
                    and item["text"].casefold() not in PRONOUNS
                    and item["text"].casefold() != "both"
                    and item["text"].casefold() not in DEGREE_ADVERBS
                    and not item["text"].casefold().endswith("ly")
                ),
                None,
            )
            if head_index is not None:
                head_item = analysis_tokens[head_index]
                self._set_structural_category(
                    head_item,
                    "NOUN",
                    0.65,
                    "rightmost content word as subject noun-phrase head",
                )
                for surface_index, modifier in subject_items:
                    if surface_index == head_index:
                        break
                    token = modifier["text"].casefold()
                    if (
                        token in DETERMINERS
                        or token in PRONOUNS
                        or token in PREPOSITIONS
                        or token in NEGATIONS
                    ):
                        continue
                    if token == "both":
                        self._set_structural_category(
                            modifier,
                            "DETERMINER",
                            0.62,
                            "quantifier before noun-phrase head",
                        )
                        continue
                    if token in DEGREE_ADVERBS or token.endswith("ly"):
                        self._set_structural_category(
                            modifier,
                            "ADVERB",
                            0.62,
                            "degree or manner modifier in noun phrase",
                        )
                    elif len(word_items) > 1:
                        self._set_structural_category(
                            modifier,
                            "ADJECTIVE",
                            0.62,
                            "pre-head modifier in noun phrase",
                        )
            elif subject_items:
                surface_index, fallback_head = subject_items[-1]
                if self._top_category(fallback_head) not in {
                    "PRONOUN",
                    "DETERMINER",
                }:
                    self._set_structural_category(
                        fallback_head,
                        "NOUN",
                        0.65,
                        "noun head of subject noun phrase",
                    )

            verb_item = analysis_tokens[verb_index]
            if self._top_category(verb_item) not in {"AUXILIARY"}:
                self._set_structural_category(
                    verb_item,
                    "VERB",
                    0.76,
                    "main predicate verb",
                )

            object_start = verb_local + 1
            copular_predicate = (
                analysis_tokens[verb_index]["text"].casefold()
                in COPULAR_FORMS
            )
            if copular_predicate:
                object_start = len(word_items)
            elif self._top_category(analysis_tokens[verb_index]) == "AUXILIARY":
                for index in range(verb_local + 1, len(word_items)):
                    candidate_surface = word_items[index][1]["text"].casefold()
                    if (
                        candidate_surface in VERBS
                        or candidate_surface.endswith(("ing", "ed"))
                    ):
                        object_start = index + 1
                        break
            while object_start < len(word_items):
                _, object_item = word_items[object_start]
                category = self._top_category(object_item)
                surface = object_item["text"].casefold()
                if category in {"ADVERB"} or surface.endswith("ly"):
                    object_start += 1
                    continue
                if category == "PREPOSITION" or surface in PREPOSITIONS:
                    break
                break
            if object_start < len(word_items):
                while object_start < len(word_items):
                    object_surface_index, candidate = word_items[object_start]
                    candidate_category = self._top_category(candidate)
                    candidate_surface = candidate["text"].casefold()
                    if (
                        object_start == len(word_items) - 1
                        and candidate_category not in {
                            "DETERMINER",
                            "PREPOSITION",
                            "AUXILIARY",
                            "CONJUNCTION",
                        }
                        and not candidate_surface.endswith("ly")
                    ):
                        self._set_structural_category(
                            candidate,
                            "NOUN",
                            0.65,
                            "head noun of final object noun phrase",
                        )
                        object_start += 1
                        continue
                    if candidate_surface in DETERMINERS:
                        object_start += 1
                        continue
                    if candidate_category in {"AUXILIARY", "PREPOSITION"}:
                        object_start += 1
                        continue
                    if (
                        object_start + 1 < len(word_items)
                        and word_items[object_start + 1][1]["text"].casefold()
                        in DETERMINERS | CONJUNCTIONS
                    ):
                        self._set_structural_category(
                            candidate,
                            "NOUN",
                            0.65,
                            "noun phrase head before coordinated or following phrase",
                        )
                        object_start += 1
                        continue
                    if candidate_category in {"VERB"} and candidate_surface not in DETERMINERS:
                        object_start += 1
                        continue
                    if candidate_category in {"ADVERB", "ADV"}:
                        object_start += 1
                        continue
                    if candidate_category in {"ADJECTIVE"}:
                        object_start += 1
                        continue
                    if candidate_category in {"NOUN", "PRONOUN"} or (
                        candidate_category not in {
                            "DETERMINER",
                            "CONJUNCTION",
                            "NEGATION",
                        }
                    ):
                        self._set_structural_category(
                            candidate,
                            "NOUN",
                            0.65,
                            "head noun of object noun phrase",
                        )
                    object_start += 1
        else:
            head_index = next(
                (
                    surface_index
                    for surface_index, item in reversed(word_items)
                    if self._top_category(item) not in {
                        "DETERMINER",
                        "AUXILIARY",
                        "PREPOSITION",
                        "CONJUNCTION",
                        "NEGATION",
                    }
                    and item["text"].casefold() not in PRONOUNS
                    and item["text"].casefold() != "both"
                    and item["text"].casefold() not in DEGREE_ADVERBS
                    and not item["text"].casefold().endswith("ly")
                ),
                None,
            )
            if head_index is not None:
                self._set_structural_category(
                    analysis_tokens[head_index],
                    "NOUN",
                    0.60,
                    "rightmost content word as noun-phrase head",
                )
                for surface_index, modifier in word_items:
                    if surface_index == head_index:
                        break
                    token = modifier["text"].casefold()
                    if (
                        token in DETERMINERS
                        or token in PRONOUNS
                        or token in PREPOSITIONS
                    ):
                        continue
                    self._set_structural_category(
                        modifier,
                        "ADVERB" if token in DEGREE_ADVERBS or token.endswith("ly")
                        else "ADJECTIVE",
                        0.58,
                        "pre-head modifier in noun phrase fragment",
                    )

    def _roles(self, analysis_tokens: list[dict]) -> dict:
        word_items = [
            (index, item)
            for index, item in enumerate(analysis_tokens)
            if item["is_word"]
        ]
        if not word_items:
            return {
                "subject": [],
                "predicate": [],
                "object": [],
                "direct_object": [],
                "indirect_object": [],
                "noun_phrases": [],
                "predicate_head": [],
                "auxiliary_chain": [],
                "voice": "unknown",
                "passive_patient": [],
                "passive_agent": [],
            }
        word_surface = [item["text"].casefold() for _, item in word_items]
        tags = [
            item["categories"][0]["category"] if item["categories"] else "WORD"
            for _, item in word_items
        ]
        predicate_index = self._main_verb_index(analysis_tokens)
        if predicate_index is None:
            return {
                "subject": [],
                "predicate": [],
                "object": [],
                "direct_object": [],
                "indirect_object": [],
                "noun_phrases": [],
                "predicate_head": [],
                "auxiliary_chain": [],
                "voice": "unknown",
                "passive_patient": [],
                "passive_agent": [],
            }
        surface = [item["text"] for _, item in word_items]
        verb_local = next(
            local
            for local, (surface_index, _) in enumerate(word_items)
            if surface_index == predicate_index
        )
        predicate_start = self._predicate_start_local(word_items, verb_local)
        subject_end = predicate_start
        subject = surface[:subject_end]

        passive_by_index = next(
            (
                index
                for index in range(verb_local + 1, len(surface))
                if surface[index].casefold() == "by"
            ),
            None,
        )
        has_be_auxiliary = any(
            token.casefold() in COPULAR_FORMS
            for token in surface[predicate_start:verb_local]
        )
        passive = (
            passive_by_index is not None
            and has_be_auxiliary
            and not surface[verb_local].casefold().endswith("ing")
        )
        copular_predicate = surface[verb_local].casefold() in COPULAR_FORMS
        passive_agent = (
            surface[passive_by_index + 1:]
            if passive
            else []
        )
        object_spans = []
        object_start = verb_local + 1
        pending_determiner = None
        while (
            object_start < len(word_items)
            and not passive
            and not copular_predicate
        ):
            candidate_category = tags[object_start]
            candidate_surface = surface[object_start]
            if candidate_surface.casefold() in PREPOSITIONS:
                break
            if candidate_category in {"ADVERB", "ADV"}:
                object_start += 1
                continue
            if candidate_surface.casefold() in DETERMINERS:
                if pending_determiner is None:
                    pending_determiner = object_start
                object_start += 1
                continue
            if candidate_category in {"ADJECTIVE"}:
                span_start = (
                    pending_determiner
                    if pending_determiner is not None
                    else object_start
                )
                for index in range(object_start + 1, len(word_items)):
                    if tags[index] in {"NOUN", "PRONOUN"}:
                        object_spans.append(surface[span_start:index + 1])
                        object_start = index + 1
                        pending_determiner = None
                        break
                    if tags[index] in {"VERB", "AUXILIARY", "PREPOSITION"}:
                        object_start = index
                        break
                else:
                    object_start = len(word_items)
                continue
            if candidate_category in {"NOUN", "PRONOUN"}:
                span_start = (
                    pending_determiner
                    if pending_determiner is not None
                    else object_start
                )
                span_end = object_start + 1
                while (
                    span_end < len(word_items)
                    and tags[span_end] in {"ADJECTIVE", "NOUN"}
                ):
                    span_end += 1
                object_spans.append(surface[span_start:span_end])
                object_start = span_end
                pending_determiner = None
                continue
            object_start += 1

        object_spans = [
            span for span in object_spans
            if span
        ]
        direct_object = object_spans[-1] if object_spans else []
        indirect_object = object_spans[0] if len(object_spans) > 1 else []
        objects = direct_object if len(object_spans) == 1 else [
            token
            for span in object_spans
            for token in span
        ]
        predicate = surface[predicate_start:]
        noun_phrases = []
        subject_np = subject
        if subject_np:
            noun_phrases.append({
                "role": "subject",
                "tokens": subject_np,
                "head": subject_np[-1] if subject_np else None,
            })
        for span in object_spans:
            noun_phrases.append({
                "role": "object",
                "tokens": span,
                "head": span[-1] if span else None,
            })
        if passive_agent:
            noun_phrases.append({
                "role": "passive_agent",
                "tokens": passive_agent,
                "head": passive_agent[-1],
            })
        predicate_head_surface = surface[verb_local]
        predicate_head = [predicate_head_surface]
        auxiliary_chain = [
            surface[index]
            for index in range(predicate_start, verb_local)
            if tags[index] == "AUXILIARY"
        ]
        return {
            "subject": subject,
            "predicate": predicate,
            "object": objects,
            "direct_object": direct_object,
            "indirect_object": indirect_object,
            "noun_phrases": noun_phrases,
            "predicate_head": predicate_head,
            "auxiliary_chain": auxiliary_chain,
            "voice": "passive" if passive else "active",
            "passive_patient": subject if passive else [],
            "passive_agent": passive_agent,
        }

    @staticmethod
    def _phrase_hypotheses(roles: dict, analysis_tokens: list[dict]) -> list[dict]:
        token_by_surface = {
            item["text"]: item
            for item in analysis_tokens
            if item["is_word"]
        }
        hypotheses = []
        for role, hypothesis in (
            ("subject", "NOUN_PHRASE"),
            ("predicate", "VERB_PHRASE"),
            ("object", "NOUN_PHRASE"),
        ):
            phrase = roles[role]
            if not phrase:
                continue
            confidences = [
                (
                    token_by_surface[token]["categories"][0].get(
                        "contextual_confidence",
                        token_by_surface[token]["categories"][0]["confidence"],
                    )
                    if token_by_surface[token]["categories"][0].get(
                        "contextual_preferred"
                    )
                    else token_by_surface[token]["categories"][0]["confidence"]
                )
                for token in phrase
                if token in token_by_surface and token_by_surface[token]["categories"]
            ]
            hypotheses.append({
                "role": role,
                "hypothesis": hypothesis,
                "tokens": phrase,
                "confidence": (
                    sum(confidences) / len(confidences) if confidences else 0.0
                ),
                "interpretation": "Position-based phrase candidate.",
            })
        return hypotheses

    def _construction(self, analysis: dict) -> str:
        if analysis["sentence_type"] == "question":
            return "QUESTION"
        if analysis["sentence_type"] == "command":
            return "COMMAND"
        if analysis["sentence_type"] == "negated_command":
            return "NEGATED_COMMAND"
        if analysis["sentence_type"] == "negated_statement":
            return "NEGATED_STATEMENT"
        if analysis["roles"]["object"]:
            return "SUBJECT_PREDICATE_OBJECT"
        if analysis["roles"]["predicate"]:
            return "SUBJECT_PREDICATE"
        return "UNRESOLVED"

    @staticmethod
    def _grammar_signature(analysis_tokens: list[dict]) -> str:
        parts = []
        for item in analysis_tokens:
            if not item["is_word"]:
                parts.append(item["text"])
            elif item["categories"]:
                category = item["categories"][0]["category"]
                parts.append(CATEGORY_ABBREVIATIONS.get(category, category))
            else:
                parts.append("WORD")
        while parts and parts[-1] in {".", "?", "!"}:
            parts.pop()
        return " ".join(parts)

    def _initial_context_profiles(self, tokens: set[str]) -> dict[str, dict[str, int]]:
        result = defaultdict(dict)
        ordered_tokens = sorted(tokens)
        for start in range(0, len(ordered_tokens), 400):
            batch = ordered_tokens[start:start + 400]
            placeholders = ",".join("?" for _ in batch)
            rows = self.con.execute(
                "SELECT initial.normalized AS token,following.normalized,"
                "COUNT(*) AS count FROM sentence_tokens initial "
                "JOIN sentence_tokens following "
                "ON following.sentence_id=initial.sentence_id "
                "AND following.word_position=initial.word_position+1 "
                "WHERE initial.normalized IN (" + placeholders + ") "
                "AND initial.is_sentence_initial=1 "
                "GROUP BY initial.normalized,following.normalized",
                batch,
            ).fetchall()
            for row in rows:
                result[row["token"]][row["normalized"]] = row["count"]
        return {token: dict(contexts) for token, contexts in result.items()}

    def _known_category_names(self, tokens: set[str], category: str) -> set[str]:
        if not tokens:
            return set()
        rows = []
        token_list = sorted(tokens)
        for start in range(0, len(token_list), 400):
            batch = token_list[start:start + 400]
            placeholders = ",".join("?" for _ in batch)
            rows.extend(self.con.execute(
                "SELECT token FROM category_hypotheses "
                f"WHERE category=? AND token IN ({placeholders})",
                (category, *batch),
            ).fetchall())
        return {row["token"] for row in rows}

    def _store_context(self, record: dict) -> None:
        words = record["words"][:MAX_CONTEXT_WORDS_PER_SENTENCE]
        observations = []
        counts = Counter()
        for index, item in enumerate(words):
            start = max(0, index - SENTENCE_CONTEXT_WINDOW)
            end = min(len(words), index + SENTENCE_CONTEXT_WINDOW + 1)
            for context_index in range(start, end):
                if context_index == index:
                    continue
                context = words[context_index]
                distance = abs(context_index - index)
                relation = "sentence"
                observations.append((
                    record["sentence_id"],
                    item["token_index"],
                    item["normalized"],
                    context["normalized"],
                    relation,
                    0,
                ))
                counts[(item["normalized"], context["normalized"], relation, 0)] += 1
                if distance <= DIRECTIONAL_CONTEXT_WINDOW:
                    relation = "left" if context_index < index else "right"
                    observations.append((
                        record["sentence_id"],
                        item["token_index"],
                        item["normalized"],
                        context["normalized"],
                        relation,
                        distance,
                    ))
                    counts[(item["normalized"], context["normalized"], relation, distance)] += 1
        self.con.executemany(
            "INSERT OR IGNORE INTO context_observations"
            "(sentence_id,token_index,token,context_token,relation,distance) "
            "VALUES(?,?,?,?,?,?)",
            observations,
        )
        self.con.executemany(
            "INSERT INTO context_counts(token,context_token,relation,distance,count) "
            "VALUES(?,?,?,?,?) ON CONFLICT(token,context_token,relation,distance) "
            "DO UPDATE SET count=count+excluded.count",
            [
                (token, context, relation, distance, count)
                for (token, context, relation, distance), count in counts.items()
            ],
        )

    def _similar_context_words(self, token: str, vector: dict, limit: int) -> list[dict]:
        if not vector:
            return []
        contexts = list(vector)
        placeholders = ",".join("?" for _ in contexts)
        rows = self.con.execute(
            "SELECT token,context_token,SUM(count) AS count FROM context_counts "
            "WHERE relation='sentence' AND token<>? "
            f"AND context_token IN ({placeholders}) "
            "GROUP BY token,context_token",
            (token, *contexts),
        ).fetchall()
        candidates = defaultdict(dict)
        for row in rows:
            candidates[row["token"]][row["context_token"]] = row["count"]
        query_norm = math.sqrt(sum(value * value for value in vector.values()))
        scores = []
        for candidate, candidate_vector in candidates.items():
            candidate_norm = math.sqrt(sum(value * value for value in candidate_vector.values()))
            if not candidate_norm:
                continue
            dot = sum(
                value * candidate_vector.get(context, 0)
                for context, value in vector.items()
            )
            scores.append({
                "word": candidate,
                "similarity": dot / (query_norm * candidate_norm),
            })
        return sorted(scores, key=lambda row: (-row["similarity"], row["word"]))[:limit]

    def _usage_groups(self, token: str) -> list[dict]:
        occurrences = self.con.execute(
            "SELECT sentence_id,token_index FROM context_observations "
            "WHERE token=? AND relation='sentence' "
            "GROUP BY sentence_id,token_index "
            "ORDER BY sentence_id DESC LIMIT 200",
            (token,),
        ).fetchall()
        if not occurrences:
            return []
        occurrence_keys = {
            (row["sentence_id"], row["token_index"]) for row in occurrences
        }
        sentence_ids = sorted({row["sentence_id"] for row in occurrences})
        placeholders = ",".join("?" for _ in sentence_ids)
        observation_rows = self.con.execute(
            "SELECT observation.sentence_id,observation.token_index,"
            "observation.context_token,sentence.text "
            "FROM context_observations observation "
            "JOIN learned_sentences sentence "
            "ON sentence.sentence_id=observation.sentence_id "
            "WHERE observation.token=? AND observation.relation='sentence' "
            f"AND observation.sentence_id IN ({placeholders})",
            (token, *sentence_ids),
        ).fetchall()
        occurrence_contexts = defaultdict(set)
        occurrence_examples = {}
        for row in observation_rows:
            key = (row["sentence_id"], row["token_index"])
            if key not in occurrence_keys:
                continue
            if row["context_token"] != token:
                occurrence_contexts[key].add(row["context_token"])
            occurrence_examples[key] = row["text"]
        groups = []
        for occurrence in occurrences:
            key = (occurrence["sentence_id"], occurrence["token_index"])
            context_set = occurrence_contexts[key]
            if not context_set:
                continue
            best_group = None
            best_score = 0.0
            for group in groups:
                overlap = context_set & group["context_set"]
                union = context_set | group["context_set"]
                score = len(overlap) / len(union) if union else 0.0
                if score > best_score:
                    best_group, best_score = group, score
            if best_group is not None and best_score >= 0.72:
                best_group["context_set"].update(context_set)
                best_group["count"] += 1
                best_group["examples"].append(occurrence_examples[key])
            else:
                groups.append({
                    "context_set": context_set,
                    "count": 1,
                    "examples": [occurrence_examples[key]],
                })
        for group in groups:
            group["context_words"] = sorted(group.pop("context_set"))
        return groups

    def _sentence_context_similarity(self, first: set[str], second: set[str]) -> float:
        first_vector = self._sentence_context_vector(first)
        second_vector = self._sentence_context_vector(second)
        if not first_vector and not second_vector:
            return 0.0
        first_norm = math.sqrt(sum(value * value for value in first_vector.values()))
        second_norm = math.sqrt(sum(value * value for value in second_vector.values()))
        if not first_norm or not second_norm:
            return 0.0
        dot = sum(value * second_vector.get(key, 0) for key, value in first_vector.items())
        return dot / (first_norm * second_norm)

    def _sentence_context_vector(self, words: set[str]) -> dict[str, int]:
        if not words:
            return {}
        counts = Counter()
        ordered_words = sorted(words)
        for start in range(0, len(ordered_words), 400):
            batch = ordered_words[start:start + 400]
            placeholders = ",".join("?" for _ in batch)
            rows = self.con.execute(
                "SELECT context_token,SUM(count) AS count FROM context_counts "
                f"WHERE token IN ({placeholders}) AND relation='sentence' "
                "GROUP BY context_token",
                batch,
            ).fetchall()
            counts.update({
                row["context_token"]: row["count"] for row in rows
            })
        return dict(counts)

    @staticmethod
    def _surface_sentence_type(sentence: str) -> str:
        if sentence.rstrip().endswith("?"):
            return "question"
        if sentence.rstrip().endswith("!"):
            return "exclamation"
        return "statement"

    @staticmethod
    def _token_data(sentence: str) -> list[dict]:
        return [
            {"surface": match.group(), "normalized": match.group().casefold()}
            for match in TOKEN_RE.finditer(sentence)
        ]

    @staticmethod
    def _split_sentence(text: str) -> list[str]:
        return [
            part.strip()
            for part in re.split(r"(?<=[.!?])\s+|[\r\n]+", text.strip())
            if part.strip()
        ]
