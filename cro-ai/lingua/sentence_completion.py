"""Rule-guided sentence-completion assessment for standalone generation."""

from __future__ import annotations

from dataclasses import asdict, dataclass

from .english_grammar import (
    COORDINATING_CONJUNCTIONS,
    DETERMINER_WORDS,
    INTRANSITIVE_VERBS,
    IRREGULAR_PARTICIPLES,
    LINKING_VERBS,
    MODAL_AUXILIARIES,
    PREPOSITION_WORDS,
    SUBORDINATING_CONJUNCTIONS,
    TRANSITIVE_VERBS,
)
from .text import ADJECTIVES, AUXILIARIES, VERBS, WORD_RE


FINAL_PUNCTUATION = {".", "?", "!"}
FINITE_BE = {"am", "are", "is", "was", "were"}
FINITE_HAVE = {"had", "has", "have"}
FINITE_DO = {"did", "does", "do"}
COMMON_FINITE_VERBS = {
    "agree", "agrees", "agreed", "arrive", "arrives", "arrived",
    "became", "become", "becomes", "continue", "continued", "continues",
    "follow", "followed", "follows", "ran", "return", "returned", "returns",
    "smile", "smiled", "smiles", "stop", "stopped", "stops",
}
PRESENT_BASES = {
    "agree", "answer", "arrive", "become", "breathe", "continue", "eat", "fly",
    "go", "have", "know", "like", "live", "look", "need", "read", "refer",
    "remain", "return", "prepare", "run", "see", "show", "sing", "sit",
    "sleep", "smile", "speak", "stop", "study", "understand", "walk",
    "watch", "write",
}
PRESENT_THIRD_PERSON = {
    "agrees": "agree", "arrives": "arrive", "becomes": "become",
    "breathes": "breathe", "continues": "continue", "does": "do",
    "eats": "eat", "flies": "fly", "goes": "go", "has": "have",
    "knows": "know", "likes": "like",
    "lives": "live", "looks": "look", "needs": "need", "reads": "read",
    "refers": "refer", "returns": "return", "runs": "run", "sees": "see",
    "shows": "show",
    "sings": "sing",
    "sits": "sit", "sleeps": "sleep", "smiles": "smile", "speaks": "speak",
    "stops": "stop", "studies": "study", "understands": "understand",
    "walks": "walk", "watches": "watch", "writes": "write",
}
IRREGULAR_PAST = {
    "ate", "began", "brought", "bought", "came", "did", "felt", "flew",
    "gave", "got", "had", "knew", "left", "made", "ran", "read", "saw",
    "said", "sat", "slept", "spoke", "stood", "swam", "took", "thought",
    "went", "wrote", "became",
}
FUNCTION_WORDS = (
    DETERMINER_WORDS
    | PREPOSITION_WORDS
    | COORDINATING_CONJUNCTIONS
    | SUBORDINATING_CONJUNCTIONS
    | {"not", "never", "to", "very"}
)
SUBJECT_PRONOUNS = {"he", "i", "it", "she", "they", "we", "you"}
INDEFINITE_PRONOUNS = {
    "anybody", "anyone", "everybody", "everyone", "nobody", "somebody",
    "someone",
}
THIRD_PERSON_SINGULAR = {"he", "she", "it"}
PLURAL_PRONOUNS = {"they", "we", "you"}
BASE_VERBS = {
    token
    for token in (
        VERBS
        | COMMON_FINITE_VERBS
        | PRESENT_BASES
        | TRANSITIVE_VERBS
        | INTRANSITIVE_VERBS
    )
    if token not in AUXILIARIES | MODAL_AUXILIARIES
    and not token.endswith(("s", "ed", "ing"))
}
FINITE_VERB_CANDIDATES = (
    BASE_VERBS
    | COMMON_FINITE_VERBS
    | set(PRESENT_THIRD_PERSON)
    | IRREGULAR_PAST
    | FINITE_BE
    | FINITE_HAVE
    | FINITE_DO
    | MODAL_AUXILIARIES
)
PAST_PARTICIPLE_CANDIDATES = {
    forms[1] for forms in IRREGULAR_PARTICIPLES.values()
} | {
    verb.removesuffix("e") + "ed" if verb.endswith("e") else verb + "ed"
    for verb in TRANSITIVE_VERBS
}


