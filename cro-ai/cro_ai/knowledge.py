"""MongoDB knowledge extraction and evidence-backed answer composition."""
from __future__ import annotations

import hashlib
import re
from datetime import datetime, timezone
from typing import Any

from bson import ObjectId

from .textutil import clean_for_learning, sanitize_public


ENTITY_RE = re.compile(r"\b[A-Z][A-Za-z0-9]*(?:[\s_-]+[A-Z][A-Za-z0-9]*)*\b")
QUESTION_SENTENCE_RE = re.compile(
    r"^\s*(?:what|who|where|when|why|how|which|can|could|would|will|do|does|did|"
    r"is|are|was|were)\b",
    re.I,
)
QUESTION_STOP_WORDS = {
    "a", "an", "and", "are", "about", "can", "could", "did", "do", "does", "for", "how",
    "into", "is", "it", "me", "of", "on", "or", "the", "that", "this", "to", "was", "were",
    "what", "when", "where", "which", "who", "why", "will", "would",
}
DEFINITION_RE = re.compile(
    r"^\s*(?P<subject>[A-Za-z][A-Za-z0-9 _-]{1,79})\s+(?:is|are|means|refers to)\s+"
    r"(?P<object>[^.!?]{3,240})[.!?]?$", re.I,
)
PROPERTY_RE = re.compile(
    r"^\s*(?P<subject>[A-Za-z][A-Za-z0-9 _-]{1,79})\s+(?P<relation>has|have|uses|can|cannot|contain[s]?|eat[s]?|communicate[s]?|work[s]?)\s+"
    r"(?P<object>[^.!?]{3,240})[.!?]?$", re.I,
)


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


def normalize_entity(value: str) -> str:
    value = re.sub(r"[_-]+", " ", value or "", flags=re.I)
    value = re.sub(r"\s+", " ", value).strip(" ?!.")
    value = re.sub(r"^(?:the|a|an)\s+", "", value, flags=re.I)
    return value.lower()


def display_entity(value: str) -> str:
    value = normalize_entity(value)
    return " ".join(word.capitalize() if len(word) > 1 else word.upper() for word in value.split())


def question_topic(text: str) -> str:
    text = re.sub(
        r"^(?:please\s+)?(?:what\s+(?:is|are|does|do|did)|who\s+(?:is|are)|where\s+(?:is|are)|"
        r"when\s+(?:did|was|is)|why\s+(?:can|could|do|does|did|is|are|will|would)|"
        r"how\s+(?:do|does|did|is|are|can|could|will|would)|"
        r"can\s+you|could\s+you|would\s+you|define|explain|tell\s+me\s+(?:all\s+)?about)\b",
        "", text or "", flags=re.I,
    )
    text = re.sub(r"^(?:me\s+)?(?:what\s+you\s+know\s+about)\b", "", text, flags=re.I)
    return normalize_entity(text)


def question_kind(text: str) -> str:
    text = (text or "").strip().lower()
    if text.startswith("what is") or text.startswith("what are") or text.startswith("define"):
        return "define"
    if text.startswith("who "):
        return "who"
    if text.startswith("where "):
        return "where"
    if text.startswith("when "):
        return "when"
    if text.startswith("why "):
        return "why"
    if text.startswith("how "):
        return "how"
    if text.startswith("compare ") or " compare " in f" {text} ":
        return "compare"
    if text.startswith("tell me about") or text.startswith("explain"):
        return "explain"
    return "general"


