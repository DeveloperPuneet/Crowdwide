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
import gzip
import os
import shutil
import tempfile
import sqlite3
import hashlib
from datetime import datetime, timezone
from gridfs import GridFSBucket
from dataclasses import dataclass, field
from pathlib import Path

from lingua.brain.mind import Mind, TellResult
from lingua.companion import Companion
from lingua.database import connect
from lingua.learner import LanguageLearner

from .knowledge import KnowledgeEngine, normalize_entity, question_topic
from .neural import LightweightClassifier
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
                 learn_facts: bool = False, seed: int | None = None, mongo_db=None):
        db_path = Path(db_path)
        db_path.parent.mkdir(parents=True, exist_ok=True)
        self.lock = threading.RLock()
        self.mongo_db = mongo_db
        self.mongo_bucket = GridFSBucket(mongo_db, bucket_name="crobrain") if mongo_db is not None else None
        self.knowledge = KnowledgeEngine(mongo_db) if mongo_db is not None else None
        self.neural = LightweightClassifier()
        if mongo_db is not None:
            model = mongo_db["cro_neural_models"].find_one(
                {"name": "cro-intent", "active": True}, sort=[("createdAt", -1)])
            if model is None:
                examples = {
                    "define": ["what is", "define", "tell me about", "explain"],
                    "compare": ["compare", "versus", "difference", "between"],
                    "why": ["why", "reason"],
                    "how": ["how", "works", "process"],
                    "where": ["where", "location"],
                    "when": ["when", "time", "date"],
                    "who": ["who", "person"],
                }
                weights = {"__bias__": 0.0}
                model_weights = {}
                for label, terms in examples.items():
                    model_weights[label] = {"__bias__": 0.0, **{term: 1.0 for term in terms}}
                now = datetime.now(timezone.utc)
                mongo_db["cro_neural_models"].insert_one({
                    "name": "cro-intent", "version": "lightweight-naive-bayes-v1",
                    "framework": "none", "active": True, "weights": model_weights,
                    "config": {"maxTokens": 256, "offlineTraining": True},
                    "trainingMetadata": {"method": "deterministic-seed", "trained": False},
                    "createdAt": now,
                })
                model = {"weights": model_weights, "version": "lightweight-naive-bayes-v1"}
            self.neural.restore(model)
            self.knowledge.seed_identity()
        if self.mongo_bucket is not None:
            self._restore_from_mongo(db_path)
        self.db_path = db_path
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

    # ------------------------------------------------------------------ durable MongoDB persistence
    def _restore_from_mongo(self, db_path: Path) -> None:
        """Restore the SQLite working file from MongoDB GridFS (the durable source of truth)."""
        state = self.mongo_db["crobrainstate"].find_one({"_id": "brain"})
        file_id = (state or {}).get("fileId")
        if not file_id:
            return
        fd, temp_path = tempfile.mkstemp(prefix="cro-restore-", suffix=".sqlite3", dir=str(db_path.parent))
        os.close(fd)
        try:
            with self.mongo_bucket.open_download_stream(file_id) as source:
                with gzip.GzipFile(fileobj=source, mode="rb") as decompressed, open(temp_path, "wb") as target:
                    shutil.copyfileobj(decompressed, target, length=1024 * 1024)
            os.replace(temp_path, db_path)
        except Exception:
            try:
                os.unlink(temp_path)
            except OSError:
                pass
            raise

    def flush_to_mongo(self) -> None:
        """Snapshot the complete Lingua SQLite brain into MongoDB GridFS after a learning batch."""
        if self.mongo_bucket is None:
            return
        with self.lock:
            self.con.commit()
            fd, snapshot_path = tempfile.mkstemp(prefix="cro-snapshot-", suffix=".sqlite3", dir=str(self.db_path.parent))
            os.close(fd)
            compressed_path = snapshot_path + ".gz"
            try:
                target = sqlite3.connect(snapshot_path)
                try:
                    self.con.backup(target)
                finally:
                    target.close()
                with open(snapshot_path, "rb") as raw, gzip.open(compressed_path, "wb", compresslevel=6) as zipped:
                    shutil.copyfileobj(raw, zipped, length=1024 * 1024)
                with open(compressed_path, "rb") as payload:
                    new_file_id = self.mongo_bucket.upload_from_stream(
                        "lingua-brain.sqlite3.gz",
                        payload,
                        metadata={"kind": "lingua-brain", "format": "sqlite3+gzip", "createdAt": datetime.now(timezone.utc)}
                    )
                previous = self.mongo_db["crobrainstate"].find_one({"_id": "brain"}, {"fileId": 1})
                self.mongo_db["crobrainstate"].update_one(
                    {"_id": "brain"},
                    {"$set": {"fileId": new_file_id, "updatedAt": datetime.now(timezone.utc),
                              "compressedBytes": os.path.getsize(compressed_path)}},
                    upsert=True
                )
                old_file_id = (previous or {}).get("fileId")
                if old_file_id and old_file_id != new_file_id:
                    try:
                        self.mongo_bucket.delete(old_file_id)
                    except Exception:
                        pass
            finally:
                for path in (snapshot_path, compressed_path):
                    try:
                        os.unlink(path)
                    except OSError:
                        pass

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
            if self.knowledge is not None:
                identity_topic = normalize_entity(text)
                resolved_topic = normalize_entity(question_topic(text))
                aliases = {
                    "cro ai": "Cro AI", "cro_ai": "Cro AI", "cro": "Cro AI",
                    "crowdwide": "Crowdwide",
                }
                for alias, canonical in aliases.items():
                    if resolved_topic == alias or normalize_entity(identity_topic) == alias:
                        identity_key = "name" if canonical == "Cro AI" else "platform"
                        row = self.mongo_db["cro_identity"].find_one({"key": identity_key})
                        if row:
                            return Reply(sanitize_public(row["statement"], 1900), ok=True,
                                         kind="identity", confidence="proven")
                topic = question_topic(text)
                styles = ("simple", "detailed", "conversational", "technical")
                style = styles[int(hashlib.sha256(text.lower().encode()).hexdigest(), 16) % len(styles)]
                composed = self.knowledge.compose_answer(text, topic, style=style)
                if composed:
                    return Reply(composed["text"], ok=composed["ok"], kind=composed["kind"],
                                 confidence=composed["confidence"], reasoning=composed["reasoning"])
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
            stats.update(self.learner.stats())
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
