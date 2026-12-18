"""Cro AI's mind: Lingua's logic brain + n-gram language model, wrapped so it is safe to run in public.

Differences from running Lingua directly:
  * It cannot be taught by whoever pings it. `Mind.tell` is replaced with a refusal, because every fact a stranger
    typed would otherwise be stored as trusted knowledge. (The starter knowledge is loaded through a different path.)
  * Community text is only used to learn *how people write* (the n-gram model) unless CRO_AI_RESEARCH is on.
    Otherwise the brain's local search is switched off so it never quotes a member's sentence back as a "source".
  * Every ping starts a fresh conversation, so one member's "what about it?" never leaks into another's.
  * The starter knowledge is bulk-loaded (0.5 s) instead of fact by fact (minutes).
"""
from __future__ import annotations

import re
import threading
from dataclasses import dataclass, field
from pathlib import Path

from lingua.brain.mind import Mind, TellResult
from lingua.companion import Companion
from lingua.database import connect
from lingua.learner import LanguageLearner

from .textutil import sanitize_public

CONFIDENCE_LABEL = {
    "proven": "proven from what I know",
    "computed": "computed exactly",
    "reported": "reported by a source, not verified",
    "extractive": "extractive summary: I picked sentences, I did not judge them",
    "stated": "",
    "unknown": "",
}


@dataclass
class Reply:
    text: str
    ok: bool = True                    # False when Cro could not really answer
    kind: str = "answer"
    confidence: str = "unknown"
    reasoning: list[str] = field(default_factory=list)


class _NoLocalSearch:
    """Stands in for LocalSearch so community sentences are never quoted back as evidence."""

    def available(self) -> bool:
        return False

    def find(self, *args, **kwargs) -> list[dict]:
        return []


def _refuse_tell(text: str, source: str = "told", trust: int = 3) -> TellResult:
    result = TellResult()
    result.rejected.append("Cro AI does not learn facts from messages.")
    return result