@dataclass(frozen=True)
class CompletionAssessment:
    complete: bool
    status: str
    reason: str
    waiting_for: tuple[str, ...]
    confidence: float

    def as_dict(self) -> dict:
        return asdict(self)


def _result(
    complete: bool,
    status: str,
    reason: str,
    waiting_for: tuple[str, ...] = (),
    confidence: float = 0.0,
) -> CompletionAssessment:
    return CompletionAssessment(
        complete,
        status,
        reason,
        waiting_for,
        confidence,
    )


def _is_finite_verb(token: str) -> bool:
    if token in (
        FINITE_BE
        | FINITE_HAVE
        | FINITE_DO
        | MODAL_AUXILIARIES
        | AUXILIARIES
        | VERBS
        | COMMON_FINITE_VERBS
        | PRESENT_BASES
        | IRREGULAR_PAST
    ):
        return not token.endswith("ing")
    if token.endswith("ed") and len(token) > 3:
        return True
    return token in PRESENT_THIRD_PERSON


def _is_known_transitive(token: str) -> bool:
    candidates = {token}
    if token.endswith("s"):
        candidates.add(token[:-1])
    if token.endswith("es"):
        candidates.add(token[:-2])
    if token.endswith("ed"):
        candidates.update({token[:-2], token[:-2] + "e"})
    return bool(candidates & TRANSITIVE_VERBS)


def _subject_head(words: list[str]) -> str | None:
    if not words:
        return None
    if words[0] == "there":
        return "there"
    if words[0] in SUBJECT_PRONOUNS:
        return words[0]
    nominal = [
        word for word in words
        if (
            word not in FUNCTION_WORDS
            and (word not in ADJECTIVES or word == "human")
        )
    ]
    return nominal[-1] if nominal else None


def _agreement_issue(subject: str, verb: str) -> str | None:
    singular = subject in THIRD_PERSON_SINGULAR or (
        subject not in SUBJECT_PRONOUNS
        and subject != "there"
        and not subject.endswith("s")
    )
    plural = subject in PLURAL_PRONOUNS or (
        subject not in SUBJECT_PRONOUNS
        and subject.endswith("s")
    )

    if verb in {"am", "is", "has", "does"} and plural:
        return "plural_subject_verb_agreement"
    if verb in {"are", "were", "have", "do"} and singular:
        return "singular_subject_verb_agreement"
    if verb == "am" and subject != "i":
        return "subject_verb_agreement"
    if verb in {"is", "has", "does"} and subject in {"i", "you", "we", "they"}:
        return "subject_verb_agreement"
    if verb in {"are", "were", "have", "do"} and subject == "he":
        return "subject_verb_agreement"
    if verb in PRESENT_BASES and singular:
        return "third_person_present"
    if verb in PRESENT_THIRD_PERSON and plural:
        return "plural_subject_verb_agreement"
    return None


def _incomplete_clause(
    reason: str,
    waiting_for: tuple[str, ...],
    confidence: float = 0.85,
    status: str = "incomplete_construction",
) -> CompletionAssessment:
    return _result(False, status, reason, waiting_for, confidence)


def allowed_next_tokens(
    tokens: list[str],
    assessment: CompletionAssessment,
) -> set[str] | None:
    waiting_for = set(assessment.waiting_for)
    if waiting_for & {"base_verb", "infinitive_verb", "main_verb"}:
        return BASE_VERBS
    if "subject_complement" in waiting_for:
        allowed = (
            set(ADJECTIVES)
            | DETERMINER_WORDS
            | PAST_PARTICIPLE_CANDIDATES
            | {"being", "here", "there", "home", "well"}
        )
        if tokens and tokens[-1] in DETERMINER_WORDS:
            allowed -= DETERMINER_WORDS
        return allowed
    if "verb_participle_or_complement" in waiting_for:
        return (
            set(ADJECTIVES)
            | DETERMINER_WORDS
            | PAST_PARTICIPLE_CANDIDATES
        )
    if "main_clause" in waiting_for and "," not in tokens:
        return {","}
    if "dependent_clause" in waiting_for:
        words = [
            token for token in tokens if WORD_RE.fullmatch(token)
        ]
        if words and words[0] in SUBORDINATING_CONJUNCTIONS:
            clause = words[1:]
            clause_assessment = _assess_clause(clause)
            if (
                "finite_predicate" in clause_assessment.waiting_for
                and _subject_head(clause) is not None
            ):
                return FINITE_VERB_CANDIDATES
    return None


