"""Cro's independent, evidence-backed response engine and compact neural model."""
from __future__ import annotations

import ast
import math
import operator
import re
import threading
from collections import Counter
from dataclasses import dataclass, field
from datetime import datetime, timezone

from bson import ObjectId

from .knowledge import (
    DEFINITION_RE, PROPERTY_RE, KnowledgeEngine, normalize_entity, question_topic,
)
from .neural import CompactLanguageModel
from .textutil import sanitize_public


@dataclass
class Reply:
    text: str
    ok: bool = True
    kind: str = "answer"
    confidence: str = "unknown"
    reasoning: list[str] = field(default_factory=list)


_BINARY_OPERATORS = {
    ast.Add: operator.add,
    ast.Sub: operator.sub,
    ast.Mult: operator.mul,
    ast.Div: operator.truediv,
    ast.FloorDiv: operator.floordiv,
    ast.Mod: operator.mod,
    ast.Pow: operator.pow,
}
_UNARY_OPERATORS = {ast.UAdd: operator.pos, ast.USub: operator.neg}
_ANAPHORIC_WORDS = {
    "it", "its", "itself", "they", "them", "their", "theirs", "themselves",
    "this", "that", "those", "these", "he", "she", "him", "her", "his", "hers",
}


def _context_topic(context: str) -> str:
    lines = list(reversed((context or "").splitlines()))
    candidates = [line.split(":", 1)[1].strip() for line in lines if line.lower().startswith("user:")]
    if not candidates:
        candidates = [context]
    for candidate in candidates:
        topic = question_topic(candidate)
        if topic and not (set(topic.split()) & _ANAPHORIC_WORDS):
            return topic
    return ""


def _calculate(text: str) -> str | None:
    expression = re.sub(r"^(?:what is|calculate|compute)\s+", "", text.strip(), flags=re.I)
    expression = expression.rstrip("?").replace("^", "**").replace("×", "*").replace("÷", "/")
    expression = re.sub(r"(?<=\d)\s*[xX]\s*(?=\d)", "*", expression)
    if not re.fullmatch(r"[0-9\s.+*/()%\-]+", expression) or not re.search(r"[+*/%\-]", expression):
        return None

    def evaluate(node):
        if isinstance(node, ast.Expression):
            return evaluate(node.body)
        if isinstance(node, ast.Constant) and isinstance(node.value, (int, float)):
            return node.value
        if isinstance(node, ast.BinOp) and type(node.op) in _BINARY_OPERATORS:
            left, right = evaluate(node.left), evaluate(node.right)
            if isinstance(node.op, ast.Pow) and abs(right) > 10:
                raise ValueError("exponent too large")
            return _BINARY_OPERATORS[type(node.op)](left, right)
        if isinstance(node, ast.UnaryOp) and type(node.op) in _UNARY_OPERATORS:
            return _UNARY_OPERATORS[type(node.op)](evaluate(node.operand))
        raise ValueError("unsupported arithmetic")

    try:
        result = evaluate(ast.parse(expression, mode="eval"))
        if not math.isfinite(float(result)) or abs(result) > 1e15:
            return None
        return str(int(result)) if isinstance(result, float) and result.is_integer() else str(result)
    except (ArithmeticError, SyntaxError, TypeError, ValueError, OverflowError):
        return None


