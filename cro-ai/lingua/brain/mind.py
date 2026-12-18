"""The Mind: Lingua (language) + Brain (logic) behaving like one assistant.

* ``tell`` parses English into facts/rules and refuses anything that contradicts
  what is already known.
* ``ask`` answers from proofs only (yes / no / unknown), computes math exactly,
  and when it does not know, searches the learned corpus and Wikipedia for facts,
  re-reasons, and labels anything it could not prove as merely *reported*.
* Wording is produced by ``realize`` (Lingua-ranked, parser-verified).
"""
from __future__ import annotations

import hashlib
import json
import re
from dataclasses import dataclass, field
from pathlib import Path

from ..text import sentences as split_sentences
from . import calc
from .logic import Deriv, Engine, Lit, Rule, is_var
from .nlu import Lexicon, Parsed, Question, Unsupported, parse_question, parse_statement
from .reader import Reader
from .express import Expresser
from .realize import FluencyScorer, formal, realize
from .search import LocalSearch, WebSearch, keywords

SCHEMA = """
CREATE TABLE IF NOT EXISTS brain_facts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    neg INTEGER NOT NULL, pred TEXT NOT NULL, a TEXT NOT NULL, b TEXT NOT NULL,
    source TEXT NOT NULL, trust INTEGER NOT NULL, text TEXT NOT NULL DEFAULT '',
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(neg, pred, a, b)
);
CREATE TABLE IF NOT EXISTS brain_rules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    spec TEXT NOT NULL UNIQUE, source TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS brain_terms (term TEXT PRIMARY KEY, kind TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS brain_verbs (word TEXT PRIMARY KEY);
"""

QUESTION_WORDS = {"what", "who", "whom", "which", "where", "when", "why", "how", "is", "are", "can", "could",
                  "do", "does", "did", "will", "would", "should", "tell", "define", "describe", "explain", "name", "list"}
HOW = {
    "fact": None,
    "inheritance": "members of a class inherit what is true of the class",
    "doing implies being able": "whatever something does, it can do",
    "being unable implies not doing": "whatever something cannot do, it does not do",
    "disjointness is symmetric": "if no A is a B then no B is an A",
    "disjoint classes are distinct": "disjoint classes are not the same",
    "members of disjoint classes": "a member of one class cannot be a member of a class disjoint from it",
}


def _rank_pred(pred: str) -> int:
    from .express import _rank
    return _rank(pred)


@dataclass
class Answer:
    status: str  # yes | no | unknown | list | define | math | conflict | reported | told | error
    text: str
    reasoning: list[str] = field(default_factory=list)
    confidence: str = "proven"  # proven | computed | reported | unknown
    basis: str = ""
    sources: list[str] = field(default_factory=list)
    reported: list[dict] = field(default_factory=list)
    items: list[str] = field(default_factory=list)
    learned: list[str] = field(default_factory=list)

    def render(self, with_reasoning: bool = True) -> str:
        parts = [self.text]
        if with_reasoning and self.reasoning:
            steps = [l for l in self.reasoning if not l.startswith("Exception:")]
            notes = [l for l in self.reasoning if l.startswith("Exception:")]
            if steps:
                parts.append("Because:\n" + "\n".join(f"  {i}. {line}" for i, line in enumerate(steps, 1)))
            parts.extend(notes)
        if self.learned:
            parts.append("(Looked up and added: " + "; ".join(self.learned[:4]) + ")")
        if self.reported:
            parts.append("Reported by sources (not logically verified):\n" + "\n".join(
                f"  - {r['text']}  [{r['source']}]" for r in self.reported))
        if self.basis:
            parts.append(f"[{self.confidence}: {self.basis}]")
        return "\n".join(parts)

    def to_dict(self) -> dict:
        return {k: getattr(self, k) for k in (
            "status", "text", "reasoning", "confidence", "basis", "sources", "reported", "items", "learned")}


@dataclass
class TellResult:
    accepted: list[str] = field(default_factory=list)
    already: list[str] = field(default_factory=list)
    rejected: list[str] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)
    skipped: list[str] = field(default_factory=list)

    def render(self) -> str:
        lines = []
        if self.accepted:
            lines.append("Got it: " + " ".join(self.accepted))
        if self.already:
            lines.append("I already knew: " + " ".join(self.already))
        for r in self.rejected:
            lines.append("Not added — " + r)
        for n in self.notes:
            lines.append("Note: " + n)
        for s in self.skipped:
            lines.append("Could not use as a fact — " + s)
        return "\n".join(lines) or "Nothing to learn from that."

    def to_dict(self) -> dict:
        return self.__dict__.copy()


