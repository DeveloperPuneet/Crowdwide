"""Expression: say what the brain knows in many different, *verified* ways.

Given a set of propositions the expresser can write them as separate sentences,
merge them ("Cats are small, furry and cute."), use pronouns, add connectives,
swap in synonyms the brain has learned, vary quantifier/adverb wording, and pick
among the variants with Lingua's n-gram model (plus a seeded random choice so
repeated requests differ).

Nothing is trusted blindly: the finished text is read back by the same Reader
that understands your sentences, and it is used only if it yields exactly the
same set of propositions (up to synonyms).  Otherwise a plainer version is used.
"""
from __future__ import annotations

import math
import random
import re
from dataclasses import dataclass, field

from ..text import sentences as split_sentences
from .logic import Lit
from .morph import pluralize_phrase
from .nlu import Lexicon
from .reader import Reader
from .realize import Surface, _cap, formal, paraphrases

ORDER = ["isa", "syn", "opp", "prop", "can", "does", "has", "made_of", "part_of", "in"]
LEADS = {
    "yes": ["Yes.", "Yes, that's right.", "Correct.", "Indeed.", "That's true.", "Yes — as far as I know."],
    "no": ["No.", "No, that's not the case.", "That's incorrect.", "No — I know otherwise."],
    "unknown": ["I don't know.", "I can't tell from what I know.", "I'm not sure — nothing I know settles that.",
                "I have no way to prove that either way."],
}
CONNECTIVES = ["Also,", "In addition,", "Moreover,", "Furthermore,", "Besides,"]


def _rank(pred: str) -> int:
    base = pred.split(":")[-1] if pred.startswith(("some:", "most:", "few:", "maybe:", "ep:")) else pred
    if pred.startswith(("some:", "most:", "few:", "maybe:")):
        return 20
    if pred.startswith("ep:"):
        return 30
    for i, p in enumerate(ORDER):
        if pred == p:
            return i
    if pred.startswith("rel:"):
        return 12
    if pred.startswith("cmp:"):
        return 15
    return 14


def plural_form_of(lex, subject: str) -> str:
    return _cap(Surface(lex).np(subject, plural=True))


def _join_list(items: list[str]) -> str:
    if len(items) == 1:
        return items[0]
    return ", ".join(items[:-1]) + " and " + items[-1]


@dataclass
class Rendering:
    text: str
    verified: bool
    features: list[str] = field(default_factory=list)