class CroBrain:
    def __init__(self, db_path: str | Path, *, research: bool = False, web: bool = False,
                 learn_facts: bool = False, seed: int | None = None):
        db_path = Path(db_path)
        db_path.parent.mkdir(parents=True, exist_ok=True)
        self.lock = threading.RLock()
        self.con = connect(db_path, check_same_thread=False)
        self.learner = LanguageLearner(self.con)
        self.mind = Mind(self.con, learner=self.learner, web=web, research=research)
        self.learn_facts = learn_facts
        with self.lock:
            if not self.mind.has_knowledge():
                self.mind.ingest_file(Mind.STARTER, trust=3, source="starter")
            if not research:
                self.mind.local = _NoLocalSearch()
            self.mind.tell = _refuse_tell  # type: ignore[method-assign]
            self.companion = Companion(self.mind, self.learner, seed=seed)

    # ------------------------------------------------------------------ small key/value store (watermarks)
    def get_meta(self, key: str, default: str | None = None) -> str | None:
        with self.lock:
            row = self.con.execute("SELECT value FROM metadata WHERE key=?", (key,)).fetchone()
            return row[0] if row else default

    def set_meta(self, key: str, value: str) -> None:
        with self.lock:
            self.con.execute("INSERT OR REPLACE INTO metadata(key, value) VALUES (?, ?)", (key, value))
            self.con.commit()

    # ------------------------------------------------------------------ learning
    def learn(self, texts: list[str], source: str) -> dict:
        """Learn how people write from already-cleaned text. Returns small stats; never raises on bad input."""
        texts = [t for t in texts if t]
        if not texts:
            return {"documents": 0, "added_facts": 0}
        joined = "\n".join(texts)
        with self.lock:
            self.learner.learn_text(joined, source=source)
            added = 0
            if self.learn_facts:
                added = self.mind.ingest_text(joined, source, trust=1).get("added", 0)
        return {"documents": len(texts), "added_facts": added}

    # ------------------------------------------------------------------ answering
    def converse(self, text: str) -> Reply:
        """Answer a question or command through Lingua's Companion, then make the result fit for a public comment."""
        with self.lock:
            self.companion.reset()
            try:
                result = self.companion.converse(text)
            except Exception:  # a parser bug must never take the worker down
                return Reply("I could not make sense of that one.", ok=False, kind="error")
            return self._format(result)

    def summarize(self, text: str) -> Reply:
        with self.lock:
            self.companion.reset()
            return self._format(self.companion._summarize(text))

    def rephrase(self, text: str) -> Reply:
        with self.lock:
            self.companion.reset()
            return self._format(self.companion._rephrase(text))

    def check_claims(self, text: str) -> Reply:
        """'Is this true?': read the claims in the text and test each against what Cro can prove. Honest about gaps."""
        with self.lock:
            m = self.mind
            m.reader.resolve_pronouns = True
            m.reader.last_subject = None
            try:
                readings = m.reader.read_text(text)
            except Exception:
                readings = []
            lits = [lit for r in readings if r.ok for lit in r.lits]
            if not lits:
                return Reply("I couldn't find a simple factual claim in that to check. I read short statements like "
                             "“Cats are mammals.” — I can't judge opinions, news or long arguments.", ok=False,
                             kind="check", confidence="unknown")
            yes, no, unknown = [], [], 0
            for lit in lits[:12]:
                status = m.engine.status(lit)
                if status == "yes":
                    yes.append(m.say(lit))
                elif status == "no":
                    no.append(m.say(lit))
                else:
                    unknown += 1
            lines = [f"I could read {len(lits[:12])} simple claim(s) and checked them against what I know:"]
            if yes:
                lines.append("✓ Matches what I know: " + " ".join(yes[:3]))
            if no:
                lines.append("✗ Contradicts what I know: " + " ".join(no[:3]))
            if unknown:
                lines.append(f"? Can't verify: {unknown}")
            if not yes and not no:
                return Reply("\n".join(lines) + "\nSo I can neither confirm nor refute it.", ok=False,
                             kind="check", confidence="unknown")
            return Reply("\n".join(lines), ok=True, kind="check", confidence="proven")

    # ------------------------------------------------------------------ writing helpers (used by writer.py)
    def known(self, term: str) -> bool:
        with self.lock:
            return bool(self.mind.meaning(term)["known"])

    def describe(self, term: str, seed: int | None = None) -> str:
        """Fact-based description of a term, or '' if the brain knows nothing about it."""
        with self.lock:
            if not self.mind.meaning(term)["known"]:
                return ""
            answer = self.mind.describe(term, seed=seed, variety=0.7)
            return "" if answer.status == "unknown" else answer.text

    def examples(self, term: str) -> list[str]:
        with self.lock:
            info = self.mind.meaning(term)
            return list(info.get("examples") or [])

    def generate(self, prompt: str, *, seed: int | None = None, max_tokens: int = 28) -> str:
        """Community-flavoured continuation from the n-gram model (statistical, not checked for truth)."""
        with self.lock:
            try:
                out = self.learner.generate(prompt, seed=seed, max_tokens=max_tokens, candidates=1,
                                            temperature=0.8, top_k=8)
                text = (out.get("outputs") or [{}])[0].get("text", "").strip()
            except Exception:
                return ""
        return text if text.lower() != prompt.lower() else ""

    def stats(self) -> dict:
        with self.lock:
            stats = self.mind.stats()
            row = self.con.execute("SELECT COUNT(*) FROM learned_sentences").fetchone()
            stats["sentences"] = row[0] if row else 0
            return stats

    # ------------------------------------------------------------------ formatting for public replies
    def _format(self, result: dict) -> Reply:
        kind = result.get("kind", "answer")
        confidence = str(result.get("confidence", "unknown"))
        text = str(result.get("text", "")).strip()
        if kind == "learned" or not text:
            return Reply("", ok=False, kind="learned")
        main = re.split(r"\n(?:Because:|\[)", text)[0].strip()
        main = re.sub(r"\n?\(Looked up and added:.*?\)", "", main, flags=re.S).strip()
        ok = confidence != "unknown" and kind not in {"error"}
        steps = [s for s in (result.get("reasoning") or []) if not s.startswith("Exception:")][:3]
        steps = [re.sub(r"\(starter knowledge\)", "(built-in knowledge)", s) for s in steps]
        lines = [main]
        if steps:
            lines.append("Because: " + " → ".join(s.rstrip(".") for s in steps))
        label = CONFIDENCE_LABEL.get(confidence.split(" ")[0], "")
        if confidence.startswith("statistical"):
            label = "statistical writing, not checked for truth"
        if label and ok:
            lines.append(f"({label})")
        # Questions Cro cannot answer end with a teaching invitation that does not apply to a public reply.
        cleaned = "\n".join(lines)
        cleaned = re.sub(r"(?i)\s*(?:you can teach me[^.\n]*\.?|tell me (?:something|a fact)[^.\n]*(?:learn|fact)[^.\n]*\.?)", "", cleaned).strip()
        return Reply(sanitize_public(cleaned, 1900), ok=ok, kind=kind, confidence=confidence, reasoning=steps)
