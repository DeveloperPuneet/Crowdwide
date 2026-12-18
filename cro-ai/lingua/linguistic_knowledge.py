"""Explicit, deliberately bounded English grammar knowledge for LINGUA."""

from __future__ import annotations

from .english_grammar import (
    COLLECTIVE_NOUNS,
    DETERMINER_WORDS,
    IRREGULAR_NOUNS,
    IRREGULAR_VERBS,
    MODAL_AUXILIARIES,
    PREPOSITION_WORDS,
    SUBORDINATING_CONJUNCTIONS,
    TRANSITIVE_VERBS,
    INTRANSITIVE_VERBS,
    UNCOUNTABLE_NOUNS,
    verb_forms,
)
from .text import (
    ADJECTIVES,
    AUXILIARIES,
    CONJUNCTIONS,
    NEGATIONS,
    TOKEN_RE,
    VERBS,
    WORD_RE,
    tokens,
)


PERSONAL_PRONOUNS = {
    "i", "me", "you", "he", "him", "she", "her", "it", "we", "us",
    "they", "them",
}
POSSESSIVE_PRONOUNS = {"mine", "yours", "his", "hers", "ours", "theirs"}
REFLEXIVE_PRONOUNS = {
    "myself", "yourself", "himself", "herself", "itself", "ourselves",
    "yourselves", "themselves",
}
DEMONSTRATIVES = {"this", "that", "these", "those"}
RELATIVE_PRONOUNS = {"who", "whom", "whose", "which", "that"}
INTERROGATIVES = {"who", "whom", "whose", "which", "what"}
INDEFINITE_PRONOUNS = {
    "anybody", "anyone", "anything", "everybody", "everyone", "everything",
    "nobody", "nothing", "somebody", "someone", "something",
}
ADVERBS = {
    "almost", "carefully", "early", "fast", "hard", "here", "late",
    "never", "quickly", "remarkably", "slowly", "there", "today", "very",
    "well",
}
ADJECTIVE_LEXICON = ADJECTIVES | {
    "bright", "difficult", "experienced", "fast", "intelligent", "remarkable",
    "successful", "small", "strong", "tired",
}
INTERJECTIONS = {"ah", "oh", "ouch", "hey", "wow"}
COMMON_NOUNS = {
    "bird", "book", "cat", "child", "concept", "dog", "door", "fire",
    "light", "river", "seed", "student", "teacher",
}
VERB_BASES = (
    TRANSITIVE_VERBS
    | INTRANSITIVE_VERBS
    | {
        word for word in VERBS
        if not word.endswith(("s", "ed", "ing"))
    }
    | set(IRREGULAR_VERBS)
    | {
        "arrive", "become", "call", "chase", "continue", "explain", "fly",
        "go", "light", "open", "read", "run", "study", "succeed", "teach",
        "turn", "walk", "write",
    }
)

_VERB_FORM_TO_BASE: dict[str, str] = {}
for _base in VERB_BASES:
    for _form in verb_forms(_base).values():
        _VERB_FORM_TO_BASE.setdefault(_form, _base)
for _base, (_third, _past, _participle, _present_participle) in IRREGULAR_VERBS.items():
    for _form in (_base, _third, _past, _participle, _present_participle):
        _VERB_FORM_TO_BASE[_form] = _base
for _form in ("am", "is", "are", "was", "were", "be", "been", "being"):
    _VERB_FORM_TO_BASE[_form] = "be"
for _form in ("become", "becomes", "became", "become", "becoming"):
    _VERB_FORM_TO_BASE[_form] = "become"


RULES = (
    {
        "id": "subject-verb-agreement",
        "scope": "present_finite_clause",
        "description": "A present-tense finite verb agrees in person and number with its subject.",
    },
    {
        "id": "modal-base-form",
        "scope": "modal_verb_phrase",
        "description": "A modal auxiliary is followed by a base-form verb (with intervening negation allowed).",
    },
    {
        "id": "determiner-noun-phrase",
        "scope": "noun_phrase",
        "description": "A determiner heads a noun phrase and does not directly license another determiner.",
    },
)


