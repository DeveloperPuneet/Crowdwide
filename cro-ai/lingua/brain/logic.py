"""Symbolic reasoning core.

A small Datalog-style engine over binary literals ``(neg, pred, a, b)``.
Everything it concludes is the result of applying an explicit rule to explicit
facts, so each conclusion carries a proof.  It never guesses: a literal is
either proven, refuted, or unknown.

Soundness note: conclusions are guaranteed only *relative to the facts and rules
loaded*.  Statements about classes ("Birds can fly") are treated as defaults
that members inherit unless a more specific statement contradicts them.
"""
from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass, field
from typing import Iterable, Iterator, NamedTuple


class Lit(NamedTuple):
    neg: bool
    pred: str
    a: str
    b: str

    def negated(self) -> "Lit":
        return Lit(not self.neg, self.pred, self.a, self.b)

    def positive(self) -> "Lit":
        return Lit(False, self.pred, self.a, self.b)


def is_var(term: str) -> bool:
    return term.startswith("?")


@dataclass(frozen=True)
class Rule:
    name: str
    head: Lit
    body: tuple[Lit, ...]
    text: str = ""

    def __post_init__(self):
        body_vars = {t for lit in self.body for t in (lit.a, lit.b) if is_var(t)}
        head_vars = {t for t in (self.head.a, self.head.b) if is_var(t)}
        if not head_vars <= body_vars:
            raise ValueError("every variable in a rule head must appear in its body")


@dataclass
class Deriv:
    lit: Lit
    rule: str  # "fact" for asserted facts
    premises: tuple[Lit, ...] = ()
    level: int = 0
    size: int = 1
    trust: int = 3
    source: str = ""
    text: str = ""

    def rank(self):
        return (self.level, self.size)


TRANSITIVE = {"isa", "part_of", "in"}
# Predicates whose class-level statements are inherited by members of the class.
INHERITED_FIXED = {"can", "does", "has", "prop"}


def _is_transitive(pred: str) -> bool:
    return pred in TRANSITIVE or pred.startswith("cmp:")


def _is_inherited(pred: str) -> bool:
    return pred in INHERITED_FIXED or pred.startswith("rel:") or pred.startswith("is_")


def builtin_rules_for(pred: str) -> list[Rule]:
    rules: list[Rule] = []
    x, y, z, c, v = "?x", "?y", "?z", "?c", "?v"
    if _is_transitive(pred):
        rules.append(Rule(
            f"transitivity of '{pred}'",
            Lit(False, pred, x, z),
            (Lit(False, pred, x, y), Lit(False, pred, y, z)),
        ))
    if pred.startswith("cmp:"):
        rules.append(Rule(f"'{pred[4:]}' cannot go both ways",
                          Lit(True, pred, y, x), (Lit(False, pred, x, y),)))
    if _is_inherited(pred):
        for neg in (False, True):
            rules.append(Rule(
                "inheritance",
                Lit(neg, pred, x, v),
                (Lit(False, "isa", x, c), Lit(neg, pred, c, v)),
            ))
    if pred == "does":
        rules.append(Rule("doing implies being able",
                          Lit(False, "can", x, v), (Lit(False, "does", x, v),)))
        rules.append(Rule("being unable implies not doing",
                          Lit(True, "does", x, v), (Lit(True, "can", x, v),)))
    if pred == "syn":
        rules.append(Rule("synonyms are symmetric", Lit(False, "syn", y, x), (Lit(False, "syn", x, y),)))
        rules.append(Rule("synonyms are transitive", Lit(False, "syn", x, z),
                          (Lit(False, "syn", x, y), Lit(False, "syn", y, z))))
    if pred == "opp":
        rules.append(Rule("opposites are symmetric", Lit(False, "opp", y, x), (Lit(False, "opp", x, y),)))
        rules.append(Rule("a thing cannot have opposite properties",
                          Lit(True, "prop", x, z),
                          (Lit(False, "prop", x, y), Lit(False, "opp", y, z))))
    if pred == "disj":
        rules.append(Rule("disjointness is symmetric",
                          Lit(False, "disj", y, x), (Lit(False, "disj", x, y),)))
        rules.append(Rule("subclasses of a disjoint class stay disjoint",
                          Lit(False, "disj", x, z),
                          (Lit(False, "isa", x, y), Lit(False, "disj", y, z))))
        rules.append(Rule("disjoint classes are distinct",
                          Lit(True, "isa", x, y), (Lit(False, "disj", x, y),)))
        rules.append(Rule("members of disjoint classes",
                          Lit(True, "isa", x, z),
                          (Lit(False, "isa", x, y), Lit(False, "disj", y, z))))
    return rules