def _assess_clause(
    words: list[str],
    *,
    allow_imperative: bool = True,
) -> CompletionAssessment:
    if not words:
        return _result(False, "incomplete", "no_content", ("content",), 0.0)
    if any(
        previous in DETERMINER_WORDS and token in DETERMINER_WORDS
        for previous, token in zip(words, words[1:])
    ):
        return _result(
            False,
            "invalid_construction",
            "consecutive determiners do not form a noun phrase",
            ("well_formed_noun_phrase",),
            0.90,
        )

    last = words[-1]
    for index, token in enumerate(words):
        if (
            token in SUBORDINATING_CONJUNCTIONS
            and index > 0
            and (
                words[index - 1] in LINKING_VERBS
                or _is_known_transitive(words[index - 1])
            )
        ):
            return _result(
                False,
                "invalid_construction",
                "subordinating conjunction cannot replace a required complement",
                ("verb_complement",),
                0.90,
            )
    if last in MODAL_AUXILIARIES:
        return _incomplete_clause(
            "modal auxiliary requires a following verb",
            ("base_verb",),
        )
    if last == "to":
        return _incomplete_clause(
            "infinitive marker requires a verb",
            ("infinitive_verb",),
        )
    if last in PREPOSITION_WORDS:
        return _incomplete_clause(
            "preposition requires a complement",
            ("preposition_complement",),
        )
    if last in DETERMINER_WORDS:
        return _incomplete_clause(
            "determiner requires a noun phrase",
            ("noun",),
        )
    if last in {"be", "been", "being"}:
        return _incomplete_clause(
            "auxiliary chain requires a complement or participle",
            ("verb_participle_or_complement",),
        )
    if last in FINITE_BE or last in LINKING_VERBS:
        return _incomplete_clause(
            "linking verb requires a subject complement",
            ("subject_complement",),
        )
    if last in FINITE_HAVE:
        return _incomplete_clause(
            "have auxiliary or transitive have requires a complement",
            ("verb_or_object",),
        )
    if last in FINITE_DO:
        return _incomplete_clause(
            "do auxiliary requires a main verb",
            ("main_verb",),
        )
    if last in COORDINATING_CONJUNCTIONS:
        return _incomplete_clause(
            "coordinating conjunction requires another clause",
            ("coordinated_clause",),
            status="incomplete_clause",
        )
    if last in SUBORDINATING_CONJUNCTIONS:
        return _incomplete_clause(
            "subordinating conjunction requires a clause",
            ("subordinate_clause",),
            status="incomplete_clause",
        )

    predicate_index = next(
        (
            index for index, token in enumerate(words[1:], start=1)
            if _is_finite_verb(token)
        ),
        None,
    )
    if predicate_index is None:
        for index, token in enumerate(words):
            if (
                token in ADJECTIVES
                and any(
                    previous not in FUNCTION_WORDS
                    and previous not in ADJECTIVES
                    for previous in words[:index]
                )
            ):
                return _result(
                    False,
                    "invalid_construction",
                    "adjective follows a noun in an unfinished subject phrase",
                    ("well_formed_subject",),
                    0.80,
                )
        if (
            allow_imperative
            and len(words) == 1
            and words[0] in COMMON_FINITE_VERBS | VERBS
        ):
            return _result(
                True,
                "grammatical_completion",
                "single-word imperative has a finite verb",
                (),
                0.70,
            )
        return _result(
            False,
            "insufficient_structure",
            "no finite predicate is established",
            ("subject", "finite_predicate"),
            0.40,
        )

    subject = _subject_head(words[:predicate_index])
    if subject is None:
        return _result(
            False,
            "insufficient_structure",
            "finite predicate has no identifiable subject",
            ("subject",),
            0.40,
        )

    subject_tokens = words[:predicate_index]
    if any(
        token in SUBJECT_PRONOUNS | INDEFINITE_PRONOUNS
        for token in subject_tokens[1:]
    ):
        return _result(
            False,
            "invalid_construction",
            "a personal pronoun cannot be embedded in the subject noun phrase",
            ("well_formed_subject",),
            0.85,
        )
    for index, token in enumerate(subject_tokens[:-1]):
        if (
            token in ADJECTIVES
            and any(
                previous not in FUNCTION_WORDS
                and previous not in ADJECTIVES
                for previous in subject_tokens[:index]
            )
            and subject_tokens[index + 1] not in FUNCTION_WORDS
            and subject_tokens[index + 1] not in ADJECTIVES
        ):
            return _result(
                False,
                "invalid_construction",
                "adjective separates competing subject heads",
                ("well_formed_subject",),
                0.85,
            )
    for index, token in enumerate(subject_tokens):
        if (
            token in ADJECTIVES
            and any(
                previous not in FUNCTION_WORDS
                and previous not in ADJECTIVES
                for previous in subject_tokens[:index]
            )
        ):
            return _result(
                False,
                "invalid_construction",
                "adjective follows the subject noun instead of modifying it",
                ("well_formed_subject",),
                0.85,
            )

    predicate = words[predicate_index]
    agreement_issue = _agreement_issue(subject, predicate)
    if agreement_issue:
        return _incomplete_clause(
            "subject and finite verb do not agree",
            (agreement_issue,),
            confidence=0.80,
        )

    tail = words[predicate_index + 1:]
    modal_main_index = (
        next(
            (
                index for index, token in enumerate(tail)
                if token not in {"not", "to"}
            ),
            None,
        )
        if predicate in MODAL_AUXILIARIES
        else None
    )
    modal_main = (
        tail[modal_main_index]
        if modal_main_index is not None
        else None
    )
    finite_tail = [
        index for index, token in enumerate(tail)
        if _is_finite_verb(token)
        and index != modal_main_index
        and not (
            (predicate in FINITE_BE or modal_main == "be")
            and token.endswith(("ed", "ing"))
        )
    ]
    for index in finite_tail:
        if not any(
            token in (
                COORDINATING_CONJUNCTIONS | SUBORDINATING_CONJUNCTIONS
            )
            or token == ","
            for token in tail[:index]
        ):
            return _result(
                False,
                "invalid_construction",
                "a second finite predicate is not joined to the first clause",
                ("clause_boundary_or_conjunction",),
                0.85,
            )

    for index, token in enumerate(tail):
        if token not in SUBORDINATING_CONJUNCTIONS:
            continue
        subordinate = tail[index + 1:]
        if "," in subordinate:
            subordinate = subordinate[:subordinate.index(",")]
        subordinate_assessment = _assess_clause(
            subordinate,
            allow_imperative=False,
        )
        if (
            subordinate
            and _is_finite_verb(subordinate[0])
            and subordinate_assessment.status == "insufficient_structure"
        ):
            return _result(
                False,
                "invalid_construction",
                "subordinate clause is missing its subject",
                ("subordinate_subject",),
                0.90,
            )
        if not subordinate_assessment.complete:
            return _incomplete_clause(
                "subordinate clause does not contain a complete predicate",
                ("subordinate_clause",),
                confidence=0.90,
                status="incomplete_clause",
            )

    if predicate in MODAL_AUXILIARIES:
        main_verb = next(
            (token for token in tail if token not in {"not", "to"}),
            None,
        )
        if main_verb is None or not _is_finite_verb(main_verb):
            return _incomplete_clause(
                "modal auxiliary chain has no main verb",
                ("base_verb",),
            )
        main_complement = tail[tail.index(main_verb) + 1:]
        if main_verb in LINKING_VERBS and not main_complement:
            return _incomplete_clause(
                "modal be requires a complement or participle",
                ("complement_or_participle",),
            )
        if _is_known_transitive(main_verb) and (
            not main_complement or main_complement[0] in ADJECTIVES
        ):
            return _incomplete_clause(
                "transitive main verb requires an object or complement",
                ("object_or_complement",),
            )
    elif predicate in FINITE_BE or predicate in LINKING_VERBS:
        if not tail:
            return _incomplete_clause(
                "linking verb requires a subject complement",
                ("subject_complement",),
            )
        if (
            not any(token in DETERMINER_WORDS for token in tail)
            and tail[-1] not in ADJECTIVES
            and not tail[-1].endswith(("ed", "ing"))
            and tail[-1] not in {"here", "there", "home", "well"}
        ):
            return _result(
                False,
                "invalid_construction",
                "bare nominal cannot complete a linking verb",
                ("subject_complement",),
                0.85,
            )
        if (
            tail[-1] in ADJECTIVES
            and any(token in DETERMINER_WORDS for token in tail[:-1])
        ):
            return _incomplete_clause(
                "determined adjective phrase still requires a noun",
                ("noun",),
            )
        if tail[-1] == "being":
            return _incomplete_clause(
                "passive auxiliary chain requires a participle",
                ("past_participle",),
            )
    elif predicate in FINITE_HAVE and not tail:
        return _incomplete_clause(
            "have auxiliary or transitive have requires a complement",
            ("verb_or_object",),
        )
    elif _is_known_transitive(predicate) and (
        not tail or tail[0] in ADJECTIVES
    ):
        return _incomplete_clause(
            "transitive verb requires an object or complement",
            ("object_or_complement",),
        )

    return _result(
        True,
        "grammatical_completion",
        "a subject and finite predicate are present",
        (),
        0.70,
    )