def _candidate(category: str, confidence: float, source: str, evidence: str) -> dict:
    return {
        "category": category,
        "confidence": confidence,
        "evidence_source": source,
        "evidence": evidence,
    }


def _is_known_noun(word: str) -> bool:
    return (
        word in COMMON_NOUNS
        or word in UNCOUNTABLE_NOUNS
        or word in COLLECTIVE_NOUNS
        or word in IRREGULAR_NOUNS
        or word in IRREGULAR_NOUNS.values()
        or word.endswith(("tion", "ment", "ness", "ity", "ship"))
        or (len(word) > 3 and word.endswith("s") and word[:-1] not in VERB_BASES)
    )


def _raw_categories(
    word: str,
    surface: str,
    *,
    sentence_initial: bool,
) -> list[dict]:
    result = []

    def add(category: str, confidence: float, source: str, evidence: str) -> None:
        if not any(item["category"] == category for item in result):
            result.append(_candidate(category, confidence, source, evidence))

    if word in PERSONAL_PRONOUNS:
        add("PRONOUN", 0.99, "explicit_lexicon", "personal pronoun")
    if word in POSSESSIVE_PRONOUNS:
        add("PRONOUN", 0.99, "explicit_lexicon", "possessive pronoun")
    if word in REFLEXIVE_PRONOUNS:
        add("PRONOUN", 0.99, "explicit_lexicon", "reflexive pronoun")
    if word in DEMONSTRATIVES:
        add("DETERMINER", 0.98, "explicit_lexicon", "demonstrative determiner")
        add("PRONOUN", 0.78, "explicit_lexicon", "demonstrative pronoun use is possible")
    if word in RELATIVE_PRONOUNS:
        add("PRONOUN", 0.95, "explicit_lexicon", "relative pronoun")
    if word in INTERROGATIVES:
        add("PRONOUN", 0.88, "explicit_lexicon", "interrogative pronoun")
    if word in INDEFINITE_PRONOUNS:
        add("PRONOUN", 0.98, "explicit_lexicon", "indefinite pronoun")
    if word in DETERMINER_WORDS:
        add(
            "DETERMINER",
            0.99,
            "explicit_lexicon",
            "determiner or article",
        )
    if word in PREPOSITION_WORDS:
        add("PREPOSITION", 0.98, "explicit_lexicon", "preposition lexicon")
    if word in CONJUNCTIONS or word in SUBORDINATING_CONJUNCTIONS:
        add("CONJUNCTION", 0.98, "explicit_lexicon", "conjunction lexicon")
    if word in MODAL_AUXILIARIES:
        add("MODAL", 0.99, "explicit_lexicon", "modal auxiliary")
    elif word in AUXILIARIES:
        add("AUXILIARY", 0.98, "explicit_lexicon", "auxiliary verb")
    if word in NEGATIONS:
        add("PARTICLE", 0.98, "explicit_lexicon", "negative particle")
    if word in INTERJECTIONS:
        add("INTERJECTION", 0.95, "explicit_lexicon", "interjection lexicon")
    if word in VERB_BASES or word in _VERB_FORM_TO_BASE:
        add("VERB", 0.88, "explicit_lexicon", "known verb or inflected verb form")
    if word in ADJECTIVE_LEXICON:
        add("ADJECTIVE", 0.88, "explicit_lexicon", "adjective lexicon")
    if word in ADVERBS or word.endswith("ly"):
        add(
            "ADVERB",
            0.83 if word in ADVERBS else 0.70,
            "explicit_lexicon" if word in ADVERBS else "morphological_heuristic",
            "adverb lexicon" if word in ADVERBS else "common -ly adverb pattern",
        )
    if _is_known_noun(word):
        add("NOUN", 0.68, "morphological_heuristic", "noun-form heuristic")
    if (
        not result
        and not sentence_initial
        and surface[:1].isupper()
        and surface.casefold() == word
    ):
        add("PROPER_NOUN", 0.65, "capitalization_heuristic", "capitalized word")
    return result