class Expresser:
    def __init__(self, mind):
        self.mind = mind

    # ----------------------------------------------------------------- helpers
    @property
    def lex(self) -> Lexicon:
        return self.mind.lex

    def _canon_map(self) -> dict[str, str]:
        """Synonym classes -> one representative, so alias wording compares equal."""
        parent: dict[str, str] = {}

        def find(x):
            while parent.setdefault(x, x) != x:
                parent[x] = parent[parent[x]]
                x = parent[x]
            return x

        self.mind.engine.saturate()
        for lit in self.mind.engine.store:
            if lit.pred == "syn" and not lit.neg:
                parent[find(lit.a)] = find(lit.b)
        return {k: find(k) for k in list(parent)}

    def _canon(self, lits, cmap):
        return {l._replace(a=cmap.get(l.a, l.a), b=cmap.get(l.b, l.b)) for l in lits}

    def aliases(self, term: str) -> list[str]:
        out = []
        self.mind.engine.saturate()
        for lit in self.mind.engine.store:
            if lit.pred == "syn" and not lit.neg and lit.a == term:
                out.append(lit.b)
        return sorted(out)

    def variants(self, lit: Lit) -> list[str]:
        """All paraphrases of one proposition that read back as exactly that proposition."""
        from .realize import verified
        return [s for s in paraphrases(lit, self.lex) if verified(lit, s, self.lex)]

    def _pick(self, rng: random.Random, candidates: list[str], temperature: float) -> str:
        if len(candidates) == 1 or temperature <= 0:
            return candidates[0]
        scores = []
        for c in candidates:
            sc = self.mind.scorer.score(c)
            scores.append(sc if sc is not None else -8.0)
        top = max(scores)
        weights = [math.exp((s - top) / max(temperature, 1e-6)) for s in scores]
        return rng.choices(candidates, weights=weights, k=1)[0]

    def same_meaning(self, text: str, target: list[Lit]) -> bool:
        reader = Reader(Lexicon(kinds={**self.lex.kinds, **self.lex.new_kinds}, verbs=set(self.lex.verbs),
                                learn_verbs=False))
        got: set[Lit] = set()
        for reading in reader.read_text(text):
            if reading.reason or reading.rules:
                return False
            got.update(reading.lits)
        cmap = self._canon_map()
        return self._canon(got, cmap) == self._canon(target, cmap)

    # ---------------------------------------------------------------- merging
    def _tokens(self, sentence: str) -> list[str]:
        return sentence.rstrip(".").split(" ")

    def _merge_by_subject(self, items: list[tuple[Lit, str]]) -> list[tuple[list[Lit], str]]:
        """Join consecutive sentences with a shared opening: 'Cats can purr.' + 'Cats can climb.'"""
        out: list[tuple[list[Lit], str]] = []
        i = 0
        while i < len(items):
            group = [items[i]]
            prefix = self._tokens(items[i][1])
            j = i + 1
            while j < len(items):
                toks = self._tokens(items[j][1])
                k = 0
                while k < min(len(prefix), len(toks)) and prefix[k] == toks[k]:
                    k += 1
                if (k >= 2 and k < len(toks) and k < len(prefix) and len(toks) - k <= 5
                        and items[j][0].pred == group[0][0].pred and items[j][0].neg == group[0][0].neg):
                    prefix = prefix[:k]
                    group.append(items[j])
                    j += 1
                else:
                    break
            if len(group) > 1:
                tails = [" ".join(self._tokens(s)[len(prefix):]) for _, s in group]
                articled = {t.split(" ")[0] in {"a", "an", "the"} for t in tails}
                if all(tails) and len(set(tails)) == len(tails) and len(articled) == 1:
                    text = " ".join(prefix) + " " + _join_list(tails) + "."
                    out.append(([l for l, _ in group], text))
                    i = j
                    continue
            out.append(([items[i][0]], items[i][1]))
            i += 1
        return out

    def _merge_by_object(self, items: list[tuple[list[Lit], str]]) -> list[tuple[list[Lit], str]]:
        """'Dogs are mammals.' + 'Cats are mammals.'  ->  'Dogs and cats are mammals.'"""
        out: list[tuple[list[Lit], str]] = []
        i = 0
        while i < len(items):
            group = [items[i]]
            suffix = self._tokens(items[i][1])
            j = i + 1
            while j < len(items):
                toks = self._tokens(items[j][1])
                k = 0
                while k < min(len(suffix), len(toks)) and suffix[-1 - k] == toks[-1 - k]:
                    k += 1
                if k >= 2 and k < len(toks) and k < len(suffix) and len(toks) - k <= 3 and len(suffix) - k <= 3:
                    suffix = suffix[len(suffix) - k:]
                    group.append(items[j])
                    j += 1
                else:
                    break
            if len(group) > 1:
                heads = []
                for _, s in group:
                    t = self._tokens(s)
                    heads.append(" ".join(t[:len(t) - len(suffix)]))
                if all(heads) and len(set(heads)) == len(heads):
                    heads = [heads[0]] + [h[:1].lower() + h[1:] for h in heads[1:]]
                    text = _join_list(heads) + " " + " ".join(suffix) + "."
                    out.append(([l for ls, _ in group for l in ls], text))
                    i = j
                    continue
            out.append(items[i])
            i += 1
        return out

    # ----------------------------------------------------------------- render
    def render(self, lits: list[Lit], seed: int | None = None, variety: float = 0.6, pronouns: bool = True,
               aggregate: bool = True, connectives: bool = True, synonyms: bool = True) -> Rendering:
        rng = random.Random(seed)
        lits = list(dict.fromkeys(lits))
        features: list[str] = []
        plain = self._plain(lits, rng, 0.0)
        for attempt in range(6):
            opts = dict(pronouns=pronouns and attempt < 3, aggregate=aggregate and attempt < 4,
                        connectives=connectives and attempt < 2, synonyms=synonyms and attempt < 1)
            text, feats = self._compose(lits, rng, variety if attempt < 5 else 0.0, **opts)
            if text and self.same_meaning(text, lits):
                return Rendering(text, True, feats)
        return Rendering(plain, self.same_meaning(plain, lits), ["plain fallback"])

    def _plain(self, lits, rng, temperature) -> str:
        sentences = []
        for lit in lits:
            v = self.variants(lit)
            sentences.append(self._pick(rng, v, temperature) if v else formal(lit))
        return " ".join(sentences)

    def _compose(self, lits, rng, variety, pronouns, aggregate, connectives, synonyms):
        feats: list[str] = []
        ordered_subjects: list[str] = []
        by_subject: dict[str, list[Lit]] = {}
        for lit in lits:
            if lit.a not in by_subject:
                ordered_subjects.append(lit.a)
            by_subject.setdefault(lit.a, []).append(lit)
        paragraphs: list[str] = []
        for si, subject in enumerate(ordered_subjects):
            group = sorted(by_subject[subject], key=lambda l: (_rank(l.pred), l.pred, l.b))
            items: list[tuple[Lit, str]] = []
            surf = Surface(self.lex)
            plural_form = _cap(surf.np(subject, plural=True))
            number = (getattr(self, "force_number", None) or rng.choice(["plural", "singular"])) if surf.kind(subject) == "count" else "plural"

            def right_number(sentence: str) -> bool:
                head = sentence.split(" ")[:3]
                is_plural = sentence.startswith(plural_form + " ") or any(
                    sentence.startswith(q + " " + plural_form.lower() + " ") for q in ("Some", "Most", "Few", "All", "No"))
                if surf.kind(subject) != "count":
                    return True
                return is_plural if number == "plural" else not is_plural

            for lit in group:
                shown = lit
                if synonyms and rng.random() < 0.5 * variety:
                    alias_a = self.aliases(lit.a)
                    alias_b = self.aliases(lit.b) if lit.pred not in {"can", "does"} else []
                    if alias_b and rng.random() < 0.5:
                        shown = shown._replace(b=rng.choice(alias_b))
                        feats.append("synonym")
                    elif alias_a and shown.a == lit.a:
                        shown = shown._replace(a=rng.choice(alias_a))
                        feats.append("synonym")
                v = self.variants(shown) or self.variants(lit)
                if not v:
                    items.append((lit, formal(lit)))
                    continue
                same = [c for c in v if right_number(c)]
                items.append((lit, self._pick(rng, same or v, variety)))
            merged = [([l], s) for l, s in items]
            if aggregate:
                merged = self._merge_by_subject(items)
                if len(merged) < len(items):
                    feats.append("merged facts")
            sentences = [s for _, s in merged]
            if pronouns and len(sentences) > 1:
                subj_forms = {_cap(Surface(self.lex).np(subject, plural=p)) for p in (True, False)}
                kind = Surface(self.lex).kind(subject)
                for k in range(1, len(sentences)):
                    for form in sorted(subj_forms, key=len, reverse=True):
                        if sentences[k].startswith(form + " "):
                            is_plural_form = form == plural_form_of(self.lex, subject)
                            use = "They" if (is_plural_form and kind == "count") else "It"
                            sentences[k] = use + sentences[k][len(form):]
                            feats.append("pronoun")
                            break
            if connectives and len(sentences) > 2:
                for k in range(2, len(sentences), 2):
                    if rng.random() < 0.7 * variety + 0.1:
                        c = rng.choice(CONNECTIVES)
                        s = sentences[k]
                        sentences[k] = f"{c} {s[:1].lower() + s[1:]}"
                        feats.append("connective")
            paragraphs.append(" ".join(sentences))
        return " ".join(paragraphs), sorted(set(feats))

    # -------------------------------------------------------------- answer lead
    def lead(self, kind: str, rng: random.Random | None = None) -> str:
        rng = rng or random.Random()
        return rng.choice(LEADS[kind])

    # --------------------------------------------------------------- rephrase
    def rephrase(self, lits: list[Lit], n: int = 3, seed: int = 0) -> list[Rendering]:
        out: list[Rendering] = []
        seen: set[str] = set()
        for k in range(n * 6):
            r = self.render(lits, seed=seed + k, variety=0.5 + 0.1 * (k % 5))
            if r.text not in seen and r.verified:
                seen.add(r.text)
                out.append(r)
            if len(out) >= n:
                break
        return out