class CroBrain:
    def __init__(self, *, mongo_db=None):
        self.lock = threading.RLock()
        self.mongo_db = mongo_db
        self.knowledge = KnowledgeEngine(mongo_db) if mongo_db is not None else None
        self.model = CompactLanguageModel()
        self.active_model_version = self.model.version
        self._last_batch_id = ""
        if mongo_db is not None:
            self.knowledge.seed_identity()
            self._restore_active_model()

    def _restore_active_model(self) -> None:
        pointer = self.mongo_db["cro_model_state"].find_one({"_id": "language"})
        if not pointer:
            return
        document = self.mongo_db["cro_neural_models"].find_one({"_id": pointer.get("modelId")})
        if not document or document.get("name") != "cro-language":
            raise RuntimeError("The active Cro language-model pointer is missing its model document.")
        if not self.model.restore(document.get("weights") or {}):
            raise RuntimeError("The active Cro language-model weights are invalid.")
        self.active_model_version = str(document.get("version") or self.model.version)
        self._last_batch_id = str((document.get("trainingMetadata") or {}).get("batchId") or "")

    def train_batch(self, texts: list[str], batch_id: str) -> dict:
        """Train a candidate in memory and publish it only after bounded validation."""
        with self.lock:
            if batch_id and batch_id == self._last_batch_id:
                return {"accepted": True, "alreadyPublished": True, "batchId": batch_id}
            candidate, metrics = self.model.train_candidate(texts, batch_id)
            if not metrics.get("accepted"):
                if self.mongo_db is not None:
                    self.mongo_db["cro_model_metrics"].update_one(
                        {"batchId": batch_id},
                        {"$set": {"batchId": batch_id, "modelName": "cro-language",
                                  "version": self.model.version, "metrics": metrics,
                                  "published": False, "createdAt": datetime.now(timezone.utc)}},
                        upsert=True,
                    )
                return metrics
            version = f"cbow-{ObjectId()}"
            model_id = ObjectId()
            metadata = {
                **metrics,
                "batchId": batch_id,
                "trainedAt": datetime.now(timezone.utc),
            }
            if self.mongo_db is not None:
                model_doc = {
                    "_id": model_id,
                    "name": "cro-language",
                    "version": version,
                    "architecture": "cbow-negative-sampling",
                    "weights": candidate.to_document(),
                    "trainingMetadata": metadata,
                    "createdAt": datetime.now(timezone.utc),
                }
                self.mongo_db["cro_neural_models"].insert_one(model_doc)
                self.mongo_db["cro_model_state"].update_one(
                    {"_id": "language"},
                    {"$set": {"modelId": model_id, "version": version,
                              "updatedAt": datetime.now(timezone.utc)}},
                    upsert=True,
                )
                self.mongo_db["cro_model_metrics"].update_one(
                    {"batchId": batch_id},
                    {"$set": {"batchId": batch_id, "modelName": "cro-language",
                              "version": version, "metrics": metrics,
                              "published": True,
                              "createdAt": datetime.now(timezone.utc)}},
                    upsert=True,
                )
            self.model = candidate
            self.active_model_version = version
            self._last_batch_id = batch_id
            return {**metrics, "version": version}

    def converse(self, text: str, *, context: str = "") -> Reply:
        text = (text or "").strip()
        if not text:
            return Reply("Please ask a question.", ok=False, kind="empty")
        arithmetic = _calculate(text)
        if arithmetic is not None:
            return Reply(f"The answer is {arithmetic}.", kind="computed", confidence="computed")

        topic = question_topic(text)
        resolved_question = text
        if context and re.search(r"\b(?:it|they|them|that|this|those|these|he|she|him|her)\b", text, re.I):
            previous_topic = _context_topic(context)
            if previous_topic:
                resolved_question = re.sub(
                    r"\b(?:it|they|them|that|this|those|these|he|she|him|her)\b",
                    previous_topic, text, count=1, flags=re.I,
                )
                topic = question_topic(resolved_question)

        if self.knowledge is not None:
            aliases = {"cro": "name", "cro ai": "name", "cro_ai": "name", "crowdwide": "platform"}
            identity_key = aliases.get(normalize_entity(topic))
            if identity_key:
                identity = self.mongo_db["cro_identity"].find_one({"key": identity_key})
                if identity and identity.get("statement"):
                    return Reply(sanitize_public(identity["statement"], 1900), kind="identity",
                                 confidence="verified-platform")
            answer = self.knowledge.compose_answer(
                resolved_question, topic, similarity=self.model.similarity,
                related_terms=self.model.neighbors, context=context,
            )
            if answer:
                return Reply(answer["text"], ok=answer["ok"], kind=answer["kind"],
                             confidence=answer["confidence"], reasoning=answer["reasoning"])

        return Reply(
            "I don't have enough sourced information to answer that yet.",
            ok=False, kind="unknown", confidence="unknown",
        )

    def summarize(self, text: str) -> Reply:
        sentences = [sentence.strip() for sentence in re.split(r"(?<=[.!?])\s+", text or "") if sentence.strip()]
        if not sentences:
            return Reply("I couldn't find anything to summarize.", ok=False, kind="summary")
        terms = Counter(re.findall(r"[a-z0-9]+", (text or "").lower()))
        ranked = sorted(
            enumerate(sentences),
            key=lambda item: (
                sum(terms[token] for token in re.findall(r"[a-z0-9]+", item[1].lower())),
                -item[0],
            ),
            reverse=True,
        )
        selected = sorted((index, sentence) for index, sentence in ranked[:min(3, len(ranked))])
        body = " ".join(sentence for _, sentence in selected)
        key_terms = [term for term, _ in terms.most_common(5) if len(term) > 2]
        if key_terms:
            body += "\n\nKey terms: " + ", ".join(key_terms)
        return Reply(sanitize_public(body), kind="summary", confidence="extractive")

    def rephrase(self, text: str) -> Reply:
        sentences = [sentence.strip() for sentence in re.split(r"(?<=[.!?])\s+", text or "") if sentence.strip()]
        if not sentences:
            return Reply("I couldn't find anything to rephrase.", ok=False, kind="rephrase")
        return Reply("In simpler terms: " + sanitize_public(sentences[0]), kind="rephrase",
                     confidence="extractive")

    def check_claims(self, text: str) -> Reply:
        if self.knowledge is None:
            return Reply("I don't have sourced claims to check yet.", ok=False, kind="check")
        claims = []
        for sentence in re.split(r"(?<=[.!?])\s+", text or ""):
            match = DEFINITION_RE.match(sentence.strip()) or PROPERTY_RE.match(sentence.strip())
            if match:
                claims.append(match)
        if not claims:
            return Reply("I couldn't identify a simple factual claim to check.", ok=False, kind="check")

        reported, conflicting, unknown = [], [], 0
        for match in claims[:8]:
            subject = normalize_entity(match.group("subject"))
            relation = "is" if match.re == DEFINITION_RE else normalize_entity(match.group("relation"))
            polarity = "negative" if match.groupdict().get("negation") or relation == "cannot" else "positive"
            if relation == "cannot":
                relation = "can"
            obj = normalize_entity(match.group("object"))
            rows = list(self.mongo_db["cro_facts"].find(
                {"subjectKey": subject, "predicate": relation},
                {"statement": 1, "object": 1, "polarity": 1, "claimStatus": 1, "sourceIds": 1},
            ).limit(10))
            same = [row for row in rows if row.get("object") == obj and row.get("polarity", "positive") == polarity]
            if same and any(row.get("claimStatus") == "conflicting" for row in same):
                conflicting.append(sentence.strip())
            elif same:
                reported.append(sentence.strip())
            elif rows:
                conflicting.append(sentence.strip())
            else:
                unknown += 1
        lines = []
        if reported:
            lines.append("Unverified public posts also report: " + " ".join(reported[:3]))
        if conflicting:
            lines.append("This claim conflicts with other unverified reports: " + " ".join(conflicting[:3]))
        if unknown:
            lines.append(f"I found no sourced information for {unknown} claim(s).")
        return Reply("\n".join(lines), ok=bool(reported or conflicting), kind="check",
                     confidence="reported" if reported else "uncertain" if conflicting else "unknown")

    def known(self, term: str) -> bool:
        return bool(self.knowledge and self.knowledge.retrieve(
            term, limit=1, similarity=self.model.similarity, related_terms=self.model.neighbors,
        ))

    def describe(self, term: str, seed: int | None = None) -> str:
        if not self.knowledge:
            return ""
        facts = self.knowledge.retrieve(
            term, limit=8, similarity=self.model.similarity, related_terms=self.model.neighbors,
        )
        if not facts:
            return ""
        return " ".join(str(fact.get("statement") or "") for fact in facts[:4])

    def examples(self, term: str) -> list[str]:
        if not self.knowledge:
            return []
        facts = self.knowledge.retrieve(term, limit=12)
        return list(dict.fromkeys(str(fact.get("object") or "") for fact in facts if fact.get("object")))

    def topics(self) -> list[str]:
        if not self.knowledge:
            return []
        return self.mongo_db["cro_facts"].distinct("subjectKey")

    def generate(self, prompt: str, *, seed: int | None = None, max_tokens: int = 28) -> str:
        with self.lock:
            return self.model.generate(prompt, seed=seed, max_tokens=max_tokens)

    def stats(self) -> dict:
        facts = self.mongo_db["cro_facts"].count_documents({}) if self.mongo_db is not None else 0
        return {
            "facts": facts,
            "asserted_facts": facts,
            "documents": self.model.documents_seen,
            "tokens_seen": self.model.tokens_seen,
            "vocabulary": len(self.model.vocabulary),
            "parameters": len(self.model.vocabulary) * (2 * 16 + 1),
            "version": self.active_model_version,
        }