class KnowledgeEngine:
    def __init__(self, db):
        self.db = db
        self.ensure_collections()

    def ensure_collections(self) -> None:
        concepts = self.db["cro_concepts"]
        facts = self.db["cro_facts"]
        relationships = self.db["cro_relationships"]
        sources = self.db["cro_sources"]
        events = self.db["cro_learning_events"]
        jobs = self.db["cro_learning_jobs"]
        identity = self.db["cro_identity"]
        models = self.db["cro_neural_models"]
        examples = self.db["cro_training_examples"]
        metrics = self.db["cro_model_metrics"]
        versions = self.db["cro_knowledge_versions"]
        concepts.create_index([("key", 1)], unique=True)
        concepts.create_index([("aliases", 1)])
        facts.create_index([("key", 1)], unique=True)
        facts.create_index([("subjectKey", 1), ("confidence", -1), ("updatedAt", -1)])
        facts.create_index([("sourceIds", 1)])
        relationships.create_index([("key", 1)], unique=True)
        relationships.create_index([("subjectKey", 1), ("predicate", 1), ("objectKey", 1)])
        sources.create_index([("sourceType", 1), ("sourceId", 1)], unique=True)
        sources.create_index([("status", 1), ("updatedAt", -1)])
        events.create_index([("createdAt", -1)])
        jobs.create_index([("sourceType", 1), ("sourceId", 1)], unique=True)
        jobs.create_index([("status", 1), ("updatedAt", -1)])
        identity.create_index([("key", 1)], unique=True)
        models.create_index([("name", 1), ("version", 1)], unique=True)
        examples.create_index([("split", 1), ("intent", 1)])
        metrics.create_index([("modelName", 1), ("createdAt", -1)])
        versions.create_index([("version", 1)], unique=True)

    def seed_identity(self) -> None:
        facts = [
            ("name", "Cro AI", "Cro AI is the AI assistant on Crowdwide."),
            ("role", "assistant", "Cro AI answers questions, summarizes eligible content, and drafts posts, articles and polls."),
            ("foundation", "LINGUA", "Cro AI uses the existing LINGUA language engine for linguistic structure and generation."),
            ("limitations", "evidence", "Cro AI does not invent factual knowledge and does not verify ordinary user claims."),
            ("platform", "Crowdwide", "Crowdwide is a social discovery platform built around communities and curiosity rather than follower counts. People share posts and articles, run polls, join open or private communities, chat one-to-one or in groups, and use a For You feed designed to surface new voices and communities."),
            ("approval", "human review", "Cro's drafts and autonomous posts require the member or admin approval defined by Crowdwide policy."),
        ]
        now = utcnow()
        for key, value, statement in facts:
            self.db["cro_identity"].update_one(
                {"key": key},
                {"$set": {"key": key, "value": value, "statement": statement, "verified": True,
                          "source": "verified-platform", "updatedAt": now}},
                upsert=True,
            )

    def remove_source_knowledge(self, source_type: str, source_id: ObjectId) -> int:
        source_key = str(source_id)
        ids = [ObjectId(source_key)] if re.fullmatch(r"[a-f0-9]{24}", source_key, re.I) else []
        removed = 0
        for collection in ("cro_facts", "cro_relationships"):
            row = self.db[collection].update_many(
                {"sourceIds": {"$in": ids}},
                {"$pull": {"sourceIds": {"$in": ids}}, "$set": {"updatedAt": utcnow()}},
            )
            removed += row.modified_count
        self.db["cro_facts"].delete_many({"sourceIds": {"$size": 0}})
        self.db["cro_relationships"].delete_many({"sourceIds": {"$size": 0}})
        return removed

    def extract(self, text: str, source_type: str, source_id: ObjectId, author: ObjectId | None = None,
                evidence: str = "user-generated") -> dict:
        cleaned = clean_for_learning(text, min_chars=10)
        if not cleaned:
            return {"concepts": 0, "facts": 0, "relationships": 0}
        digest = hashlib.sha256(cleaned.encode("utf-8")).hexdigest()
        now = utcnow()
        source_key = str(source_id)
        source = self.db["cro_sources"].find_one({"sourceType": source_type, "sourceId": source_id})
        if source and source.get("contentHash") == digest:
            return {"concepts": 0, "facts": 0, "relationships": 0, "unchanged": True}

        self.remove_source_knowledge(source_type, source_id)
        concepts = facts = relationships = 0
        for raw_sentence in re.split(r"(?<=[.!?])\s+", cleaned):
            sentence = raw_sentence.strip()
            if sentence.endswith("?") or QUESTION_SENTENCE_RE.match(sentence):
                continue
            match = DEFINITION_RE.match(sentence) or PROPERTY_RE.match(sentence)
            if not match:
                continue
            subject = normalize_entity(match.group("subject"))
            if not subject:
                continue
            object_text = normalize_entity(match.group("object"))
            relation = "is" if match.re == DEFINITION_RE else normalize_entity(match.group("relation"))
            if not object_text:
                continue
            subject_display = display_entity(subject)
            object_display = display_entity(object_text)
            concept_key = subject
            if not self.db["cro_concepts"].find_one({"key": concept_key}):
                concepts += 1
            self.db["cro_concepts"].update_one(
                {"key": concept_key},
                {"$set": {"key": concept_key, "name": subject_display, "aliases": [subject, subject.replace(" ", "_")],
                          "updatedAt": now},
                 "$setOnInsert": {"createdAt": now}},
                upsert=True,
            )
            object_key = object_text
            if not self.db["cro_concepts"].find_one({"key": object_key}):
                concepts += 1
            self.db["cro_concepts"].update_one(
                {"key": object_key},
                {"$set": {"key": object_key, "name": object_display, "aliases": [object_text],
                          "updatedAt": now},
                 "$setOnInsert": {"createdAt": now}},
                upsert=True,
            )
            fact_key = f"{subject}|{relation}|{object_text}"
            fact_doc = {
                "key": fact_key, "subjectKey": subject, "predicate": relation, "object": object_text,
                "statement": sentence[:500], "evidence": evidence,
                "confidence": 0.35 if evidence == "user-generated" else 0.65,
                "authorId": author, "updatedAt": now,
            }
            result = self.db["cro_facts"].update_one(
                {"key": fact_key},
                {"$set": fact_doc,
                 "$addToSet": {"sourceIds": source_id},
                 "$setOnInsert": {"createdAt": now}},
                upsert=True,
            )
            facts += 1 if result.upserted_id else 0
            relationship_key = f"{subject}|{relation}|{object_text}"
            relationship = self.db["cro_relationships"].update_one(
                {"key": relationship_key},
                {"$set": {"key": relationship_key, "subjectKey": subject, "predicate": relation,
                          "objectKey": object_text, "updatedAt": now},
                 "$addToSet": {"sourceIds": source_id},
                 "$setOnInsert": {"createdAt": now}},
                upsert=True,
            )
            relationships += 1 if relationship.upserted_id else 0

        self.db["cro_sources"].update_one(
            {"sourceType": source_type, "sourceId": source_id},
            {"$set": {"sourceType": source_type, "sourceId": source_id, "contentHash": digest,
                      "status": "processed", "authorId": author, "evidence": evidence,
                      "processedAt": now, "updatedAt": now}},
            upsert=True,
        )
        self.db["cro_learning_events"].insert_one({
            "kind": "processed", "sourceType": source_type, "sourceId": source_id,
            "concepts": concepts, "facts": facts, "relationships": relationships,
            "contentHash": digest, "createdAt": now,
        })
        return {"concepts": concepts, "facts": facts, "relationships": relationships}

    def mark_unavailable(self, source_type: str, source_id: ObjectId) -> None:
        self.remove_source_knowledge(source_type, source_id)
        self.db["cro_sources"].update_one(
            {"sourceType": source_type, "sourceId": source_id},
            {"$set": {"status": "obsolete", "obsoleteAt": utcnow(), "updatedAt": utcnow()}},
            upsert=True,
        )

    def retrieve(self, topic: str, limit: int = 8) -> list[dict]:
        key = normalize_entity(topic)
        if not key:
            return []
        candidates = list(self.db["cro_facts"].find(
            {"$or": [{"subjectKey": key}, {"object": key}]},
            {"statement": 1, "subjectKey": 1, "predicate": 1, "object": 1, "confidence": 1,
             "evidence": 1, "sourceIds": 1},
        ).sort([("confidence", -1), ("updatedAt", -1)]).limit(limit))
        if not candidates:
            terms = [term for term in re.sub(r"\W+", " ", key).split()
                     if term not in QUESTION_STOP_WORDS and len(term) > 1]
            if terms:
                candidates = list(self.db["cro_facts"].find(
                    {"subjectKey": {"$in": terms}},
                    {"statement": 1, "subjectKey": 1, "predicate": 1, "object": 1,
                     "confidence": 1, "evidence": 1, "sourceIds": 1},
                ).sort([("confidence", -1), ("updatedAt", -1)]).limit(limit))
        return candidates

    def compose_answer(self, question: str, topic: str | None = None, style: str = "simple") -> dict | None:
        topic = topic or question_topic(question)
        facts = self.retrieve(topic)
        if not facts:
            return None
        unique = []
        seen = set()
        for fact in facts:
            statement = sanitize_public(str(fact.get("statement") or ""), 500).strip()
            if (statement and not statement.endswith("?")
                    and not QUESTION_SENTENCE_RE.match(statement)
                    and statement.lower() not in seen):
                seen.add(statement.lower())
                unique.append(fact)
        if not unique:
            return None
        kind = question_kind(question)
        name = display_entity(topic)
        if kind == "why":
            prefix = f"Based on the information Cro has for {name}"
        elif kind == "how":
            prefix = f"Here is what Cro's information says about how {name} works"
        elif kind in {"who", "where", "when"}:
            prefix = f"Here is what the available evidence says about {name}"
        else:
            prefix = f"Here is what Cro has learned about {name}"
        statements = [str(fact["statement"]) for fact in unique[:6]]
        if style == "detailed":
            text = prefix + ":\n" + "\n".join(f"- {statement}" for statement in statements)
        elif style == "conversational":
            text = prefix + ". " + " ".join(statements)
        elif style == "technical":
            text = prefix + ". " + " | ".join(statements)
        else:
            text = prefix + ". " + " ".join(statements[:3])
        confidence = max(float(fact.get("confidence") or 0) for fact in unique)
        evidence = "reported by a source, not verified" if confidence < 0.5 else "stated in extracted knowledge"
        return {"text": sanitize_public(text, 1900), "ok": True, "kind": "knowledge",
                "confidence": evidence, "reasoning": ["retrieved evidence-backed MongoDB facts"]}