class Mind:
    def __init__(self, con, *, learner=None, web: bool = False, fetcher=None, research: bool = True,
                 learn_language: bool = True, variety: bool = False, seed: int | None = None):
        self.con = con
        self.learner = learner
        self.research_enabled = research
        self.learn_language = learn_language
        con.executescript(SCHEMA)
        self.engine = Engine()
        self.lex = Lexicon()
        self.reader = Reader(self.lex)
        self.variety = variety
        self.local = LocalSearch(con)
        self.web = WebSearch(fetcher) if web else None
        self.scorer = FluencyScorer(con)
        self.expresser = Expresser(self)
        self._rng = __import__("random").Random(seed)
        self._load()

    # ------------------------------------------------------------ persistence
    def _load(self) -> None:
        for row in self.con.execute("SELECT term, kind FROM brain_terms"):
            self.lex.kinds[row[0]] = row[1]
        for row in self.con.execute("SELECT word FROM brain_verbs"):
            self.lex.verbs.add(row[0])
        for r in self.con.execute("SELECT neg, pred, a, b, source, trust, text FROM brain_facts ORDER BY id"):
            self.engine.assert_fact(Lit(bool(r[0]), r[1], r[2], r[3]), r[4], r[5], r[6])
        for r in self.con.execute("SELECT spec FROM brain_rules ORDER BY id"):
            spec = json.loads(r[0])
            self.engine.add_rule(self._rule_from_spec(spec))

    @staticmethod
    def _rule_spec(rule: Rule) -> str:
        return json.dumps({"name": rule.name, "text": rule.text, "head": list(rule.head),
                           "body": [list(b) for b in rule.body]})

    @staticmethod
    def _rule_from_spec(spec: dict) -> Rule:
        return Rule(spec["name"], Lit(*spec["head"]), tuple(Lit(*b) for b in spec["body"]), spec.get("text", ""))

    def _save_verbs(self) -> None:
        from .morph import BASE_VERBS
        learned = [(w,) for w in self.lex.verbs if w not in BASE_VERBS]
        if learned:
            self.con.executemany("INSERT OR IGNORE INTO brain_verbs(word) VALUES(?)", learned)

    def _save_kinds(self) -> None:
        self._save_verbs()
        if self.lex.new_kinds:
            self.con.executemany("INSERT OR IGNORE INTO brain_terms(term, kind) VALUES(?,?)",
                                 list(self.lex.new_kinds.items()))
            self.lex.kinds.update(self.lex.new_kinds)
            self.lex.new_kinds.clear()
            self.con.commit()

    def _persist_fact(self, lit: Lit, source: str, trust: int, text: str) -> None:
        self.con.execute(
            "INSERT OR IGNORE INTO brain_facts(neg,pred,a,b,source,trust,text) VALUES(?,?,?,?,?,?,?)",
            (int(lit.neg), lit.pred, lit.a, lit.b, source, trust, text))

    # ---------------------------------------------------------------- wording
    def say(self, lit: Lit) -> str:
        equivalents = ()
        if lit.neg and lit.pred == "isa":
            disj = Lit(False, "disj", lit.a, lit.b)
            if self.engine.lookup(disj) is not None:
                equivalents = (disj,)
        return realize(lit, self.lex, self.scorer, equivalents)

    def show(self, term: str) -> str:
        if self.lex.kinds.get(term) == "proper":
            return " ".join(w[:1].upper() + w[1:] for w in term.split(" "))
        return term

    def _origin(self, deriv: Deriv) -> str:
        if deriv.source == "told":
            return "you told me"
        if deriv.source == "starter":
            return "starter knowledge"
        return f"from {deriv.source}"

    def _proof_lines(self, lit: Lit) -> list[str]:
        lines = []
        for d in self.engine.proof(lit):
            sentence = self.say(d.lit)
            if d.rule == "fact":
                lines.append(f"{sentence} ({self._origin(d)})")
            else:
                how = HOW.get(d.rule) or d.rule
                lines.append(f"{sentence} (so, since {how})")
        return lines

    def _basis(self, lit: Lit) -> tuple[str, list[str]]:
        leaves = [d for d in self.engine.proof(lit) if d.rule == "fact"]
        sources = sorted({d.source for d in leaves})
        if all(d.trust >= 3 for d in leaves):
            return "derived only from facts you told me or starter knowledge", sources
        return "includes facts extracted from retrieved text, which may be wrong", sources

    # ------------------------------------------------------------------- tell
    def _ties(self) -> set[Lit]:
        self.engine.saturate()
        return {t[0] for t in self.engine.ties} | set(self.engine.cycles)

    def _try_add(self, lit: Lit, source: str, trust: int, text: str, result: TellResult | None) -> bool:
        if lit in self.engine.base:
            if result is not None:
                result.already.append(self.say(lit))
            return False
        before = self._ties()
        self.engine.assert_fact(lit, source, trust, text)
        new = self._ties() - before
        STRICT = {"isa", "part_of", "in", "disj"}
        defeated = [w for l, w in self.engine.overridden if l == lit and (lit.pred in STRICT or lit.pred.startswith("cmp:"))]
        if new or defeated:
            if defeated and not new:
                new = {defeated[0].negated()}
            if result is not None:
                bad = sorted(new, key=lambda l: (l in self.engine.cycles, l.pred))[0]
                why = self._conflict_explanation(bad if not defeated else defeated[0])
                result.rejected.append(f"“{text or self.say(lit)}” contradicts what I know. {why}")
            self.engine.retract_fact(lit)
            self.engine.saturate()
            return False
        self._persist_fact(lit, source, trust, text)
        if result is not None:
            result.accepted.append(self.say(lit))
            self._exception_notes(lit, result)
        return True

    def _conflict_explanation(self, lit: Lit) -> str:
        if lit.pred.startswith("cmp:") and lit.a == lit.b:
            return f"It would make {lit.a} {lit.pred[4:]} than itself."
        pos, neg = lit.positive(), lit.positive().negated()
        up = " ".join(self._proof_lines(pos)[-2:]) if self.engine.lookup(pos) else ""
        down = " ".join(self._proof_lines(neg)[-2:]) if self.engine.lookup(neg) else ""
        return f"It conflicts with: {down or up}".strip()

    def _exception_notes(self, lit: Lit, result: TellResult) -> None:
        for loser, winner in self.engine.overridden:
            if winner == lit:
                result.notes.append(f"this is more specific than, and overrides, “{self.say(loser)}” for this case.")
            elif loser == lit:
                result.notes.append(f"a more specific fact (“{self.say(winner)}”) overrides this one for its case.")

    def tell(self, text: str, source: str = "told", trust: int = 3) -> TellResult:
        result = TellResult()
        self.reader.resolve_pronouns = True
        self.reader.last_subject = None
        for reading in self.reader.read_text(text):
            sentence = reading.sentence
            if reading.reason:
                result.skipped.append(f"“{sentence}”: {reading.reason}.")
                continue
            result.notes.extend(reading.notes)
            for rule in reading.rules:
                before = self._ties()
                self.engine.add_rule(rule)
                if self._ties() - before:
                    self.engine.remove_rule(rule)
                    self.engine.saturate()
                    result.rejected.append(f"the rule “{sentence}” would create a contradiction.")
                    continue
                self.con.execute("INSERT OR IGNORE INTO brain_rules(spec, source) VALUES(?,?)",
                                 (self._rule_spec(rule), source))
                result.accepted.append(f"Rule: {rule.text or rule.name}.")
            for lit in reading.lits:
                self._try_add(lit, source, trust, sentence, result)
            if self.learner is not None and self.learn_language and reading.lits:
                try:
                    self.learner.learn_text(sentence, source="brain:" + hashlib.sha1(sentence.encode()).hexdigest()[:10])
                except Exception:
                    pass
        self._save_kinds()
        self.con.commit()
        return result

    def forget(self, text: str) -> str:
        self.reader.resolve_pronouns = False
        reading = self.reader.read(text.strip())
        if reading.reason or not reading.lits:
            return f"I could not read that as a fact to forget ({reading.reason or 'nothing found'})."
        removed = []
        for lit in reading.lits:
            if self.engine.retract_fact(lit):
                self.con.execute("DELETE FROM brain_facts WHERE neg=? AND pred=? AND a=? AND b=?",
                                 (int(lit.neg), lit.pred, lit.a, lit.b))
                removed.append(self.say(lit))
        self.con.commit()
        return ("Forgot: " + " ".join(removed)) if removed else "I did not have that as an asserted fact."

    # ----------------------------------------------------------------- ingest
    def ingest_text(self, text: str, source: str, trust: int = 1, limit: int | None = None) -> dict:
        stats = {"sentences": 0, "added": 0, "skipped": 0, "dropped_conflicts": 0}
        added: list[Lit] = []
        self.reader.resolve_pronouns = False
        self.reader.last_subject = None
        for sentence in split_sentences(text):
            stats["sentences"] += 1
            if limit and stats["sentences"] > limit:
                break
            parsed = self.reader.read(sentence)
            if parsed.reason or not parsed.lits:
                stats["skipped"] += 1
                continue
            for lit in parsed.lits:
                if self.engine.assert_fact(lit, source, trust, sentence):
                    added.append(lit)
        # keep only consistent facts: drop untrusted ones involved in contradictions
        for _ in range(30):
            ties = {t[0] for t in self.engine.ties} | set(self.engine.cycles)
            self.engine.saturate()
            ties = {t[0] for t in self.engine.ties} | set(self.engine.cycles)
            if not ties:
                break
            drop = set()
            for tie in ties:
                for l in (tie, tie.negated()):
                    drop.update(x for x in self.engine.leaves(l) if self.engine.base[x].trust < 3)
            if not drop:
                break
            for x in drop:
                self.engine.retract_fact(x)
            added = [l for l in added if l not in drop]
            stats["dropped_conflicts"] += len(drop)
        for lit in added:
            self._persist_fact(lit, source, trust, self.engine.base[lit].text)
        stats["added"] = len(added)
        self._save_kinds()
        self.con.commit()
        return stats

    def ingest_file(self, path: str | Path, trust: int = 3, source: str | None = None) -> dict:
        text = Path(path).read_text(encoding="utf-8")
        return self.ingest_text(text, source or ("starter" if trust >= 3 else f"file:{Path(path).name}"), trust)

    STARTER = Path(__file__).with_name("starter_knowledge.txt")

    def load_starter(self) -> TellResult:
        return self.tell(self.STARTER.read_text(encoding="utf-8"), source="starter")

    def has_knowledge(self) -> bool:
        return bool(self.engine.base)

    def ingest_learned(self, trust: int = 1) -> dict:
        """Turn everything Lingua has already learned (its corpus) into checked facts."""
        rows = self.con.execute(
            "SELECT s.text, d.source FROM learned_sentences s JOIN documents d ON d.id=s.document_id "
            "ORDER BY s.sentence_id").fetchall()
        by_source: dict[str, list[str]] = {}
        for text, source in rows:
            by_source.setdefault(re.split(r"[\\/]", source)[-1], []).append(text)
        total = {"sentences": 0, "added": 0, "skipped": 0, "dropped_conflicts": 0}
        for source, lines in by_source.items():
            stats = self.ingest_text("\n".join(lines), f"corpus:{source}", trust)
            for k in total:
                total[k] += stats[k]
        return total

    # -------------------------------------------------------------------- ask
    def ask(self, question: str, research: bool | None = None) -> Answer:
        question = question.strip()
        try:
            math_result = calc.try_math(question)
        except calc.CalcError as exc:
            return Answer("error", f"I can't give an exact answer: {exc}.", confidence="unknown")
        if math_result is not None:
            return Answer("math", math_result.text, math_result.steps, "computed",
                          "exact rational arithmetic, no approximation")
        try:
            parsed = self.reader.read_question(question)
        except Unsupported as exc:
            return self._fallback(question, exc.reason)
        if parsed is None:
            return self._fallback(question, "I could not map it onto a question form I understand")
        answer = self._evaluate(parsed)
        research = self.research_enabled if research is None else research
        if research and (answer.status == "unknown" or (answer.status in {"list", "define"} and not answer.items)):
            learned = self._research(parsed)
            if learned:
                again = self._evaluate(parsed)
                again.learned = learned
                if again.status not in {"unknown"} and (again.items or again.status in {"yes", "no", "conflict"}):
                    return again
                answer = again
            answer.reported = self._snippets(parsed.terms or keywords(question))
            if answer.reported:
                answer.confidence = "reported" if answer.status == "unknown" else answer.confidence
        self._save_kinds()
        return answer

    def _fallback(self, question: str, reason: str) -> Answer:
        reported = self._snippets(keywords(question)) if self.research_enabled else []
        text = f"I can't turn that into a logical question ({reason})."
        if reported:
            text += " Here is what my sources say, which I have not verified:"
        return Answer("reported" if reported else "unknown", text, confidence="reported" if reported else "unknown",
                      reported=reported)

    # --------------------------------------------------------------- evaluate
    def _evaluate(self, q: Question) -> Answer:
        if q.kind == "check":
            return self._check(q)
        if q.kind in {"list", "count"}:
            return self._list(q)
        return self._define(q)

    def _check(self, q: Question) -> Answer:
        statuses = [(self.engine.status(alt), alt) for alt in q.alts]
        for kind in ("yes", "no", "conflict"):
            for status, alt in statuses:
                if status != kind:
                    continue
                if kind == "conflict":
                    return Answer("conflict", f"My knowledge is contradictory about this: {self.say(alt)}",
                                  confidence="unknown")
                proven = alt if kind == "yes" else alt.negated()
                deriv = self.engine.lookup(proven)
                sentence = self.say(proven)
                reasoning = self._proof_lines(proven) if (deriv.rule != "fact" or q.why) else []
                for loser, winner in self.engine.overridden:
                    if winner == proven:
                        reasoning.append(f"Exception: the more general “{self.say(loser)}” is overridden because this is more specific.")
                basis, sources = self._basis(proven)
                return Answer(kind, f"{'Yes' if kind == 'yes' else 'No'}. {sentence}", reasoning,
                              "proven", basis, sources)
        alt = q.alts[0]
        return Answer("unknown", f"I don't know. From what I know I can neither prove nor refute: “{self.say(alt)}”",
                      confidence="unknown")

    def _bindings(self, q: Question) -> list[tuple[str, list[Deriv]]]:
        patterns = q.patterns
        out = []
        if len(patterns) == 1:
            for d in self.engine.match(patterns[0]):
                value = d.lit.a if is_var(patterns[0].a) else d.lit.b
                out.append((value, [d]))
        else:
            for binding, proofs in self.engine.conjunction(patterns):
                out.append((binding["?x"], proofs))
        merged: dict[str, list[Deriv]] = {}
        for value, proofs in out:
            merged.setdefault(value, proofs)
        return sorted(merged.items())

    def _list(self, q: Question) -> Answer:
        results = self._bindings(q)
        if not results:
            return Answer("unknown", "I don't know of any. Nothing I know proves an answer.", confidence="unknown")
        terms = [self.show(v) for v, _ in results]
        lines = []
        for value, proofs in results[:12]:
            steps = []
            for d in proofs:
                steps.extend(s for s in self._proof_lines(d.lit))
            lines.append(f"{self.show(value)}: " + " → ".join(dict.fromkeys(steps)))
        last = Lit(False, q.patterns[-1].pred, q.patterns[-1].a if not is_var(q.patterns[-1].a) else results[0][0],
                   q.patterns[-1].b if not is_var(q.patterns[-1].b) else results[0][0])
        trust_ok = all(d.trust >= 3 for _, proofs in results for d in proofs)
        head = ", ".join(terms[:40]) + (" …" if len(terms) > 40 else "")
        if q.kind == "count":
            text = f"I can prove {len(terms)}: {head}. (That is what I know, not necessarily everything that exists.)"
        elif len(q.patterns) == 1 and len(results) <= 8:
            text = " ".join(self.say(proofs[0].lit) for _, proofs in results)
        else:
            text = f"I can prove: {head}."
        return Answer("list", text, lines, "proven",
                      "derived only from facts you told me or starter knowledge" if trust_ok else
                      "includes facts extracted from retrieved text, which may be wrong",
                      items=terms)

    def _define(self, q: Question) -> Answer:
        term = q.term
        facts: list[Deriv] = []
        self.engine.saturate()
        for lit, d in self.engine.store.items():
            if lit.neg and lit.pred in {"isa", "disj"}:
                continue
            if lit.a == term and lit.pred not in {"disj"}:
                facts.append(d)
        instances = sorted({lit.a for lit in self.engine.store if lit.pred == "isa" and not lit.neg and lit.b == term})
        if not facts and not instances:
            return Answer("unknown", f"I don't know anything about “{term}”.", confidence="unknown")
        facts.sort(key=lambda d: (d.level, d.lit.pred != "isa", d.lit.pred, d.lit.b))
        lines = [self.say(d.lit) for d in facts[:25]]
        if instances:
            lines.append("Known kinds/examples: " + ", ".join(instances[:15]) + ".")
        trust_ok = all(d.trust >= 3 for d in facts)
        return Answer("define", "\n".join(lines), [], "proven",
                      "derived only from facts you told me or starter knowledge" if trust_ok else
                      "includes facts extracted from retrieved text, which may be wrong",
                      items=[d.lit.b for d in facts])

    # ---------------------------------------------------------------- meaning
    GROUPS = [
        ("is a kind of", lambda l: l.pred == "isa" and not l.neg),
        ("means the same as", lambda l: l.pred == "syn"),
        ("is the opposite of", lambda l: l.pred == "opp"),
        ("is described as", lambda l: l.pred == "prop" and not l.neg),
        ("can / does", lambda l: l.pred in {"can", "does"} and not l.neg),
        ("has / is made of / is part of", lambda l: l.pred in {"has", "made_of", "part_of"} and not l.neg),
        ("is located", lambda l: l.pred == "in" and not l.neg),
        ("relates to others", lambda l: l.pred.startswith(("rel:", "cmp:")) or (l.pred.endswith("_of") and l.pred != "made_of")),
        ("is not / cannot", lambda l: l.neg and l.pred not in {"isa"}),
        ("sometimes / mostly / rarely", lambda l: l.pred.startswith(("some:", "most:", "few:", "maybe:"))),
        ("happened", lambda l: l.pred.startswith("ep:")),
    ]

    def meaning(self, term: str, limit: int = 40) -> dict:
        """Everything the brain can prove about a word, grouped by kind of knowledge."""
        self.engine.saturate()
        about: list[Deriv] = [d for lit, d in self.engine.store.items()
                              if lit.a == term and not (lit.pred in {"isa", "disj"} and lit.neg)]
        about.sort(key=lambda d: (d.level, _rank_pred(d.lit.pred), d.lit.b))
        groups: dict[str, list[Lit]] = {}
        for name, test in self.GROUPS:
            picked = [d.lit for d in about if test(d.lit) and d.lit.pred != "disj"]
            if picked:
                groups[name] = picked[:limit]
        examples = sorted({lit.a for lit in self.engine.store
                           if lit.pred == "isa" and not lit.neg and lit.b == term})
        used_in = sorted({lit.a for lit in self.engine.store
                          if lit.b == term and lit.a != term and lit.pred not in {"isa", "syn", "opp", "disj"}
                          and not lit.neg})[:12]
        return {"term": term, "known": bool(about or examples), "groups": groups,
                "examples": examples, "used_by": used_in}

    def describe(self, term: str, seed: int | None = None, variety: float = 0.6, max_facts: int = 14) -> Answer:
        term = term.strip().lower()
        info = self.meaning(term)
        if not info["known"]:
            return Answer("unknown", f"I don't know anything about “{term}” yet.", confidence="unknown")
        lits: list[Lit] = []
        for name, group in info["groups"].items():
            if name == "is not / cannot":
                group = [l for l in group if not l.pred.startswith("cmp:")]
            cap = {"happened": 5, "sometimes / mostly / rarely": 5, "relates to others": 3,
                   "is a kind of": 3, "is not / cannot": 2}.get(name, 6)
            lits.extend(group[:cap])
        lits = lits[:max_facts]
        extra = ""
        examples = info["examples"][:8]
        if examples:
            ex_lits = [Lit(False, "isa", e, term) for e in examples]
            rendered = self.expresser.render(ex_lits, seed=seed, variety=variety)
            extra = " " + rendered.text
        self.expresser.force_number = "plural" if (seed or 0) % 4 else None
        try:
            rendered = self.expresser.render(lits, seed=seed, variety=variety) if lits else None
        finally:
            self.expresser.force_number = None
        text = ((rendered.text if rendered else "") + extra).strip()
        feats = rendered.features if rendered else []
        return Answer("define", text, [], "proven", "everything above is a proven consequence of what I was told",
                      items=[term], learned=[])

    def rephrase(self, text: str, n: int = 3, seed: int = 0) -> dict:
        """Understand TEXT, then say the same knowledge in n different ways (each verified)."""
        self.reader.resolve_pronouns = True
        self.reader.last_subject = None
        readings = self.reader.read_text(text)
        lits = [l for r in readings if r.ok for l in r.lits]
        unread = [(r.sentence, r.reason) for r in readings if r.reason]
        versions = self.expresser.rephrase(lits, n=n, seed=seed) if lits else []
        self._save_kinds()
        return {"understood": lits, "not_understood": unread, "versions": versions,
                "notes": [note for r in readings for note in r.notes]}

    def understand(self, text: str, remember: bool = True) -> dict:
        """Read TEXT, show what was understood sentence by sentence, optionally remember it."""
        self.reader.resolve_pronouns = True
        self.reader.last_subject = None
        readings = self.reader.read_text(text)
        report = []
        for r in readings:
            report.append({"sentence": r.sentence, "meaning": [self.say(l) for l in r.lits],
                           "rules": [rule.text for rule in r.rules], "notes": r.notes, "problem": r.reason})
        told = self.tell(text) if remember else None
        return {"sentences": report, "told": told}

    # --------------------------------------------------------------- research
    def _snippets(self, terms: list[str], limit: int = 3) -> list[dict]:
        if not terms:
            return []
        out: list[dict] = []
        query = " ".join(terms[:4])
        for hit in self.local.find(query, k=limit, must_contain=terms[0]):
            out.append({"text": hit["text"], "source": hit["source"]})
        if self.web and len(out) < limit:
            data = self.web.summary(terms[0])
            if data:
                first = re.split(r"(?<=[.!?])\s+", data["extract"])[0]
                out.append({"text": first, "source": f"web:wikipedia:{data['title']}"})
        return out[:limit]

    def _research(self, q: Question) -> list[str]:
        learned: list[str] = []
        for term in (q.terms or [])[:3]:
            if not term or is_var(term):
                continue
            candidates: list[tuple[str, str]] = []
            for hit in self.local.find(term, k=8, must_contain=term):
                candidates.append((hit["text"], hit["source"]))
            if self.web:
                data = self.web.summary(term)
                if data:
                    for s in re.split(r"(?<=[.!?])\s+", data["extract"])[:4]:
                        candidates.append((s, f"web:wikipedia:{data['title']}"))
            for sentence, source in candidates:
                self.reader.resolve_pronouns = False
                parsed = self.reader.read(sentence)
                if parsed.reason or not parsed.lits:
                    continue
                for lit in parsed.lits:
                    if term not in (lit.a, lit.b):
                        continue
                    if self._try_add(lit, source, 1, sentence, None):
                        learned.append(f"{self.say(lit)} [{source}]")
        self._save_kinds()
        self.con.commit()
        return learned

    # ------------------------------------------------------------------- chat
    def _is_question(self, text: str) -> bool:
        low = text.lower()
        first = re.split(r"\W+", low)[0] if low else ""
        try:
            if calc.try_math(text) is not None:
                return True
        except calc.CalcError:
            return True
        return text.endswith("?") or first in QUESTION_WORDS

    def chat(self, text: str) -> dict:
        """Route a message: question -> ask, otherwise -> tell.  Structured result."""
        text = text.strip()
        if not text:
            return {"kind": "none", "text": ""}
        if text.lower() in {"hi", "hello", "hey"}:
            return {"kind": "greeting", "text": "Hello. Tell me facts, or ask me questions — I only claim what I can prove."}
        if self._is_question(text):
            answer = self.ask(text)
            return {"kind": "answer", "text": answer.render(), "answer": answer.to_dict()}
        result = self.tell(text)
        return {"kind": "told", "text": result.render(), "result": result.to_dict()}

    def respond(self, text: str) -> str:
        return self.chat(text)["text"]

    def stats(self) -> dict:
        data = self.engine.stats()
        data["terms"] = len(self.lex.kinds)
        data["web"] = self.web is not None
        return data
