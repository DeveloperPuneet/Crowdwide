"""Rule-based English -> logic.

Understands a deliberately small, explicit fragment of English and refuses
(with a reason) everything else, rather than guessing.  The realizer in
``realize.py`` only produces sentences this parser reads back identically.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field

from .logic import Lit, Rule, is_var
from .morph import (ADVERBS, BASE_VERBS, PREPS, lemma, singular, singular_phrase, third_person)

DET = {"a", "an", "the"}
ALL_Q = {"all", "every", "each", "any"}
HEDGES = {"some", "most", "many", "few", "several", "usually", "often", "sometimes", "generally",
          "typically", "probably", "maybe", "perhaps", "might", "may", "could", "would", "should",
          "rarely", "seldom", "almost", "nearly", "likely", "possibly", "will", "must", "shall"}
CLAUSE_WORDS = {"that", "which", "who", "whom", "whose", "because", "although", "while", "unless",
                "since", "when", "whereas", "but", "or", "so"}
PRONOUNS = {"something", "someone", "anything", "anyone", "everything", "everyone", "nothing", "nobody", "somebody", "it", "he", "she", "they", "him", "her", "them", "we", "you", "i", "its", "his", "their", "us", "me"}
VARS = {"X": "?x", "Y": "?y", "Z": "?z", "W": "?w", "U": "?u", "V": "?v"}
MASS = {"water", "iron", "gold", "silver", "copper", "air", "rice", "milk", "sugar", "salt", "oxygen",
        "hydrogen", "nitrogen", "carbon", "wood", "glass", "steel", "bread", "ice", "steam", "fire",
        "electricity", "light", "sound", "music", "gravity", "energy", "love", "knowledge", "snow", "rain"}
INVERSE = {
    "smaller": "bigger", "shorter": "taller", "younger": "older", "slower": "faster",
    "lighter": "heavier", "weaker": "stronger", "colder": "hotter", "poorer": "richer",
    "worse": "better", "lower": "higher", "cheaper": "pricier", "less": "more",
}
SYNONYM = {"larger": "bigger", "greater": "bigger"}
LOCATION = {"in", "inside", "within"}
NOUNISH = {"fish", "water", "paint", "farm", "hunt", "love", "dream", "rest", "play", "work", "drink", "light",
           "walk", "run", "swim", "sound", "watch", "fire", "ring", "rock", "drop", "cook", "dance", "kick", "smell",
           "taste", "touch", "study", "trust", "wish", "answer", "cost", "count", "cover", "cross", "help", "hit",
           "jump", "laugh", "lift", "look", "measure", "need", "pass", "pull", "push", "reach", "rise", "roar",
           "sail", "save", "scratch", "shine", "sign", "snow", "step", "stick", "stop", "talk", "turn", "visit",
           "wait", "wash", "wear", "weigh", "yell", "sleep", "bark", "call", "form", "hold", "keep", "move",
           "open", "place", "point", "show", "spring", "start", "stay", "support", "swing", "tie", "use", "wave"}
ADVERBIAL = [["a", "lot"], ["a", "little"], ["a", "bit"], ["all", "day"], ["all", "night"], ["every", "day"],
             ["at", "night"], ["at", "home"], ["for", "hours"]]
INVARIANT = {"fish", "sheep", "deer", "moose", "aircraft", "species", "series", "salmon", "trout", "swine"}
CONTRACTIONS = [
    (r"\bcan['’]t\b", "can not"), (r"\bcannot\b", "can not"), (r"\bwon['’]t\b", "will not"),
    (r"\bdoesn['’]t\b", "does not"), (r"\bdon['’]t\b", "do not"), (r"\bisn['’]t\b", "is not"),
    (r"\baren['’]t\b", "are not"), (r"\bhasn['’]t\b", "has not"), (r"\bhaven['’]t\b", "have not"),
    (r"\bcouldn['’]t\b", "could not"), (r"n['’]t\b", " not"),
]
TOKEN = re.compile(r"[A-Za-z][A-Za-z'’\-]*|\d+(?:[.,]\d+)*|[^\sA-Za-z\d]")


class Unsupported(Exception):
    def __init__(self, reason: str):
        super().__init__(reason)
        self.reason = reason


@dataclass
class Lexicon:
    kinds: dict[str, str] = field(default_factory=dict)  # term -> count|definite|proper|mass
    verbs: set[str] = field(default_factory=set)
    new_kinds: dict[str, str] = field(default_factory=dict)
    learn_verbs: bool = True
    learned: list[str] = field(default_factory=list)  # verbs discovered from sentence structure

    def is_verb(self, word: str) -> bool:
        w = word.lower()
        return w in BASE_VERBS or lemma(w) in BASE_VERBS or w in self.verbs or lemma(w) in self.verbs

    def note(self, term: str, kind: str) -> None:
        if term and not is_var(term) and term not in self.kinds and term not in self.new_kinds:
            self.new_kinds[term] = kind

    def kind_of(self, term: str) -> str:
        return self.kinds.get(term) or self.new_kinds.get(term) or "count"

    def known_terms(self) -> set[str]:
        return set(self.kinds) | set(self.new_kinds)


@dataclass
class NP:
    term: str
    kind: str
    quant: str | None = None  # "all" | "no" | None
    plural: bool = False


@dataclass
class Parsed:
    lits: list[Lit] = field(default_factory=list)
    rules: list[Rule] = field(default_factory=list)
    reason: str | None = None


@dataclass
class Question:
    kind: str  # check | list | define | count
    alts: list[Lit] = field(default_factory=list)
    patterns: list[Lit] = field(default_factory=list)
    term: str = ""
    why: bool = False
    terms: list[str] = field(default_factory=list)


# --------------------------------------------------------------------- basics
def normalize(text: str) -> str:
    s = " ".join(text.strip().split())
    for pattern, repl in CONTRACTIONS:
        s = re.sub(pattern, repl, s, flags=re.I)
    return s


def tokenize(text: str) -> list[str]:
    return [t.replace("’", "'") for t in TOKEN.findall(text)]


def _split_items(tokens: list[str]) -> list[list[str]]:
    items, cur = [], []
    for t in tokens:
        if t.lower() in {"and", ","}:
            items.append(cur)
            cur = []
        else:
            cur.append(t)
    items.append(cur)
    return [i for i in items]


def make_np(toks: list[str], lex: Lexicon, initial: bool = False, number: str | None = None) -> NP | None:
    if not toks:
        return None
    if len(toks) == 1 and toks[0] in VARS:
        return NP(VARS[toks[0]], "var")
    low = [t.lower() for t in toks]
    det = quant = None
    i = 0
    if low[0] in DET:
        det, i = low[0], 1
    elif low[0] in ALL_Q:
        quant, i = "all", 1
    elif low[0] == "no":
        quant, i = "no", 1
    if i >= len(toks):
        return None
    words, orig = low[i:], toks[i:]
    for w in words:
        if w in PRONOUNS or w in CLAUSE_WORDS or w in HEDGES or w in DET or w in ALL_Q:
            return None
        if not re.fullmatch(r"[a-z][a-z'\-]*|\d[\d.,]*", w):
            return None
    numeric = words[0][0].isdigit()
    last = words[-1]
    plural = (not numeric) and det not in ("a", "an") and singular(last) != last
    if number == "sing" and det is None and quant is None:
        plural = False
    if plural:
        words = words[:-1] + [singular(last)]
    term = " ".join(words)
    if det in ("a", "an") or quant or plural or numeric:
        kind = "count"
    elif det == "the":
        kind = "proper" if orig[0][:1].isupper() else "definite"
    elif term in MASS:
        kind = "mass"
    elif orig[0][:1].isupper():
        kind = "proper"
    else:
        kind = "mass"
    if number == "plur" and det is None and quant is None and not numeric:
        plural, kind = True, "count"
    kind = lex.kinds.get(term) or lex.new_kinds.get(term) or kind
    lex.note(term, kind)
    return NP(term, kind, quant, plural)


# ------------------------------------------------------------------ predicate
def _canon_cmp(word: str, a: str, b: str) -> Lit:
    word = SYNONYM.get(word, word)
    if word in INVERSE:
        return Lit(False, f"cmp:{INVERSE[word]}", b, a)
    return Lit(False, f"cmp:{word}", a, b)


def _is_comparative(item_low: list[str]) -> int | None:
    if "than" not in item_low:
        return None
    return item_low.index("than")


def _complement_lits(subj: NP, item: list[str], lex: Lexicon, neg: bool) -> list[Lit]:
    low = [t.lower() for t in item]
    s = subj.term
    than = _is_comparative(low)
    if than is not None:
        left = low[:than]
        if len(left) == 2 and left[0] in {"more", "less"}:
            word = f"{left[0]} {left[1]}"
            word = "more " + left[1] if left[0] == "more" else "less " + left[1]
        elif len(left) == 1:
            word = left[0]
        else:
            raise Unsupported("I could not read that comparison")
        obj = make_np(item[than + 1:], lex)
        if obj is None:
            raise Unsupported("I could not read what is being compared")
        if word.startswith("less "):
            lit = Lit(False, f"cmp:more {word[5:]}", obj.term, s)
        else:
            lit = _canon_cmp(word, s, obj.term)
        return [lit._replace(neg=neg)]
    if low[:2] in (["made", "of"], ["made", "from"], ["composed", "of"], ["made", "up"]) and len(low) > 2:
        cut = 3 if low[:2] == ["made", "up"] and low[2] == "of" else 2
        obj = make_np(item[cut:], lex)
        if obj is None:
            raise Unsupported("I could not read what it is made of")
        return [Lit(neg, "made_of", s, obj.term)]
    if low[:2] == ["part", "of"]:
        obj = make_np(item[2:], lex)
        if obj is None:
            raise Unsupported("I could not read the whole in 'part of'")
        return [Lit(neg, "part_of", s, obj.term)]
    if low[0] in {"located", "found", "situated"} and len(low) > 2 and low[1] in LOCATION:
        item, low = item[1:], low[1:]
    if low[0] in LOCATION:
        obj = make_np(item[1:], lex)
        if obj is None:
            raise Unsupported("I could not read the place")
        return [Lit(neg, "in", s, obj.term)]
    if low[0] in PREPS and low[0] != "of":
        obj = make_np(item[1:], lex)
        if obj is None:
            raise Unsupported("I could not read the object of the preposition")
        return [Lit(neg, f"is_{low[0]}", s, obj.term)]
    if low[0] == "the" and "of" in low[2:]:
        k = low.index("of")
        if 2 <= k <= 3:
            role = "_".join(low[1:k])
            obj = make_np(item[k + 1:], lex)
            if obj is None:
                raise Unsupported("I could not read the owner in '... of ...'")
            return [Lit(neg, f"{role}_of", s, obj.term)]
    if low[0] in DET:
        obj = make_np(item, lex)
        if obj is None:
            raise Unsupported("I could not read that noun phrase")
        return [_isa(subj, obj, neg)]
    if any(w in CLAUSE_WORDS or w in HEDGES for w in low):
        raise Unsupported("that sentence has a clause or hedge I cannot treat as logic")
    if subj.plural or subj.quant or subj.kind == "count":
        if len(low) == 1 and (singular(low[0]) != low[0] or low[0] in INVARIANT):
            obj = make_np(item, lex)
            if obj:
                return [_isa(subj, obj, neg)]
    term = " ".join(low)
    return [Lit(neg, "prop", s, term)]


def _isa(subj: NP, obj: NP, neg: bool) -> Lit:
    if neg and subj.kind in ("count", "definite") and obj.kind != "proper":
        return Lit(False, "disj", subj.term, obj.term)
    return Lit(neg, "isa", subj.term, obj.term)


def _verb_clause(subj: NP, base: str, rem: list[str], lex: Lexicon, neg: bool) -> list[Lit]:
    s = subj.term
    if not rem:
        return [Lit(neg, "does", s, base)]
    items = _split_items(rem)
    if items[0] == [] and all(it and lex.is_verb(it[0]) for it in items[1:]):
        out = [Lit(neg, "does", s, base)]
        for it in items[1:]:
            out.append(Lit(neg, "does", s, " ".join(t.lower() for t in it)))
        return out
    if len(rem) == 1 and (rem[0].lower() in ADVERBS or rem[0].lower().endswith("ly")):
        return [Lit(neg, "does", s, f"{base} {rem[0].lower()}")]
    if [t.lower() for t in rem] in ADVERBIAL:
        return [Lit(neg, "does", s, f"{base} {' '.join(t.lower() for t in rem)}")]
    pred = f"rel:{base}"
    if rem[0].lower() in PREPS:
        pred = f"rel:{base}_{rem[0].lower()}"
        items = _split_items(rem[1:])
    out = []
    for n, it in enumerate(items):
        single_noun = len(it) == 1 and it[0].lower() in NOUNISH
        if n > 0 and it and lex.is_verb(it[0]) and not (it[0].lower() in lex.known_terms()) and not single_noun:
            # coordinated verb phrase: "chase cats and bark loudly"
            base2 = lemma(it[0].lower()) if it[0].lower() not in BASE_VERBS else it[0].lower()
            out.extend(_verb_clause(subj, base2, it[1:], lex, neg))
            continue
        obj = make_np(it, lex)
        if obj is None:
            raise Unsupported("I could not read the object of that verb")
        out.append(Lit(neg, pred, s, obj.term))
    return out


def predicate_lits(subj: NP, toks: list[str], lex: Lexicon) -> list[Lit]:
    """toks start at the verb marker (is/are/can/do/has/verb)."""
    low = [t.lower() for t in toks]
    head = low[0]
    neg = subj.quant == "no"
    i = 1
    if head in {"is", "are", "am"}:
        if i < len(low) and low[i] in {"not", "never"}:
            neg, i = (not neg), i + 1
        out: list[Lit] = []
        for item in _split_items(toks[i:]):
            if not item:
                continue
            out.extend(_complement_lits(subj, item, lex, neg))
        if not out:
            raise Unsupported("nothing follows 'is'")
        return out
    if head == "can":
        if i < len(low) and low[i] == "not":
            neg, i = (not neg), i + 1
        out = []
        for item in _split_items(toks[i:]):
            if not item:
                continue
            if not lex.is_verb(item[0]):
                w0 = item[0].lower()
                # a word right after "can" is a verb by grammar: learn it
                if not (lex.learn_verbs and w0.isalpha() and len(w0) > 2 and w0 not in CLOSED
                        and w0 not in lex.known_terms()):
                    raise Unsupported(f"I do not know the verb '{item[0]}'")
                lex.verbs.add(w0)
                lex.learned.append(w0)
            out.append(Lit(neg, "can", subj.term, " ".join(t.lower() for t in item)))
        if not out:
            raise Unsupported("nothing follows 'can'")
        return out
    if head in {"do", "does"}:
        if i < len(low) and low[i] == "not":
            neg, i = (not neg), i + 1
        if i >= len(low):
            raise Unsupported("nothing follows 'does'")
        return _negated(subj, toks[i:], lex, neg)
    if head in {"has", "have"}:
        if i < len(low) and low[i] == "not":
            neg, i = (not neg), i + 1
        rest = toks[i:]
        if rest and rest[0].lower() == "no":
            neg, rest = (not neg), rest[1:]
        out = []
        for item in _split_items(rest):
            if not item:
                continue
            obj = make_np(item, lex)
            if obj is None:
                raise Unsupported("I could not read what is possessed")
            out.append(Lit(neg, "has", subj.term, obj.term))
        if not out:
            raise Unsupported("nothing follows 'has'")
        return out
    if lex.is_verb(head):
        return _verb_clause(subj, lemma(head) if head not in BASE_VERBS else head, toks[1:], lex, neg)
    raise Unsupported(f"I do not know how to read the verb '{toks[0]}'")


def _negated(subj: NP, toks: list[str], lex: Lexicon, neg: bool) -> list[Lit]:
    head = toks[0].lower()
    if head in {"have", "has"}:
        lits = predicate_lits(subj, toks, lex)
    elif lex.is_verb(head):
        lits = predicate_lits(subj, toks, lex)
    else:
        raise Unsupported(f"I do not know how to read the verb '{toks[0]}'")
    if neg and subj.quant != "no":
        lits = [l._replace(neg=not l.neg) for l in lits]
    return lits


# ------------------------------------------------------------------ statement
FORMAL = re.compile(r"^(not\s+)?([A-Za-z_][\w:]*)\(\s*([^,()]+?)\s*,\s*([^,()]+?)\s*\)$")


CLOSED = (DET | ALL_Q | PREPS | PRONOUNS | CLAUSE_WORDS | HEDGES
          | {"and", "not", "no", "very", "also", "too", "more", "less", "than", "is", "are", "am", "can",
             "do", "does", "has", "have", "was", "were", "then", "if", "as", "just", "only", "even", "all"})


def _guess_verb(toks: list[str], lex: Lexicon) -> int | None:
    """Find an unknown verb from English subject-verb agreement.

    singular subject + word ending in -s  ("The moon revolves ...")
    plural subject   + bare word          ("Cats chase mice")
    Words already known as nouns are never taken for verbs.
    """
    if not lex.learn_verbs:
        return None
    low = [t.lower() for t in toks]
    known = lex.known_terms()
    for i in range(1, len(toks)):
        w, prev = low[i], low[i - 1]
        if w in CLOSED or not w.isalpha() or len(w) < 3 or w.endswith("ly"):
            continue
        if prev in DET or prev in ALL_Q or prev in {"no", "and", ","} or (prev in CLOSED and prev not in PREPS):
            continue
        if prev in PREPS or not prev.isalpha():
            continue
        if (w in known or singular(w) in known) and w not in lex.verbs:
            continue
        third = w.endswith("s") and not w.endswith(("ss", "us", "is"))
        prev_plural = singular(prev) != prev or prev in INVARIANT
        if third and not prev_plural:
            base = lemma(w)
        elif not third and prev_plural:
            base = w
        else:
            continue
        lex.verbs.add(base)
        lex.learned.append(base)
        return i
    return None


def _find_marker(toks: list[str], lex: Lexicon) -> int | None:
    for i in range(1, len(toks)):
        w = toks[i].lower()
        if w in {"is", "are", "am", "can", "do", "does", "has", "have"}:
            return i
        if lex.is_verb(w):
            prev = toks[i - 1].lower()
            if prev in DET or prev in ALL_Q or prev == "no":
                continue  # a noun after a determiner, e.g. "No fish ..."
            return i
        if w in {"was", "were", "had", "did", "will", "would", "should", "could", "may", "might", "must", "shall"}:
            raise Unsupported("I only handle present-tense statements")
    return _guess_verb(toks, lex)


def _number_hint(word: str, lex: Lexicon) -> str | None:
    w = word.lower()
    if w in {"is", "has", "does", "am"}:
        return "sing"
    if w in {"are", "have", "do"}:
        return "plur"
    if lex.is_verb(w):
        return "sing" if (lemma(w) != w and w not in BASE_VERBS) else "plur"
    return None


def _clause(toks: list[str], lex: Lexicon) -> list[Lit]:
    low = [t.lower() for t in toks]
    if not toks:
        raise Unsupported("empty sentence")
    if any(w in HEDGES for w in low):
        raise Unsupported("it is hedged (some/most/usually/may...), so it is not a strict logical statement")
    if any(w in CLAUSE_WORDS for w in low):
        raise Unsupported("it contains a clause (that/which/but/or/because...) that I cannot treat as logic")
    marker = _find_marker(toks, lex)
    if marker is None:
        raise Unsupported("I could not find a verb I understand")
    subj_toks = toks[:marker]
    subjects = []
    hint = _number_hint(toks[marker], lex) if len(_split_items(subj_toks)) == 1 else None
    for part in _split_items(subj_toks):
        np_ = make_np(part, lex, initial=True, number=hint)
        if np_ is None:
            raise Unsupported("I could not read the subject (statements about I/you/we are about the speaker, not general knowledge; complex phrases are not supported)")
        subjects.append(np_)
    out: list[Lit] = []
    for subj in subjects:
        out.extend(predicate_lits(subj, toks[marker:], lex))
    return out


def parse_formal(s: str) -> list[Lit] | None:
    m = FORMAL.match(s.strip().rstrip("."))
    if not m:
        return None
    neg, pred, a, b = m.groups()
    return [Lit(bool(neg), pred, a.strip().lower(), b.strip().lower())]


def parse_formal_rule(s: str) -> Rule | None:
    if "=>" not in s:
        return None
    body_text, head_text = s.split("=>", 1)
    atoms = lambda t: [parse_formal(p.strip()) for p in re.split(r"\s*(?:&|\band\b)\s*", t.strip())]
    body, head = atoms(body_text), atoms(head_text)
    if any(x is None for x in body + head) or len(head) != 1:
        raise Unsupported("rules look like: parent_of(?x,?y) & parent_of(?y,?z) => grandparent_of(?x,?z)")
    return Rule(s.strip(), head[0][0], tuple(b[0] for b in body), s.strip())


def parse_statement(text: str, lex: Lexicon) -> Parsed:
    s = normalize(text).rstrip(".! ")
    if not s:
        return Parsed(reason="empty")
    try:
        if "=>" in s:
            rule = parse_formal_rule(s)
            return Parsed(rules=[rule])
        formal = parse_formal(s)
        if formal:
            return Parsed(lits=formal)
        toks = tokenize(s)
        if toks[0].lower() == "if":
            return _conditional(toks, lex, s)
        return Parsed(lits=_clause(toks, lex))
    except Unsupported as exc:
        return Parsed(reason=exc.reason)
    except ValueError as exc:
        return Parsed(reason=str(exc))


def _conditional(toks: list[str], lex: Lexicon, original: str = "") -> Parsed:
    low = [t.lower() for t in toks]
    if "then" in low:
        k = low.index("then")
        cond, concl = toks[1:k], toks[k + 1:]
    elif "," in toks:
        k = toks.index(",")
        cond, concl = toks[1:k], toks[k + 1:]
    else:
        raise Unsupported("a rule needs 'then' (If ... then ...)")
    while cond and cond[-1] == ",":
        cond = cond[:-1]
    body: list[Lit] = []
    clause: list[str] = []
    for t in cond + ["and"]:
        if t.lower() == "and":
            # only split between clauses, not inside noun lists
            if clause and any(w.lower() in {"is", "are", "can", "has", "have", "do", "does"} or lex.is_verb(w) for w in clause[1:]):
                body.extend(_clause(clause, lex))
                clause = []
                continue
        clause.append(t)
    if clause and clause[-1].lower() == "and":
        clause = clause[:-1]
    if clause:
        body.extend(_clause(clause, lex))
    heads = _clause(concl, lex)
    if any(l.neg for l in body):
        raise Unsupported("conditions of a rule must be positive statements")
    variables = {t for l in body + heads for t in (l.a, l.b) if is_var(t)}
    if not variables:
        raise Unsupported("a rule must use variables such as X and Y (If X is a bird then X can fly)")
    label = original or " ".join(toks)
    rules = [Rule(label, h, tuple(body), label) for h in heads]
    return Parsed(rules=rules)


# ------------------------------------------------------------------- question
LEAD_INS = [
    r"^please\s+", r"^can you tell me\s+", r"^could you tell me\s+", r"^tell me\s+(?=(?:what|who|where|which|how|if|whether|is|are|can|do|does)\b)",
    r"^do you know\s+(?:if\s+|whether\s+)?", r"^i wonder\s+(?:if\s+|whether\s+)?", r"^is it true that\s+", r"^is it correct that\s+",
]


def _subject_span(rest: list[str], lex: Lexicon, aux: str) -> int:
    """Return the number of tokens in the subject of an inverted question."""
    low = [t.lower() for t in rest]
    if not rest:
        return 0
    known = lex.known_terms()
    best = 0
    for end in range(len(rest), 0, -1):
        words = low[:end]
        if words and words[0] in DET | ALL_Q:
            words = words[1:]
        if words and singular_phrase(" ".join(words)) in known:
            best = end
            break
    if best:
        return best
    if aux in {"is", "are"}:
        if low[0] in DET | ALL_Q:
            for k in range(1, len(rest)):
                if low[k] in DET or low[k] in PREPS or low[k] in {"than", "not", "part"}:
                    return k
            return max(1, len(rest) - 1)
        end = 1
        while end < len(rest) and rest[end][:1].isupper() and rest[end - 1][:1].isupper():
            end += 1
        return end
    for k in range(1, len(rest)):
        if lex.is_verb(low[k]) or low[k] in {"have", "has"}:
            return k
    return max(1, len(rest) - 1)


def _alts(lit: Lit) -> list[Lit]:
    if lit.pred == "isa":
        return [lit, Lit(lit.neg, "prop", lit.a, lit.b)]
    if lit.pred == "prop":
        return [lit, Lit(lit.neg, "isa", lit.a, lit.b)]
    return [lit]


def parse_question(text: str, lex: Lexicon) -> Question | None:
    s = normalize(text).strip().rstrip("?!. ")
    for pattern in LEAD_INS:
        s = re.sub(pattern, "", s, flags=re.I)
    toks = tokenize(s)
    if not toks:
        return None
    low = [t.lower() for t in toks]
    first = low[0]
    try:
        return _question(toks, low, first, lex)
    except Unsupported as exc:
        raise


def _terms_of(lits: list[Lit]) -> list[str]:
    seen: list[str] = []
    for l in lits:
        candidates = (l.a,) if l.pred in {"can", "does"} else (l.a, l.b)
        for t in candidates:
            if not is_var(t) and t not in seen:
                seen.append(t)
    return seen


def _check_from_statement(sent: list[str], lex: Lexicon, why=False) -> Question:
    lits = _clause(sent, lex)
    if len(lits) != 1:
        raise Unsupported("please ask about one thing at a time")
    lit = lits[0]
    return Question("check", alts=_alts(lit), why=why, terms=_terms_of(lits))


def _question(toks, low, first, lex) -> Question | None:
    if first == "why":
        inner = _question(toks[1:], low[1:], low[1], lex) if len(toks) > 1 else None
        if inner and inner.kind == "check":
            inner.why = True
            return inner
        raise Unsupported("I can explain 'Why is X a Y?' style questions")
    if first in {"is", "are", "can", "do", "does"}:
        rest = toks[1:]
        n = _subject_span(rest, lex, first)
        if n <= 0 or n >= len(rest):
            raise Unsupported("I could not split that question into subject and predicate")
        subj, pred = rest[:n], rest[n:]
        if first in {"is", "are"}:
            sent = subj + [first] + pred
        elif first == "can":
            sent = subj + ["can"] + pred
        elif first == "does":
            sent = subj + [third_person(pred[0].lower()) if pred[0].lower() not in {"not"} else pred[0]] + pred[1:]
        else:
            sent = subj + pred
        return _check_from_statement(sent, lex)
    if low[:3] == ["what", "does"] and low[-1] == "mean" and len(toks) > 3:
        np_ = make_np(toks[3:-1], lex)
        if np_ is None:
            raise Unsupported("I could not read the word to define")
        return Question("define", term=np_.term, terms=[np_.term])
    if low[:4] in (["what", "is", "the", "meaning"], ["what", "is", "meaning"]) and "of" in low:
        np_ = make_np(toks[low.index("of") + 1:], lex)
        if np_ is None:
            raise Unsupported("I could not read the word to define")
        return Question("define", term=np_.term, terms=[np_.term])
    if first in {"define", "describe", "explain"} or low[:2] == ["tell", "about"] or low[:3] == ["tell", "me", "about"]:
        skip = 3 if low[:3] == ["tell", "me", "about"] else (2 if low[:2] == ["tell", "about"] else 1)
        np_ = make_np(toks[skip:], lex)
        if np_ is None:
            raise Unsupported("I could not read what to describe")
        return Question("define", term=np_.term, terms=[np_.term])
    if first in {"name", "list"}:
        rest = toks[1:]
        if rest and rest[0].lower() in {"all", "some", "the"}:
            rest = rest[1:]
        np_ = make_np(rest, lex)
        if np_ is None:
            raise Unsupported("I could not read what to list")
        return Question("list", patterns=[Lit(False, "isa", "?x", np_.term)], terms=[np_.term])
    if first == "where" and len(toks) >= 3 and low[1] in {"is", "are"}:
        np_ = make_np(toks[2:], lex)
        if np_ is None:
            raise Unsupported("I could not read what to locate")
        return Question("list", patterns=[Lit(False, "in", np_.term, "?x")], terms=[np_.term])
    if first == "how" and len(low) > 2 and low[1] == "many":
        inner = _which(toks[2:], low[2:], lex)
        inner.kind = "count"
        return inner
    if first in {"which"}:
        return _which(toks[1:], low[1:], lex)
    if first in {"what", "who"} and len(toks) > 1:
        return _what(toks, low, lex)
    return None


def _which(toks, low, lex) -> Question:
    # NP then a predicate; NP ends at first verb marker
    marker = None
    for i in range(1, len(toks)):
        if low[i] in {"is", "are", "can", "do", "does", "has", "have"} or lex.is_verb(low[i]):
            marker = i
            break
    if marker is None:
        np_ = make_np(toks, lex)
        if np_ is None:
            raise Unsupported("I could not read that")
        return Question("list", patterns=[Lit(False, "isa", "?x", np_.term)], terms=[np_.term])
    cls = make_np(toks[:marker], lex)
    if cls is None:
        raise Unsupported("I could not read the category in that question")
    if low[marker:] == ["are", "there"] or low[marker:] == ["is", "there"]:
        return Question("list", patterns=[Lit(False, "isa", "?x", cls.term)], terms=[cls.term])
    var = NP("?x", "var")
    lits = predicate_lits(var, toks[marker:], lex)
    patterns = [Lit(False, "isa", "?x", cls.term)] + [l for l in lits]
    return Question("list", patterns=patterns, terms=[cls.term] + [t for l in lits for t in (l.b,) if not is_var(t)])


def _what(toks, low, lex) -> Question | None:
    rest, rl = toks[1:], low[1:]
    if rl[0] in {"is", "are"}:
        tail, tl = rest[1:], rl[1:]
        if not tail:
            return None
        var = NP("?x", "var")
        # what is in/part of NP; what is bigger than NP
        if tl[0] in LOCATION or tl[:2] == ["part", "of"] or "than" in tl:
            lits = _complement_lits(var, tail, lex, False)
            return Question("list", patterns=lits, terms=[t for l in lits for t in (l.a, l.b) if not is_var(t)])
        # what is the R of NP
        if tl[0] == "the" and "of" in tl[2:]:
            lits = _complement_lits(var, tail, lex, False)
            return Question("list", patterns=lits, terms=[t for l in lits for t in (l.a, l.b) if not is_var(t)])
        if tl[0] == "the" and rl[0] == "are" and singular(tl[-1]) != tl[-1]:
            np_ = make_np(tail, lex)
            if np_:
                return Question("list", patterns=[Lit(False, "isa", "?x", np_.term)], terms=[np_.term])
        np_ = make_np(tail, lex)
        if np_ is None:
            raise Unsupported("I could not read what to define")
        return Question("define", term=np_.term, terms=[np_.term])
    var = NP("?x", "var")
    if rl[0] == "can":
        if rl[-1] == "do" and len(rl) > 2:
            np_ = make_np(rest[1:-1], lex)
            if np_ is None:
                raise Unsupported("I could not read the subject")
            return Question("list", patterns=[Lit(False, "can", np_.term, "?x")], terms=[np_.term])
        lits = predicate_lits(var, rest, lex)
        return Question("list", patterns=lits, terms=[l.b for l in lits])
    if rl[0] in {"do", "does"}:
        # what does NP have/eat/do
        k = None
        for i in range(1, len(rest)):
            if rl[i] in {"have", "has"} or lex.is_verb(rl[i]):
                k = i
                break
        if k is None:
            raise Unsupported("I could not find the verb in that question")
        np_ = make_np(rest[1:k], lex)
        if np_ is None:
            raise Unsupported("I could not read the subject")
        verb = rl[k]
        if verb in {"have", "has"}:
            return Question("list", patterns=[Lit(False, "has", np_.term, "?x")], terms=[np_.term])
        base = lemma(verb) if verb not in BASE_VERBS else verb
        if base == "do" and k == len(rest) - 1:
            return Question("list", patterns=[Lit(False, "does", np_.term, "?x")], terms=[np_.term])
        extra = rest[k + 1:]
        if extra and extra[0].lower() in PREPS:
            return Question("list", patterns=[Lit(False, f"rel:{base}_{extra[0].lower()}", np_.term, "?x")], terms=[np_.term])
        if extra:
            raise Unsupported("ask 'What does X eat?' without extra words")
        return Question("list", patterns=[Lit(False, f"rel:{base}", np_.term, "?x")], terms=[np_.term])
    if rl[0] in {"has", "have"} or lex.is_verb(rl[0]):
        lits = predicate_lits(var, rest, lex)
        return Question("list", patterns=lits, terms=[t for l in lits for t in (l.b,) if not is_var(t)])
    return None