def _subject_number(subject: str) -> str | None:
    if subject in {"i", "he", "she", "it", "this", "that"}:
        return "singular"
    if subject in {"we", "they", "these", "those"}:
        return "plural"
    if subject == "you":
        return "plural"
    if subject in COLLECTIVE_NOUNS or subject in {
        "news", "information", "water", "equipment",
    }:
        return "singular"
    if subject in {"children", "people", "men", "women", "mice", "geese"}:
        return "plural"
    if subject.endswith("s") and subject not in {"is", "has", "does"}:
        return "plural"
    return "singular" if subject else None


def _verb_base(word: str) -> str | None:
    if word in _VERB_FORM_TO_BASE:
        return _VERB_FORM_TO_BASE[word]
    if word in VERB_BASES:
        return word
    return None


def _diagnostic(
    rule_id: str,
    message: str,
    token_indexes: list[int],
    alternatives: list[str],
    confidence: float,
) -> dict:
    return {
        "rule_id": rule_id,
        "severity": "error",
        "message": message,
        "token_indexes": token_indexes,
        "suggested_alternatives": alternatives,
        "evidence_source": "explicit_rule",
        "confidence": confidence,
    }


def _grammar_diagnostics(items: list[dict]) -> list[dict]:
    diagnostics = []
    words = [item for item in items if item["is_word"]]
    if not words:
        return diagnostics

    for previous, current in zip(words, words[1:]):
        if (
            previous["text"].casefold() in DETERMINER_WORDS
            and current["text"].casefold() in DETERMINER_WORDS
        ):
            diagnostics.append(_diagnostic(
                "determiner-noun-phrase",
                "Adjacent determiners do not form a standard English noun phrase.",
                [previous["token_index"], current["token_index"]],
                [],
                0.90,
            ))

    for index, item in enumerate(words):
        modal = item["text"].casefold()
        if modal not in MODAL_AUXILIARIES:
            continue
        next_index = index + 1
        while next_index < len(words) and words[next_index]["text"].casefold() in NEGATIONS:
            next_index += 1
        if next_index >= len(words):
            continue
        following = words[next_index]["text"].casefold()
        base = _verb_base(following)
        if base is None or following == base:
            continue
        diagnostics.append(_diagnostic(
            "modal-base-form",
            f"Modal '{modal}' is normally followed by a base-form verb, not '{following}'.",
            [item["token_index"], words[next_index]["token_index"]],
            [base],
            0.94,
        ))

    finite_forms = {
        "am", "is", "are", "was", "were", "has", "have", "does", "do",
    }
    for index, item in enumerate(words):
        verb = item["text"].casefold()
        base = _verb_base(verb)
        if verb in MODAL_AUXILIARIES or base is None:
            continue
        if (
            verb not in finite_forms
            and verb != base
            and verb != verb_forms(base)["third_singular"]
        ):
            continue
        if verb in {"was", "were"}:
            continue

        subject_candidates = [
            row for row in words[:index]
            if row["selected_category"] in {"NOUN", "PROPER_NOUN", "PRONOUN"}
        ]
        if not subject_candidates:
            continue
        subject_row = subject_candidates[-1]
        subject_position = next(
            position for position, row in enumerate(words)
            if row is subject_row
        )
        subject = subject_row["text"].casefold()
        if subject in PREPOSITION_WORDS or subject == "there":
            continue
        if any(
            row["text"].casefold() in MODAL_AUXILIARIES
            for row in words[subject_position + 1:index]
        ):
            continue
        number = _subject_number(subject)
        if number is None:
            continue

        expected = verb
        if base == "be":
            if subject == "i":
                expected = "am"
            elif subject == "you" or number == "plural":
                expected = "are"
            else:
                expected = "is"
        elif base == "have":
            expected = "have" if subject == "i" or subject == "you" or number == "plural" else "has"
        elif base == "do":
            expected = "do" if subject == "i" or subject == "you" or number == "plural" else "does"
        elif verb in {base, verb_forms(base)["third_singular"]}:
            expected = (
                verb_forms(base)["third_singular"]
                if number == "singular" and subject not in {"i", "you"}
                else base
            )
        if expected != verb:
            alternatives = [expected]
            diagnostics.append(_diagnostic(
                "subject-verb-agreement",
                f"'{verb}' does not agree with the {number} subject '{subject}'.",
                [subject_row["token_index"], item["token_index"]],
                alternatives,
                0.88,
            ))
        break
    return diagnostics


