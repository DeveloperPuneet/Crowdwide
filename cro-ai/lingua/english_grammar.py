"""Small, structured English grammar knowledge for LINGUA.

This module supplies compositional rules and irregular-form tables. It is not
a dictionary of generated sentences and does not replace learned probabilities.
"""

from __future__ import annotations

from dataclasses import dataclass
import re


IRREGULAR_NOUNS = {
    "man": "men",
    "woman": "women",
    "child": "children",
    "person": "people",
    "foot": "feet",
    "tooth": "teeth",
    "mouse": "mice",
    "goose": "geese",
    "sheep": "sheep",
    "deer": "deer",
}

IRREGULAR_VERBS = {
    "be": ("am", "was", "been", "being"),
    "go": ("goes", "went", "gone", "going"),
    "eat": ("eats", "ate", "eaten", "eating"),
    "see": ("sees", "saw", "seen", "seeing"),
    "write": ("writes", "wrote", "written", "writing"),
    "speak": ("speaks", "spoke", "spoken", "speaking"),
    "take": ("takes", "took", "taken", "taking"),
    "give": ("gives", "gave", "given", "giving"),
    "do": ("does", "did", "done", "doing"),
    "have": ("has", "had", "had", "having"),
    "make": ("makes", "made", "made", "making"),
    "think": ("thinks", "thought", "thought", "thinking"),
    "come": ("comes", "came", "come", "coming"),
    "begin": ("begins", "began", "begun", "beginning"),
    "run": ("runs", "ran", "run", "running"),
    "become": ("becomes", "became", "become", "becoming"),
    "fly": ("flies", "flew", "flown", "flying"),
    "swim": ("swims", "swam", "swum", "swimming"),
    "teach": ("teaches", "taught", "taught", "teaching"),
}

IRREGULAR_COMPARATIVE = {
    "good": ("better", "best"),
    "bad": ("worse", "worst"),
    "well": ("better", "best"),
    "little": ("less", "least"),
    "much": ("more", "most"),
    "many": ("more", "most"),
    "far": ("farther", "farthest"),
}

MODAL_AUXILIARIES = {
    "can", "could", "may", "might", "must", "shall",
    "should", "will", "would", "ought",
}
LINKING_VERBS = {
    "am", "are", "is", "was", "were", "be", "been", "being",
    "seem", "seems", "appear", "appears", "become", "becomes",
    "became", "felt", "appeared", "remained", "stayed",
    "feel", "feels", "looks", "look", "remain", "stays", "stay",
}
INTRANSITIVE_VERBS = {
    "arrive", "arrives", "fly", "flies", "run", "runs", "sleep", "sleeps",
    "sit", "sits", "walk", "walks", "go", "goes",
}
TRANSITIVE_VERBS = {
    "answer", "book", "build", "eat", "explain", "give", "have", "open",
    "follow", "prepare", "read", "refer", "see", "take", "teach", "understand",
    "use", "watch", "write",
}
DITRANSITIVE_VERBS = {"give", "send", "teach", "tell", "show", "offer"}

PERSONAL_SINGULAR = {"i", "he", "she", "it"}
PERSONAL_PLURAL = {"we", "you", "they"}
COLLECTIVE_NOUNS = {"team", "family", "group", "staff", "class", "committee"}
UNCOUNTABLE_NOUNS = {
    "water", "air", "rice", "money", "information", "news",
    "furniture", "equipment", "evidence", "luggage",
}

SUBORDINATING_CONJUNCTIONS = {
    "because", "although", "since", "while", "if", "unless", "when",
    "before", "after", "until",
}
COORDINATING_CONJUNCTIONS = {"and", "but", "or", "nor", "for", "yet", "so"}

DETERMINER_WORDS = {
    "a", "an", "the", "this", "that", "these", "those",
    "some", "any", "much", "many", "few", "little", "several",
    "my", "your", "his", "her", "its", "our", "their",
}
PREPOSITION_WORDS = {
    "about", "above", "across", "after", "around", "at", "before",
    "between", "by", "down", "for", "from", "in", "into", "of",
    "off", "on", "out", "over", "through", "to", "under", "up", "with",
}

IRREGULAR_PARTICIPLES = {
    verb: (second, participle)
    for verb, (_, second, participle, _) in IRREGULAR_VERBS.items()
}


@dataclass(frozen=True)
class AgreementResult:
    compatible: bool
    multiplier: float
    reason: str


def plural_noun(noun: str) -> str:
    noun = noun.casefold()
    if noun in IRREGULAR_NOUNS:
        return IRREGULAR_NOUNS[noun]
    if re.search(r"(?:s|x|z|ch|sh)$", noun):
        return noun + "es"
    if re.search(r"[bcdfghjklmnpqrstvwxyz]y$", noun):
        return noun[:-1] + "ies"
    if noun.endswith("fe"):
        return noun[:-2] + "ves"
    if noun.endswith("f"):
        return noun[:-1] + "ves"
    return noun + "s"


def is_plural_subject(tokens: list[str]) -> bool:
    for token in reversed(tokens):
        if token in PERSONAL_PLURAL:
            return True
        if token in PERSONAL_SINGULAR:
            return False
        if token in COLLECTIVE_NOUNS:
            return False
        if token.endswith("s") and token not in UNCOUNTABLE_NOUNS:
            return True
    return False


def agreement(subject_tokens: list[str], verb: str) -> AgreementResult:
    subject = [token.casefold() for token in subject_tokens]
    verb = verb.casefold()
    if not subject:
        return AgreementResult(True, 1.0, "no subject available")
    plural = is_plural_subject(subject)

    present_singular = {"is", "has", "does", "goes", "runs", "flies", "explains"}
    present_plural = {"are", "have", "do", "go", "run", "fly", "explain"}
    if verb in present_singular:
        return AgreementResult(
            not plural,
            1.25 if not plural else 0.35,
            "third-person singular agreement",
        )
    if verb in present_plural:
        return AgreementResult(
            plural,
            1.25 if plural else 0.35,
            "plural present agreement",
        )
    return AgreementResult(True, 1.0, "agreement not constrained")