class Engine:
    """Forward-chaining reasoner with provenance and exception handling."""

    MAX_ROUNDS = 12

    def __init__(self):
        self.base: dict[Lit, Deriv] = {}
        self.user_rules: list[Rule] = []
        self.store: dict[Lit, Deriv] = {}
        self.blocked: set[Lit] = set()
        self.ties: list[tuple[Lit, Deriv, Deriv]] = []
        self.overridden: list[tuple[Lit, Lit]] = []  # (loser, winner)
        self.cycles: list[Lit] = []
        self._dirty = True
        self._by_key: dict[tuple, set] = defaultdict(set)
        self._by_a: dict[tuple, set] = defaultdict(set)
        self._by_b: dict[tuple, set] = defaultdict(set)

    # ------------------------------------------------------------- mutation
    def assert_fact(self, lit: Lit, source="told", trust=3, text="") -> bool:
        if lit in self.base:
            return False
        level = 1 if (lit.pred == "isa" and not lit.neg) else 0
        self.base[lit] = Deriv(lit, "fact", (), level, 1, trust, source, text)
        self._dirty = True
        return True

    def retract_fact(self, lit: Lit) -> bool:
        if lit in self.base:
            del self.base[lit]
            self._dirty = True
            return True
        return False

    def add_rule(self, rule: Rule) -> None:
        if rule not in self.user_rules:
            self.user_rules.append(rule)
            self._dirty = True

    def remove_rule(self, rule: Rule) -> None:
        if rule in self.user_rules:
            self.user_rules.remove(rule)
            self._dirty = True

    # ------------------------------------------------------------ saturation
    def saturate(self) -> None:
        if not self._dirty:
            return
        self.blocked = set()
        all_overrides: list[tuple[Lit, Lit]] = []
        for _ in range(self.MAX_ROUNDS):
            self._run()
            newly = self._resolve_conflicts()
            all_overrides.extend(self.overridden)
            if not newly:
                break
            self.blocked |= newly
        self.overridden = list(dict.fromkeys(all_overrides))
        self._dirty = False

    def _run(self) -> None:
        self.store = {}
        self.cycles = []
        self._by_key = defaultdict(set)
        self._by_a = defaultdict(set)
        self._by_b = defaultdict(set)
        self.rules: list[Rule] = list(self.user_rules)
        self.rules_by_key: dict[tuple, list[tuple[Rule, int]]] = defaultdict(list)
        seen_preds: set[str] = set()
        for lit in self.base:
            self._install_pred(lit.pred, seen_preds)
        for rule in self.user_rules:
            for atom in (rule.head, *rule.body):
                self._install_pred(atom.pred, seen_preds)
        if "syn" in seen_preds:  # words with the same meaning can replace each other everywhere
            for pred in sorted(seen_preds - {"syn", "opp"}):
                for neg in (False, True):
                    self.rules.append(Rule("same meaning (subject)", Lit(neg, pred, "?y", "?v"),
                                           (Lit(neg, pred, "?x", "?v"), Lit(False, "syn", "?x", "?y"))))
                    self.rules.append(Rule("same meaning (object)", Lit(neg, pred, "?c", "?y"),
                                           (Lit(neg, pred, "?c", "?x"), Lit(False, "syn", "?x", "?y"))))
        for rule in self.rules:
            for i, atom in enumerate(rule.body):
                self.rules_by_key[(atom.neg, atom.pred)].append((rule, i))
        agenda: list[Lit] = []
        for lit, deriv in self.base.items():
            if lit in self.blocked:
                continue
            self._offer(lit, deriv, agenda)
        guard = 0
        while agenda:
            guard += 1
            if guard > 2_000_000:
                break
            lit = agenda.pop()
            for rule, index in self.rules_by_key.get((lit.neg, lit.pred), ()):
                self._fire(rule, index, lit, agenda)

    def _install_pred(self, pred: str, seen: set[str]) -> None:
        if pred in seen:
            return
        seen.add(pred)
        for rule in builtin_rules_for(pred):
            if rule not in self.rules:
                self.rules.append(rule)
        if pred == "can" or pred == "does":
            self._install_pred("does", seen)
            self._install_pred("can", seen)
        if _is_inherited(pred):
            self._install_pred("isa", seen)

    def _offer(self, lit: Lit, deriv: Deriv, agenda: list[Lit]) -> None:
        if lit in self.blocked:
            return
        current = self.store.get(lit)
        if current is not None and current.rank() <= deriv.rank():
            return
        if current is None:
            key = (lit.neg, lit.pred)
            self._by_key[key].add((lit.a, lit.b))
            self._by_a[(lit.neg, lit.pred, lit.a)].add(lit.b)
            self._by_b[(lit.neg, lit.pred, lit.b)].add(lit.a)
        self.store[lit] = deriv
        agenda.append(lit)

    def _candidates(self, atom: Lit, binding: dict) -> Iterator[tuple[str, str]]:
        a = binding.get(atom.a, atom.a)
        b = binding.get(atom.b, atom.b)
        a_known, b_known = not is_var(a), not is_var(b)
        if a_known and b_known:
            if Lit(atom.neg, atom.pred, a, b) in self.store:
                yield a, b
        elif a_known:
            for other in list(self._by_a.get((atom.neg, atom.pred, a), ())):
                yield a, other
        elif b_known:
            for other in list(self._by_b.get((atom.neg, atom.pred, b), ())):
                yield other, b
        else:
            for pair in list(self._by_key.get((atom.neg, atom.pred), ())):
                yield pair

    @staticmethod
    def _bind(atom: Lit, a: str, b: str, binding: dict) -> dict | None:
        new = dict(binding)
        for pattern, value in ((atom.a, a), (atom.b, b)):
            if is_var(pattern):
                if new.get(pattern, value) != value:
                    return None
                new[pattern] = value
            elif pattern != value:
                return None
        return new

    def _fire(self, rule: Rule, index: int, lit: Lit, agenda: list[Lit]) -> None:
        start = self._bind(rule.body[index], lit.a, lit.b, {})
        if start is None:
            return
        rest = [i for i in range(len(rule.body)) if i != index]
        self._join(rule, rest, start, {index: lit}, agenda)

    def _join(self, rule, rest, binding, chosen, agenda) -> None:
        if not rest:
            head = Lit(
                rule.head.neg,
                rule.head.pred,
                binding.get(rule.head.a, rule.head.a),
                binding.get(rule.head.b, rule.head.b),
            )
            premises = tuple(chosen[i] for i in range(len(rule.body)))
            derivs = [self.store[p] for p in premises]
            deriv = Deriv(
                head,
                rule.name,
                premises,
                sum(d.level for d in derivs),
                1 + sum(d.size for d in derivs),
                min(d.trust for d in derivs),
            )
            if head.a == head.b and head.pred.startswith("cmp:") and not head.neg:
                self.cycles.append(head)
            self._offer(head, deriv, agenda)
            return
        i, remaining = rest[0], rest[1:]
        atom = rule.body[i]
        for a, b in self._candidates(atom, binding):
            new = self._bind(atom, a, b, binding)
            if new is None:
                continue
            self._join(rule, remaining, new, {**chosen, i: Lit(atom.neg, atom.pred, a, b)}, agenda)

    # ------------------------------------------------------------- conflicts
    def _resolve_conflicts(self) -> set[Lit]:
        self.ties = []
        self.overridden = []
        newly: set[Lit] = set()
        for lit, deriv in list(self.store.items()):
            if lit.neg:
                continue
            other = self.store.get(lit.negated())
            if other is None:
                continue
            if deriv.level < other.level:
                newly.add(other.lit)
                self.overridden.append((other.lit, deriv.lit))
            elif other.level < deriv.level:
                newly.add(deriv.lit)
                self.overridden.append((deriv.lit, other.lit))
            else:
                self.ties.append((lit, deriv, other))
        return newly

    # --------------------------------------------------------------- queries
    def lookup(self, lit: Lit) -> Deriv | None:
        self.saturate()
        return self.store.get(lit)

    def match(self, pattern: Lit) -> list[Deriv]:
        self.saturate()
        out = []
        for (neg, pred), pairs in self._by_key.items():
            if neg != pattern.neg or pred != pattern.pred:
                continue
            for a, b in pairs:
                if (is_var(pattern.a) or pattern.a == a) and (is_var(pattern.b) or pattern.b == b):
                    deriv = self.store.get(Lit(neg, pred, a, b))
                    if deriv is not None:
                        out.append(deriv)
        return out

    def conjunction(self, patterns: list[Lit]) -> list[tuple[dict, list[Deriv]]]:
        """Join several positive patterns that share variables."""
        self.saturate()
        results: list[tuple[dict, list[Deriv]]] = [({}, [])]
        for pattern in patterns:
            step = []
            for binding, proofs in results:
                for a, b in self._candidates(pattern, binding):
                    new = self._bind(pattern, a, b, binding)
                    if new is None:
                        continue
                    deriv = self.store.get(Lit(pattern.neg, pattern.pred, a, b))
                    if deriv is not None:
                        step.append((new, proofs + [deriv]))
            results = step
        return results

    def status(self, lit: Lit) -> str:
        """'yes' if lit is proven, 'no' if its opposite is, 'conflict', else 'unknown'."""
        self.saturate()
        have = lit in self.store
        opposite = lit.negated() in self.store
        if have and opposite:
            return "conflict"
        if have:
            return "yes"
        if opposite:
            return "no"
        return "unknown"

    # ----------------------------------------------------------------- proof
    def proof(self, lit: Lit) -> list[Deriv]:
        """Derivations in dependency order (premises before conclusions)."""
        self.saturate()
        ordered: list[Deriv] = []
        seen: set[Lit] = set()

        def visit(node: Lit, depth: int) -> None:
            if node in seen or depth > 60:
                return
            seen.add(node)
            deriv = self.store.get(node)
            if deriv is None:
                return
            for premise in deriv.premises:
                visit(premise, depth + 1)
            ordered.append(deriv)

        visit(lit, 0)
        return ordered

    def leaves(self, lit: Lit) -> list[Lit]:
        return [d.lit for d in self.proof(lit) if d.rule == "fact"]

    def stats(self) -> dict:
        self.saturate()
        return {
            "asserted_facts": len(self.base),
            "derived_literals": len(self.store),
            "rules": len(self.user_rules),
            "overridden_defaults": len(self.overridden),
            "unresolved_conflicts": len(self.ties),
        }