def generation_subject_context(history: list[str]) -> dict | None:
    """Resolve a subject-only prefix for soft next-token agreement guidance."""
    clause_tokens = []
    for token in history:
        if token in {".", "?", "!", ";"}:
            clause_tokens.clear()
        elif WORD_RE.fullmatch(token):
            clause_tokens.append(token.casefold())
    if not clause_tokens:
        return None
    prefix = analyze_english(" ".join(clause_tokens))
    if any(
        row["selected_category"] in {"VERB", "AUXILIARY", "MODAL"}
        for row in prefix["tokens"]
    ):
        return None
    heads = [
        row for row in prefix["tokens"]
        if row["selected_category"] in {"NOUN", "PROPER_NOUN", "PRONOUN"}
    ]
    if not heads:
        return None
    subject = heads[-1]["text"].casefold()
    return {"subject": subject, "number": _subject_number(subject)}


def candidate_grammar_multiplier_for_subject(
    subject_context: dict | None,
    candidate: str,
) -> float:
    """Softly prefer agreement-compatible finite forms after a bare subject."""
    if not subject_context or not subject_context["number"]:
        return 1.0
    candidate = candidate.casefold()
    base = _verb_base(candidate)
    if base is None or candidate not in {
        base,
        verb_forms(base)["third_singular"],
    }:
        return 1.0
    subject = subject_context["subject"]
    number = subject_context["number"]
    expected = (
        verb_forms(base)["third_singular"]
        if number == "singular" and subject not in {"i", "you"}
        else base
    )
    if base == "be":
        expected = (
            "am" if subject == "i"
            else "are" if subject == "you" or number == "plural"
            else "is"
        )
    elif base == "have":
        expected = (
            "have" if subject in {"i", "you"} or number == "plural"
            else "has"
        )
    elif base == "do":
        expected = (
            "do" if subject in {"i", "you"} or number == "plural"
            else "does"
        )
    return 1.15 if candidate == expected else 0.35


