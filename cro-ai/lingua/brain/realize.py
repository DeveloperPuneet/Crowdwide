"""Turn logical literals back into English.

Pipeline (generate -> rank -> verify):
  1. produce several grammatical paraphrases of a literal,
  2. rank them with Lingua's learned n-gram language model (fluency only),
  3. keep only paraphrases that the parser reads back as *exactly* the same
     literal; otherwise fall back to formal notation.
So the language model can influence wording but never meaning.
"""
from __future__ import annotations

import json
import math
from functools import lru_cache

from ..text import tokens as lingua_tokens
from .logic import Lit
from ..english_grammar import verb_forms
from .morph import article, pluralize_phrase, third_person
from .nlu import Lexicon
from .reader import Reader


def formal(lit: Lit) -> str:
    return f"{'not ' if lit.neg else ''}{lit.pred}({lit.a}, {lit.b})"


class FluencyScorer:
    """Average log-probability of a sentence under Lingua's learned n-gram counts."""

    def __init__(self, con):
        self.con = con
        self._cache: dict[tuple, tuple[int, dict]] = {}
        self._vocab = None

    def _context(self, order: int, context: list[str]):
        key = (order, tuple(context))
        if key not in self._cache:
            rows = self.con.execute(
                "SELECT next_token, count FROM generation_counts WHERE ngram_order=? AND context_json=?",
                (order, json.dumps(context, ensure_ascii=False, separators=(",", ":"))),
            ).fetchall()
            counts = {r[0]: r[1] for r in rows}
            self._cache[key] = (sum(counts.values()), counts)
        return self._cache[key]

    def score(self, sentence: str) -> float | None:
        try:
            total, _ = self._context(1, [])
            if total == 0:
                return None
            toks = lingua_tokens(sentence)
            if not toks:
                return None
            if toks[-1] not in {".", "!", "?"}:
                toks.append(".")
            seq = ["<s>", "<s>", *toks, "</s>"]
            vocab_size = max(1000, total // 10)
            logp = 0.0
            for i in range(2, len(seq)):
                p = 0.0
                for order, weight in ((3, 0.6), (2, 0.3), (1, 0.1)):
                    ctx = seq[i - (order - 1):i] if order > 1 else []
                    ctx_total, counts = self._context(order, ctx)
                    if order == 1:
                        p += weight * (counts.get(seq[i], 0) + 0.1) / (ctx_total + 0.1 * vocab_size)
                    elif ctx_total:
                        p += weight * counts.get(seq[i], 0) / ctx_total
                logp += math.log(max(p, 1e-9))
            return logp / (len(seq) - 2)
        except Exception:
            return None


# ---------------------------------------------------------------- surfaces
def _cap(s: str) -> str:
    return s[:1].upper() + s[1:]


def _title(term: str) -> str:
    return " ".join(w[:1].upper() + w[1:] for w in term.split(" "))


class Surface:
    def __init__(self, lex: Lexicon):
        self.lex = lex
        self.episodic = False  # events are about particular things: "the cat chased the mouse"

    def kind(self, term):
        return self.lex.kinds.get(term) or self.lex.new_kinds.get(term) or "count"

    def np(self, term: str, plural: bool = True) -> str:
        k = self.kind(term)
        if term[:1].isdigit():
            return term
        if k == "proper":
            return _title(term)
        if k == "mass":
            return term
        if k == "definite" or (self.episodic and k == "count"):
            return "the " + term
        return pluralize_phrase(term) if plural else f"{article(term)} {term}"

    def noun_object(self, term: str) -> str:
        """Object position of 'has/eats': plural for count nouns."""
        return self.np(term, plural=True)

    def agree(self, term: str, plural: bool) -> bool:
        k = self.kind(term)
        return plural and k == "count"


def _verb_phrase(vp: str, singular_subject: bool, neg: bool) -> str:
    words = vp.split(" ")
    base = words[0]
    rest = " ".join(words[1:])
    if neg:
        out = f"{'does' if singular_subject else 'do'} not {base}"
    else:
        out = third_person(base) if singular_subject else base
    return f"{out} {rest}".strip()


HEDGE_WORDS = {"some": ("Some", "sometimes"), "most": ("Most", "usually"),
               "few": ("Few", "rarely"), "maybe": ("Perhaps", "possibly")}
AUXILIARIES = {"is", "are", "can", "has", "have", "does", "do", "was", "were", "had", "did"}


def past_form(base: str) -> str:
    return verb_forms(base)["past"]


def _verb_phrase_t(vp: str, singular_subject: bool, neg: bool, past: bool) -> str:
    if not past:
        return _verb_phrase(vp, singular_subject, neg)
    words = vp.split(" ")
    base, rest = words[0], " ".join(words[1:])
    out = f"did not {base}" if neg else past_form(base)
    return f"{out} {rest}".strip()


def _hedge_variants(sentence: str, subj: str, plural_subject: bool, hedge: str) -> list[str]:
    quant, adverb = HEDGE_WORDS[hedge]
    out = []
    head = _cap(subj)
    if sentence.startswith(head):
        rest = sentence[len(head):]
        if hedge == "maybe":
            out.append(f"Perhaps {subj}{rest}")
        elif plural_subject:
            out.append(f"{quant} {subj}{rest}")
        words = rest.split(" ")
        for i, w in enumerate(words):
            if w in AUXILIARIES:
                out.append(f"{head} " + " ".join(words[1:i + 1] + [adverb] + words[i + 1:]))
                break
        else:
            out.append(f"{head} {adverb}{rest}")
    return out


def _forms(lit: Lit, lex: Lexicon, past: bool, hedge: str | None) -> list[str]:
    S = Surface(lex)
    S.episodic = past
    out: list[str] = []
    a, b, p, neg = lit.a, lit.b, lit.pred, lit.neg
    ka = S.kind(a)
    forms = [True, False] if ka == "count" else [True]  # plural subject, then singular
    if past and ka == "count":
        forms = [False]
    for plural in forms:
        subj = S.np(a, plural=plural)
        plural_subject = plural and ka == "count"
        be = ("were" if past else "are") if plural_subject else ("was" if past else "is")
        n = " not" if neg else ""
        sing = not plural_subject
        made: list[str] = []
        if p == "isa":
            kb = S.kind(b)
            if kb == "proper":
                obj = S.np(b)
            elif be in ("are", "were"):
                obj = pluralize_phrase(b)
            elif kb == "definite":
                obj = "the " + b
            else:
                obj = f"{article(b)} {b}"
            made.append(f"{_cap(subj)} {be}{n} {obj}.")
            if not neg and not past and not hedge and plural_subject:
                made.append(f"{_cap(subj)} are a kind of {b}." if False else f"All {subj} are {obj}.")
        elif p == "prop":
            made.append(f"{_cap(subj)} {be}{n} {b}.")
        elif p == "can":
            if past:
                continue
            made.append(f"{_cap(subj)} {'cannot' if neg else 'can'} {b}.")
            if not neg:
                made.append(f"{_cap(subj)} {be} able to {b}.")
        elif p == "does":
            made.append(f"{_cap(subj)} {_verb_phrase_t(b, sing, neg, past)}.")
        elif p == "has":
            if past:
                verb = "did not have" if neg else "had"
            else:
                verb = ("does not have" if sing else "do not have") if neg else ("has" if sing else "have")
            made.append(f"{_cap(subj)} {verb} {S.noun_object(b)}.")
        elif p.startswith("rel:"):
            verb, _, prep = p[4:].partition("_")
            vp = _verb_phrase_t(verb, sing, neg, past)
            tail = f"{prep} " if prep else ""
            made.append(f"{_cap(subj)} {vp} {tail}{S.noun_object(b)}.")
        elif p == "part_of":
            made.append(f"{_cap(subj)} {be}{n} part of {S.np(b, plural=(be in ('are', 'were')))}.")
        elif p == "made_of":
            made.append(f"{_cap(subj)} {be}{n} made of {S.np(b, plural=True)}.")
        elif p == "in":
            made.append(f"{_cap(subj)} {be}{n} in {S.np(b, plural=True)}.")
        elif p.startswith("is_"):
            made.append(f"{_cap(subj)} {be}{n} {p[3:]} {S.np(b, plural=True)}.")
        elif p.endswith("_of") and not p.startswith(("cmp:", "rel:")) and p != "made_of":
            role = p[:-3].replace("_", " ")
            made.append(f"{_cap(subj)} {be}{n} the {role} of {S.np(b, plural=True)}.")
        elif p.startswith("cmp:"):
            made.append(f"{_cap(subj)} {be}{n} {p[4:]} than {S.np(b, plural=True)}.")
        elif p == "syn" and not neg and not past:
            out += [f"{_cap(a)} is another word for {b}.", f"{_cap(a)} means {b}."]
            return out
        elif p == "opp" and not neg and not past:
            out += [f"{_cap(a)} is the opposite of {b}.", f"{_cap(a)} and {b} are opposites."]
            return out
        elif p == "disj" and not neg and not past:
            out.append(f"No {pluralize_phrase(a)} are {pluralize_phrase(b)}.")
            out.append(f"No {a} is {article(b)} {b}.")
            return out
        for sentence in made:
            if hedge:
                out.extend(_hedge_variants(sentence, subj, plural_subject, hedge))
            else:
                out.append(sentence)
    return out


def paraphrases(lit: Lit, lex: Lexicon) -> list[str]:
    pred = lit.pred
    past = pred.startswith("ep:")
    if past:
        pred = pred[3:]
    hedge = None
    for h in HEDGE_WORDS:
        if pred.startswith(h + ":"):
            hedge, pred = h, pred[len(h) + 1:]
            break
    return _forms(lit._replace(pred=pred), lex, past, hedge)


@lru_cache(maxsize=1)
def _empty() -> None:  # pragma: no cover - keeps lru_cache import used for type tools
    return None


def verified(lit: Lit, sentence: str, lex: Lexicon, equivalents: tuple = ()) -> bool:
    reading = Reader(lex).probe(sentence)
    if reading.reason is not None or len(reading.lits) != 1:
        return False
    return reading.lits[0] == lit or reading.lits[0] in equivalents


def realize(lit: Lit, lex: Lexicon, scorer: FluencyScorer | None = None, equivalents: tuple = ()) -> str:
    """Best verified English sentence for ``lit`` (formal notation as a safe fallback)."""
    sentences = paraphrases(lit, lex)
    if lit.neg and lit.pred == "isa" and Lit(False, "disj", lit.a, lit.b) in equivalents:
        sentences += paraphrases(Lit(False, "disj", lit.a, lit.b), lex)
    candidates = [s for s in sentences if verified(lit, s, lex, equivalents)]
    if not candidates:
        return formal(lit)
    if scorer is not None and len(candidates) > 1:
        scored = [(scorer.score(c), i, c) for i, c in enumerate(candidates)]
        if any(s is not None for s, _, _ in scored):
            scored.sort(key=lambda t: (-(t[0] if t[0] is not None else -1e9), t[1]))
            return scored[0][2]
    return candidates[0]