def article_for(noun: str) -> str:
    noun = noun.casefold()
    if noun in UNCOUNTABLE_NOUNS:
        return "the"
    if noun in {"university", "user", "unicorn", "european"}:
        return "a"
    if noun.startswith(("a", "e", "i", "o", "u")):
        return "an"
    if noun.startswith(("hour", "honest", "heir")):
        return "an"
    return "a"


def verb_forms(base: str) -> dict[str, str]:
    base = base.casefold()
    if base in IRREGULAR_VERBS:
        third, past, participle, present = IRREGULAR_VERBS[base]
        return {
            "base": base,
            "third_singular": third,
            "past": past,
            "past_participle": participle,
            "present_participle": present,
        }
    if base.endswith("ie"):
        participle = base[:-2] + "ying"
    elif base.endswith("e"):
        participle = base[:-1] + "ing"
    else:
        participle = _regular_stem(base) + "ing"
    if base.endswith(("s", "x", "z", "ch", "sh", "o")):
        third = base + "es"
    elif re.search(r"[bcdfghjklmnpqrstvwxyz]y$", base):
        third = base[:-1] + "ies"
    else:
        third = base + "s"
    if base.endswith("e"):
        past = base + "d"
    elif re.search(r"[bcdfghjklmnpqrstvwxyz]y$", base):
        past = base[:-1] + "ied"
    else:
        past = _regular_stem(base) + "ed"
    return {
        "base": base,
        "third_singular": third,
        "past": past,
        "past_participle": past,
        "present_participle": participle,
    }


def _regular_stem(base: str) -> str:
    if (
        len(base) <= 4
        and base not in {"open", "visit"}
        and re.search(r"[^aeiou][aeiou][bcdfghjklmnpqrstvwxyz]$", base)
        and not base.endswith(("w", "x", "y"))
    ):
        return base + base[-1]
    return base


def comparative(adjective: str) -> tuple[str, str]:
    adjective = adjective.casefold()
    if adjective in IRREGULAR_COMPARATIVE:
        return IRREGULAR_COMPARATIVE[adjective]
    if re.search(r"[^aeiou]y$", adjective):
        return adjective[:-1] + "ier", adjective[:-1] + "iest"
    if adjective.endswith("e"):
        return adjective + "r", adjective + "st"
    if (
        len(adjective) <= 4
        and adjective not in {"even", "open"}
        and re.search(r"[^aeiou][aeiou][bcdfghjklmnpqrstvwxyz]$", adjective)
        and not adjective.endswith(("w", "x", "y"))
    ):
        return adjective + adjective[-1] + "er", adjective + adjective[-1] + "est"
    if len(adjective) <= 4:
        return adjective + "er", adjective + "est"
    return "more " + adjective, "most " + adjective


def modal_requires_base(modal: str) -> bool:
    return modal.casefold() in MODAL_AUXILIARIES


def candidate_grammar_multiplier(history: list[str], candidate: str) -> float:
    """Calibrate a candidate without overriding the learned distribution."""
    previous = next(
        (
            token.casefold()
            for token in reversed(history)
            if re.fullmatch(r"[^\W\d_]+(?:['’-][^\W\d_]+)*", token)
        ),
        None,
    )
    return candidate_grammar_multiplier_for_previous(previous, candidate)


def candidate_grammar_multiplier_for_previous(
    previous: str | None,
    candidate: str,
) -> float:
    """Apply a candidate constraint using a pre-resolved preceding word."""
    candidate = candidate.casefold()
    if previous is None:
        if candidate in {"a", "an", "the", "this", "that"}:
            return 1.15
        return 1.0

    previous = previous.casefold()
    if previous in MODAL_AUXILIARIES:
        if candidate.endswith(("ed", "ing", "s")):
            return 0.35
        if candidate in {"be", "have", "do"}:
            return 1.25
        if candidate in IRREGULAR_VERBS:
            return 1.25
        return 1.12

    if previous in DETERMINER_WORDS:
        if candidate in UNCOUNTABLE_NOUNS:
            return 1.15
        if candidate.endswith(("s", "x", "ch", "sh")) or candidate in IRREGULAR_NOUNS:
            if previous in {"a", "an"}:
                return 0.75
            return 1.10
        if candidate in MODAL_AUXILIARIES or candidate in PREPOSITION_WORDS:
            return 0.30
        return 1.10

    if previous in PREPOSITION_WORDS:
        if candidate in DETERMINER_WORDS or candidate in PERSONAL_SINGULAR or candidate in PERSONAL_PLURAL:
            return 1.20
        if candidate in MODAL_AUXILIARIES or candidate in {"is", "are", "was", "were"}:
            return 0.35

    if previous in {"is", "are", "was", "were"}:
        if candidate.endswith(("ed", "ing")):
            return 1.10
        if candidate in LINKING_VERBS:
            return 0.45

    if previous in SUBORDINATING_CONJUNCTIONS:
        if candidate in PERSONAL_SINGULAR or candidate in PERSONAL_PLURAL:
            return 1.20
        if candidate in MODAL_AUXILIARIES:
            return 1.10

    if previous in COORDINATING_CONJUNCTIONS:
        if candidate in {".", "?", "!"}:
            return 0.20
        if candidate in PERSONAL_SINGULAR or candidate in PERSONAL_PLURAL:
            return 1.15

    if candidate in {",", ";", ":"}:
        return 0.70
    return 1.0