def assessment_from_tokens(tokens: list[str]) -> CompletionAssessment:
    normalized = [token.casefold() for token in tokens]
    punctuated = bool(normalized and normalized[-1] in FINAL_PUNCTUATION)
    content = normalized[:-1] if punctuated else normalized
    words = [token for token in content if WORD_RE.fullmatch(token)]
    if not words:
        return _result(False, "incomplete", "no_content", ("content",), 0.0)

    if words[0] in SUBORDINATING_CONJUNCTIONS:
        try:
            comma = content.index(",")
        except ValueError:
            dependent_assessment = _assess_clause(
                words[1:],
                allow_imperative=False,
            )
            if not dependent_assessment.complete:
                return _incomplete_clause(
                    "initial subordinate clause has an incomplete predicate",
                    ("dependent_clause",),
                    confidence=0.90,
                    status="incomplete_clause",
                )
            return _incomplete_clause(
                "initial subordinate clause has no independent main clause",
                ("main_clause",),
                confidence=0.90,
                status="incomplete_clause",
            )
        dependent = [
            token for token in content[1:comma]
            if WORD_RE.fullmatch(token)
        ]
        main = [
            token for token in content[comma + 1:]
            if WORD_RE.fullmatch(token)
        ]
        dependent_assessment = _assess_clause(
            dependent,
            allow_imperative=False,
        )
        main_assessment = _assess_clause(main)
        if not dependent_assessment.complete:
            return _incomplete_clause(
                "subordinate clause does not contain a complete predicate",
                ("dependent_clause",),
                confidence=0.90,
                status="incomplete_clause",
            )
        if not main_assessment.complete:
            return _incomplete_clause(
                "subordinate clause requires an independent main clause",
                ("main_clause",),
                confidence=0.90,
                status="incomplete_clause",
            )
        if punctuated:
            return _result(
                True,
                "sentence_boundary",
                "complete dependent and independent clauses end at punctuation",
                (),
                1.0,
            )
        return main_assessment

    assessment = _assess_clause(words)
    if assessment.complete and punctuated:
        return _result(
            True,
            "sentence_boundary",
            "complete clause ends at sentence punctuation",
            (),
            1.0,
        )
    if not punctuated:
        return assessment
    if assessment.status == "insufficient_structure":
        return _result(
            False,
            "valid_fragment",
            "punctuated text is a fragment, not a complete clause",
            ("complete_clause",),
            0.55,
        )
    return assessment
