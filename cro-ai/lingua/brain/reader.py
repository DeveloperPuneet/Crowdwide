"""Discourse-aware reading layer on top of ``nlu``.

Turns running text (a handful of sentences, a paragraph) into knowledge:

* pronouns ("It can purr.") are resolved to the previous subject, and the
  reading says how it resolved them;
* hedged statements ("Most birds can fly", "Cats sometimes bite") become
  strength-tagged facts (``some:``, ``most:``, ``few:``, ``maybe:``) that are
  remembered and reported but never over-generalised;
* past tense becomes episodic facts (``ep:``) that are not inherited by classes;
* definitions: "X means Y", "X is another word for Y", "X is a kind of Y",
  "X is the opposite of Y", "A dog is an animal that barks";
* relative-clause rules: "Birds that fly are light." -> a real rule;
* unknown verbs are discovered from English agreement (see ``nlu._guess_verb``).

Anything else is refused with a reason, never guessed.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field

from ..english_grammar import IRREGULAR_VERBS
from ..text import sentences as split_sentences
from . import nlu
from .logic import Lit, Rule
from .morph import BASE_VERBS, PREPS, pluralize_phrase, singular, third_person
from .nlu import (ALL_Q, DET, Lexicon, NP, Unsupported, make_np, normalize, predicate_lits,
                  tokenize, _split_items)

FILLER_ADVERBS = {"also", "just", "really", "still", "even", "actually", "simply", "then", "now"}
STRENGTH = {
    "some": "some", "several": "some", "many": "some", "sometimes": "some", "occasionally": "some",
    "most": "most", "usually": "most", "often": "most", "generally": "most", "typically": "most",
    "mostly": "most", "commonly": "most", "frequently": "most", "normally": "most",
    "few": "few", "rarely": "few", "seldom": "few", "hardly": "few",
    "probably": "maybe", "maybe": "maybe", "perhaps": "maybe", "likely": "maybe", "possibly": "maybe",
}
MODAL_SOME = {"may", "might", "could"}
UNSUPPORTED_MODALS = {"will", "would", "should", "must", "shall"}
RELATIVE = {"that", "which", "who"}
AUX = {"is", "are", "can", "has", "have", "do", "does"}
SUBJECT_PRONOUNS = {"it": "it", "he": "it", "she": "it", "they": "they"}
_IRREG_PAST = {}
for _base, (_third, _past, _part, _ing) in IRREGULAR_VERBS.items():
    _IRREG_PAST.setdefault(_past, _base)
    _IRREG_PAST.setdefault(_part, _base)
_IRREG_EXTRA = {
    "stood": "stand", "felt": "feel", "wore": "wear", "went": "go", "saw": "see", "ate": "eat", "drank": "drink",
    "ran": "run", "swam": "swim", "flew": "fly", "sang": "sing", "spoke": "speak", "wrote": "write", "took": "take",
    "gave": "give", "made": "make", "came": "come", "knew": "know", "grew": "grow", "threw": "throw",
    "drew": "draw", "found": "find", "heard": "hear", "kept": "keep", "left": "leave", "lost": "lose",
    "met": "meet", "paid": "pay", "read": "read", "said": "say", "sat": "sit", "slept": "sleep", "told": "tell",
    "thought": "think", "understood": "understand", "woke": "wake", "won": "win", "bought": "buy",
    "brought": "bring", "built": "build", "caught": "catch", "chose": "choose", "dug": "dig", "fell": "fall",
    "fought": "fight", "forgot": "forget", "got": "get", "held": "hold", "hid": "hide", "hurt": "hurt",
    "led": "lead", "lay": "lie", "rang": "ring", "rose": "rise", "sold": "sell", "sent": "send", "shook": "shake",
    "shone": "shine", "sank": "sink", "taught": "teach", "tore": "tear", "began": "begin", "broke": "break",
    "blew": "blow", "bit": "bite", "bent": "bend", "swung": "swing", "stole": "steal", "stuck": "stick",
    "spun": "spin", "slid": "slide", "sought": "seek", "put": "put", "set": "set", "cut": "cut", "hit": "hit",
    "shut": "shut", "spread": "spread", "burnt": "burn", "dreamt": "dream", "learnt": "learn", "spent": "spend",
    "lit": "light", "froze": "freeze", "rode": "ride", "wept": "weep", "fled": "flee", "overcame": "overcome",
}
for _k, _v in _IRREG_EXTRA.items():
    _IRREG_PAST.setdefault(_k, _v)
_IRREG_PAST.pop("was", None)
_IRREG_PAST.pop("were", None)
_IRREG_PAST.pop("been", None)
_IRREG_PAST.pop("had", None)
_IRREG_PAST.pop("did", None)


@dataclass
class Reading:
    sentence: str
    lits: list[Lit] = field(default_factory=list)
    rules: list[Rule] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)
    reason: str | None = None

    @property
    def ok(self) -> bool:
        return self.reason is None and bool(self.lits or self.rules)


def _guess_ed_base(w: str) -> str:
    stem = w[:-2]
    if w.endswith("ied"):
        return w[:-3] + "y"
    if len(stem) > 2 and stem[-1] == stem[-2] and stem[-1] not in "lsz":
        return stem[:-1]
    if stem[-1:] in {"v", "c", "z", "u"} or stem.endswith(("at", "iz", "ng", "rg", "os", "ak")) and False:
        return stem + "e"
    return stem


def _past_base(word: str, lex: Lexicon) -> str | None:
    w = word.lower()
    if w in _IRREG_PAST:
        return _IRREG_PAST[w]
    if not w.endswith("ed") or len(w) < 5:
        return None
    known = BASE_VERBS | lex.verbs
    stem = w[:-2]
    candidates = [stem, w[:-1]]
    if w.endswith("ied"):
        candidates.insert(0, w[:-3] + "y")
    if len(stem) > 2 and stem[-1] == stem[-2]:
        candidates.insert(0, stem[:-1])
    for c in candidates:
        if c in known:
            return c
    return None


def _unknown_past(w: str, lex: Lexicon, prev: str) -> str | None:
    """-ed word after a noun, with no other verb: probably a regular past-tense verb."""
    if (lex.learn_verbs and w.endswith("ed") and len(w) > 4 and w.isalpha() and prev not in DET
            and prev not in {"is", "are", "am", "not", "and", "very", "be", "been"} and w not in lex.known_terms()):
        base = _guess_ed_base(w)
        lex.verbs.add(base)
        lex.learned.append(base)
        return base
    return None


class Reader:
    def __init__(self, lex: Lexicon):
        self.lex = lex
        self.last_subject: str | None = None  # term of the previous sentence's subject
        self.resolve_pronouns = True

    # ---------------------------------------------------------------- public
    def read_text(self, text: str) -> list[Reading]:
        sents = split_sentences(text) or ([text] if text.strip() else [])
        return [self.read(s) for s in sents]

    def read(self, sentence: str) -> Reading:
        reading = Reading(sentence)
        verbs_before = set(self.lex.verbs)
        try:
            self._read(sentence, reading)
        except (Unsupported, ValueError) as exc:
            reading.reason = exc.reason if isinstance(exc, Unsupported) else str(exc)
            reading.lits, reading.rules = [], []
            self.lex.verbs.intersection_update(verbs_before)
            self.lex.learned.clear()
        if reading.ok and reading.lits:
            self.last_subject = reading.lits[0].a if not reading.lits[0].a.startswith("?") else self.last_subject
        return reading

    def probe(self, sentence: str) -> Reading:
        """Read one sentence with no discourse state and no side effects (used to verify wording)."""
        lex = Lexicon(kinds={**self.lex.kinds, **self.lex.new_kinds}, verbs=set(self.lex.verbs),
                      learn_verbs=False)
        return Reader(lex).read(sentence)

    def read_question(self, text: str):
        """Parse a question that may contain hedges ("Do most birds fly?") or the past tense."""
        s = normalize(text).strip().rstrip("?!. ")
        toks = tokenize(s)
        toks, tense = self._tense_question(toks)
        toks, strength = self._hedges(toks)
        question = nlu.parse_question(" ".join(toks), self.lex)
        prefix = ("ep:" if tense else "") + ((strength + ":") if strength else "")
        if question is not None and prefix and question.kind == "check":
            question.alts = [l._replace(pred=prefix + l.pred) for l in question.alts[:1]]
        elif question is not None and prefix:
            raise Unsupported("hedged or past-tense list questions are not supported")
        return question

    def _tense_question(self, toks: list[str]) -> tuple[list[str], str]:
        if toks and toks[0].lower() in {"was", "were"}:
            return [("is" if toks[0].lower() == "was" else "are")] + toks[1:], "past"
        if toks and toks[0].lower() == "did":
            rest = list(toks[1:])
            return ["does"] + rest, "past"
        return toks, ""

    # --------------------------------------------------------------- internals
    def _read(self, sentence: str, reading: Reading) -> None:
        s = normalize(sentence).strip()
        s = re.sub(r"[\"“”]", "", s).rstrip(".!; ").strip()
        if not s:
            raise Unsupported("empty sentence")
        if "=>" in s or nlu.FORMAL.match(s):
            parsed = nlu.parse_statement(s, self.lex)
            self._take(parsed, reading)
            return
        if self._lexical(s, reading):
            return
        toks = tokenize(s)
        low = [t.lower() for t in toks]
        if low and low[0] == "if":
            self._take(nlu.parse_statement(s, self.lex), reading)
            return
        toks = self._strip_connective(toks)
        toks = self._pronouns(toks, reading)
        toks, tense = self._tense(toks)
        toks, strength = self._hedges(toks)
        text = " ".join(toks)
        rel = self._relative(toks, reading)
        if rel is not None:
            lits, rules = rel
        else:
            parsed = nlu.parse_statement(text, self.lex)
            if parsed.reason:
                raise Unsupported(parsed.reason)
            lits, rules = parsed.lits, parsed.rules
        prefix = ("ep:" if tense == "past" else "") + ((strength + ":") if strength else "")
        if prefix:
            if rules:
                raise Unsupported("rules cannot be hedged or in the past tense")
            lits = [l._replace(pred=prefix + l.pred) for l in lits]
        reading.lits, reading.rules = lits, rules
        if self.lex.learned:
            reading.notes.append("learned verb(s) from sentence structure: " + ", ".join(dict.fromkeys(self.lex.learned)))
            self.lex.learned.clear()

    def _take(self, parsed: nlu.Parsed, reading: Reading) -> None:
        if parsed.reason:
            raise Unsupported(parsed.reason)
        reading.lits, reading.rules = parsed.lits, parsed.rules

    # ------------------------------------------------------- lexical statements
    def _term(self, toks: list[str]) -> str:
        np_ = make_np(toks, self.lex)
        if np_ is None:
            raise Unsupported("I could not read a word or noun phrase in that definition")
        return np_.term

    def _lexical(self, s: str, reading: Reading) -> bool:
        low = s.lower()
        m = re.match(r"^(.+?)\s+(?:means|is another word for|is a synonym (?:of|for)|is the same as|"
                     r"is also called|is also known as|is called|are called|is also named)\s+(.+)$", s, re.I)
        if m and not re.search(r"\b(that|which|when|if|because)\b", m.group(2), re.I):
            a, b = self._term(tokenize(m.group(1))), self._term(tokenize(m.group(2)))
            reading.lits = [Lit(False, "syn", a, b)]
            return True
        m = re.match(r"^(.+?)\s+(?:is|are)\s+(?:the\s+)?(?:opposite|antonym)\s+(?:of|to)\s+(.+)$", s, re.I)
        if m:
            a, b = self._term(tokenize(m.group(1))), self._term(tokenize(m.group(2)))
            reading.lits = [Lit(False, "opp", a, b)]
            return True
        m = re.match(r"^(.+?)\s+and\s+(.+?)\s+are\s+(?:opposites|antonyms)$", s, re.I)
        if m:
            a, b = self._term(tokenize(m.group(1))), self._term(tokenize(m.group(2)))
            reading.lits = [Lit(False, "opp", a, b)]
            return True
        return False

    CONNECTIVES = [["in", "addition"], ["for", "example"], ["in", "fact"], ["also"], ["moreover"], ["furthermore"],
                   ["however"], ["besides"], ["additionally"], ["finally"], ["indeed"], ["thus"]]

    def _strip_connective(self, toks: list[str]) -> list[str]:
        low = [t.lower() for t in toks]
        for c in self.CONNECTIVES:
            n = len(c)
            if low[:n] == c and len(toks) > n + 1 and (toks[n] == "," or n == 1 and False):
                return toks[n + 1:]
        return toks

    # ----------------------------------------------------------------- pronouns
    def _pronouns(self, toks: list[str], reading: Reading) -> list[str]:
        if not toks or toks[0].lower() not in SUBJECT_PRONOUNS:
            return toks
        if not self.resolve_pronouns:
            raise Unsupported("pronouns are not resolved when reading untrusted text")
        if self.last_subject is None:
            raise Unsupported("I do not know who or what '%s' refers to" % toks[0])
        term = self.last_subject
        kind = self.lex.kinds.get(term) or self.lex.new_kinds.get(term) or "count"
        if toks[0].lower() == "they":
            if kind != "count":
                raise Unsupported("'They' does not clearly refer to a group here")
            surface = pluralize_phrase(term)
        elif kind == "proper":
            surface = " ".join(w.capitalize() for w in term.split())
        elif kind == "mass":
            surface = term
        else:
            surface = "the " + term
        reading.notes.append(f"read “{toks[0]}” as “{surface}”")
        return tokenize(surface) + toks[1:]

    # -------------------------------------------------------------------- tense
    def _tense(self, toks: list[str]) -> tuple[list[str], str]:
        low = [t.lower() for t in toks]
        if any(w in UNSUPPORTED_MODALS for w in low):
            raise Unsupported("I only handle statements that are plainly true now or were true (no will/would/must)")
        past = False
        out = list(toks)
        for i, w in enumerate(low):
            if i == 0:
                continue
            if w in {"was", "were"}:
                out[i] = "is" if w == "was" else "are"
                past = True
                break
            if w == "had":
                out[i] = "has" if self._singular_before(low, i) else "have"
                past = True
                break
            if w == "did":
                out[i] = "does" if self._singular_before(low, i) else "do"
                past = True
                break
            if w in {"has", "have"} and i + 1 < len(low):  # perfect: "has explained"
                part = _past_base(low[i + 1], self.lex) or _unknown_past(low[i + 1], self.lex, low[i])
                if part:
                    out[i:i + 2] = [nlu.third_person(part) if self._singular_before(low, i) else part]
                    past = True
                    break
            base = _past_base(w, self.lex) or (
                None if any(low[j] in AUX or self.lex.is_verb(low[j]) for j in range(1, i)) else _unknown_past(w, self.lex, low[i - 1]))
            if base and low[i - 1] not in DET and low[i - 1] not in {"is", "are", "am", "not"}:
                out[i] = nlu.third_person(base) if self._singular_before(low, i) else base
                past = True
                break
        return out, ("past" if past else "")

    @staticmethod
    def _singular_before(low: list[str], i: int) -> bool:
        prev = low[i - 1]
        if prev in {"and"}:
            return False
        return singular(prev) == prev or prev in nlu.INVARIANT and low[0] in DET

    # ------------------------------------------------------------------ hedges
    def _hedges(self, toks: list[str]) -> tuple[list[str], str]:
        low = [t.lower() for t in toks]
        strength = ""
        out: list[str] = []
        i = 0
        while i < len(toks):
            w = low[i]
            if w == "a" and i + 1 < len(low) and low[i + 1] == "few":
                strength = strength or "some"
                i += 2
                continue
            if w in STRENGTH:
                strength = strength or STRENGTH[w]
                i += 1
                continue
            if w in FILLER_ADVERBS:
                i += 1
                continue
            if w in MODAL_SOME:
                strength = strength or "some"
                out.append("can")
                i += 1
                continue
            out.append(toks[i])
            i += 1
        return out, strength

    # -------------------------------------------------------- relative clauses
    def _relative(self, toks: list[str], reading: Reading):
        low = [t.lower() for t in toks]
        rel_idx = next((i for i, w in enumerate(low) if w in RELATIVE and i >= 1), None)
        if rel_idx is None:
            return None
        before, after = toks[:rel_idx], toks[rel_idx + 1:]
        if not after:
            raise Unsupported("a relative clause needs a verb after 'that/which/who'")
        if any(w in RELATIVE for w in low[rel_idx + 1:]):
            raise Unsupported("it has several nested clauses")
        copular = any(w in {"is", "are"} for w in low[:rel_idx])
        if copular:  # "A dog is an animal that barks."  -> dog is an animal, and dog barks
            parsed = nlu.parse_statement(" ".join(before), self.lex)
            if parsed.reason:
                raise Unsupported(parsed.reason)
            first = parsed.lits[0]
            subj = NP(first.a, self.lex.kind_of(first.a))
            if after[0].lower() not in AUX and not self.lex.is_verb(after[0]) and not nlu._guess_verb([first.a, *after], self.lex):
                raise Unsupported("I could not read the verb in the relative clause")
            extra = predicate_lits(subj, after if after[0].lower() in AUX or self.lex.is_verb(after[0]) else after, self.lex)
            return parsed.lits + extra, []
        # "Birds that fly are light."  -> rule: bird(x) & fly(x) => light(x)
        subj_np = make_np(before, self.lex, initial=True)
        if subj_np is None:
            raise Unsupported("I could not read the subject before 'that'")
        main_idx = None
        start = 1
        if low[rel_idx + 1] in {"is", "are"}:
            start = 2
        for j in range(rel_idx + 1 + start, len(toks)):
            w = low[j]
            if w in AUX or (self.lex.is_verb(w) and low[j - 1] not in DET and low[j - 1] not in PREPS):
                main_idx = j
                break
        if main_idx is None:
            raise Unsupported("I could not find the main verb after the relative clause")
        rel_vp, main_vp = toks[rel_idx + 1:main_idx], toks[main_idx:]
        var = NP("?x", "var")
        body = [Lit(False, "isa", "?x", subj_np.term)] + predicate_lits(var, rel_vp, self.lex)
        if any(l.neg for l in body):
            raise Unsupported("the condition inside a relative clause must be positive")
        heads = predicate_lits(var, main_vp, self.lex)
        text = " ".join(toks)
        return [], [Rule(text, h, tuple(body), text) for h in heads]