def analyze_english(sentence: str) -> dict:
    """Return explicit POS/phrase/clause hypotheses and rule-based diagnostics.

    This is a shallow deterministic layer. Corpus observations remain separate
    and no inference here is represented as observed corpus evidence.
    """
    surface_tokens = tokens(sentence)
    surface_spellings = [match.group() for match in TOKEN_RE.finditer(sentence)]
    word_positions = [
        position for position, surface in enumerate(surface_tokens)
        if WORD_RE.fullmatch(surface)
    ]
    words = [surface_tokens[position] for position in word_positions]
    surfaces = surface_spellings
    rows = []
    for index, word in enumerate(words):
        surface = surfaces[word_positions[index]]
        candidates = _raw_categories(
            word,
            surface,
            sentence_initial=index == 0,
        )
        previous = words[index - 1] if index else None
        following = words[index + 1] if index + 1 < len(words) else None
        contextual_category = None
        contextual_evidence = None
        if previous in MODAL_AUXILIARIES or previous == "to":
            if _verb_base(word):
                contextual_category = "VERB"
                contextual_evidence = "modal or infinitive selects a verb"
        elif (
            word in {"her", "his", "its", "my", "our", "their", "your"}
            and following
            and _is_known_noun(following)
        ):
            contextual_category = "DETERMINER"
            contextual_evidence = "possessive determiner before a noun"
        elif previous in {"am", "are", "is", "was", "were", "be", "become", "became"}:
            if word in ADJECTIVE_LEXICON or word.endswith(("ful", "ous", "ive", "able")):
                contextual_category = "ADJECTIVE"
                contextual_evidence = "copular complement position"
        elif previous in PERSONAL_PRONOUNS and _verb_base(word):
            contextual_category = "VERB"
            contextual_evidence = "pronoun subject followed by a verb candidate"
        elif (
            word in ADVERBS
            and following
            and (
                following in ADJECTIVE_LEXICON
                or following.endswith(("ful", "ous", "ive", "able"))
            )
        ):
            contextual_category = "ADVERB"
            contextual_evidence = "adverb modifies a following adjective"
        elif previous in PREPOSITION_WORDS and following is None:
            contextual_category = "NOUN"
            contextual_evidence = "preposition complement at phrase end"
        elif previous in DETERMINER_WORDS:
            if word in ADJECTIVE_LEXICON or word.endswith(("ful", "ous", "ive", "able")):
                contextual_category = "ADJECTIVE"
                contextual_evidence = "prenominal modifier after a determiner"
            else:
                contextual_category = "NOUN"
                contextual_evidence = "determiner-headed noun phrase"
        elif following in DETERMINER_WORDS and _verb_base(word):
            contextual_category = "VERB"
            contextual_evidence = "verb candidate preceding an object determiner"
        elif previous and previous.endswith("ly") and (
            word in ADJECTIVE_LEXICON or word.endswith(("ful", "ous", "ive", "able"))
        ):
            contextual_category = "ADJECTIVE"
            contextual_evidence = "adverb modifying an adjective"
        elif previous and previous in VERB_BASES and word in ADVERBS:
            contextual_category = "ADVERB"
            contextual_evidence = "adverb following a verb"
        elif (
            previous in ADJECTIVE_LEXICON
            and following
            and (following in ADVERBS or _verb_base(following))
        ):
            contextual_category = "NOUN"
            contextual_evidence = "noun head after an adjective"
        elif following and _verb_base(following) and not candidates:
            contextual_category = (
                "PROPER_NOUN"
                if index == 0 and surface[:1].isupper()
                else "NOUN"
            )
            contextual_evidence = "subject noun candidate before a verb"
        elif word in ADJECTIVE_LEXICON and following and _is_known_noun(following):
            contextual_category = "ADJECTIVE"
            contextual_evidence = "adjective preceding a noun"

        if contextual_category:
            candidates = [
                candidate for candidate in candidates
                if candidate["category"] != contextual_category
            ]
            candidates.insert(0, _candidate(
                contextual_category,
                0.91,
                "explicit_rule",
                contextual_evidence,
            ))
        if not candidates:
            if index and words[index - 1] in DETERMINER_WORDS:
                candidates = [_candidate(
                    "NOUN", 0.56, "contextual_inference", "unlisted determiner complement",
                )]
            elif index and words[index - 1] in PERSONAL_PRONOUNS:
                candidates = [_candidate(
                    "VERB", 0.50, "contextual_inference", "unlisted predicate candidate",
                )]

        selected = candidates[0]["category"] if candidates else "UNKNOWN"
        rows.append({
            "text": surface,
            "token_index": word_positions[index],
            "categories": candidates,
            "selected_category": selected,
            "interpretation": (
                "contextual hypothesis"
                if any(c["evidence_source"] == "explicit_rule" for c in candidates)
                and contextual_category
                else "explicit lexical or morphological hypothesis"
                if candidates
                else "unresolved"
            ),
        })

    by_token_index = {row["token_index"]: row for row in rows}
    token_rows = [
        {
            "text": surface,
            "token_index": position,
            "is_word": bool(WORD_RE.fullmatch(surface)),
            "selected_category": (
                by_token_index[position]["selected_category"]
                if position in by_token_index else None
            ),
        }
        for position, surface in enumerate(surface_tokens)
    ]

    phrases = []
    phrase_start = 0
    while phrase_start < len(rows):
        category = rows[phrase_start]["selected_category"]
        if category in {"DETERMINER", "ADJECTIVE", "NOUN", "PROPER_NOUN", "PRONOUN", "ADVERB"}:
            phrase_end = phrase_start + 1
            while phrase_end < len(rows) and rows[phrase_end]["selected_category"] in {
                "DETERMINER", "ADJECTIVE", "NOUN", "PROPER_NOUN", "PRONOUN", "ADVERB",
            }:
                phrase_end += 1
            phrase_words = rows[phrase_start:phrase_end]
            if any(row["selected_category"] in {"NOUN", "PROPER_NOUN", "PRONOUN"} for row in phrase_words):
                head = next(
                    row for row in reversed(phrase_words)
                    if row["selected_category"] in {"NOUN", "PROPER_NOUN", "PRONOUN"}
                )
                phrases.append({
                    "type": "NOUN_PHRASE",
                    "token_indexes": [row["token_index"] for row in phrase_words],
                    "head": head["text"],
                    "evidence_source": "contextual_inference",
                    "confidence": 0.70,
                })
            phrase_start = phrase_end
        else:
            phrase_start += 1

    clauses = []
    subordinate_indexes = [
        index for index, word in enumerate(words)
        if word in SUBORDINATING_CONJUNCTIONS
    ]
    if subordinate_indexes:
        sub_index = subordinate_indexes[0]
        marker_position = rows[sub_index]["token_index"]
        comma_position = next(
            (
                index for index, surface in enumerate(surface_tokens)
                if index > marker_position and surface == ","
            ),
            None,
        )
        split_index = (
            sum(row["token_index"] < comma_position for row in rows)
            if comma_position is not None
            else len(rows)
        )
        if sub_index > 0:
            main_prefix = rows[:sub_index]
            clauses.append({
                "type": "main_clause_candidate",
                "token_indexes": [row["token_index"] for row in main_prefix],
                "has_predicate_candidate": any(
                    row["selected_category"] in {"VERB", "AUXILIARY", "MODAL"}
                    for row in main_prefix
                ),
                "evidence_source": "contextual_inference",
                "confidence": 0.55,
            })
        dependent = rows[sub_index:split_index]
        clauses.append({
            "type": "dependent_clause_candidate",
            "marker": words[sub_index],
            "token_indexes": [row["token_index"] for row in dependent],
            "has_predicate_candidate": any(
                row["selected_category"] in {"VERB", "AUXILIARY", "MODAL"}
                for row in dependent
            ),
            "evidence_source": "contextual_inference",
            "confidence": 0.62,
        })
        if comma_position is not None:
            clauses.append({
                "type": "subordinate_clause_marker",
                "marker": words[sub_index],
                "token_indexes": [marker_position],
                "evidence_source": "explicit_rule",
                "confidence": 0.98,
            })
        if split_index < len(rows):
            main = rows[split_index:]
            clauses.append({
                "type": "main_clause_candidate",
                "token_indexes": [row["token_index"] for row in main],
                "has_predicate_candidate": any(
                    row["selected_category"] in {"VERB", "AUXILIARY", "MODAL"}
                    for row in main
                ),
                "evidence_source": "contextual_inference",
                "confidence": 0.62,
            })
    elif rows:
        clauses.append({
            "type": "clause_candidate",
            "token_indexes": [row["token_index"] for row in rows],
            "has_predicate_candidate": any(
                row["selected_category"] in {"VERB", "AUXILIARY", "MODAL"}
                for row in rows
            ),
            "evidence_source": "contextual_inference",
            "confidence": 0.55,
        })

    diagnostics = _grammar_diagnostics(token_rows)
    return {
        "tokens": rows,
        "phrases": phrases,
        "clauses": clauses,
        "rules_applied": [diagnostic["rule_id"] for diagnostic in diagnostics],
        "rules": list(RULES),
        "diagnostics": diagnostics,
        "grammar_status": (
            "conflict_detected" if diagnostics else "no_conflict_detected"
        ),
        "interpretation": (
            "Explicit grammar rules and contextual heuristics are separate from "
            "learned corpus observations; no detected conflict is not proof of "
            "full grammatical correctness."
        ),
    }
