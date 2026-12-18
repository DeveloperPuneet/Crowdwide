"""Everything Cro AI reads from and writes to Crowdwide's MongoDB.

Reads: public posts and comments (to learn from and to give context), the Cro AI account, site word limits.
Writes: only its own collections - `crojobs` (requests waiting for Cro), `croactions` (what Cro proposes to
publish) and `crostates` (a heartbeat the website shows). Cro never writes posts or comments directly: the website
publishes approved actions through its normal code, so counts, notifications and search all stay correct.

Collection names match the Mongoose models in src/models/CroJob.js, CroAction.js and CroState.js.
"""
from __future__ import annotations

import re
import hashlib
from datetime import datetime, timedelta, timezone
from typing import Any, Iterable

from bson import ObjectId
from pymongo import ASCENDING, DESCENDING, ReturnDocument
from .knowledge import KnowledgeEngine

DEFAULT_POST_WORDS = 60
DEFAULT_ARTICLE_WORDS = 300


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


def oid(value: Any) -> ObjectId | None:
    if isinstance(value, ObjectId):
        return value
    try:
        return ObjectId(str(value))
    except Exception:
        return None


class Store:
    def __init__(self, db):
        self.db = db
        self.users = db["users"]
        self.posts = db["posts"]
        self.comments = db["comments"]
        self.communities = db["communities"]
        self.jobs = db["crojobs"]
        self.actions = db["croactions"]
        self.state = db["crostates"]
        self.conversations = db["croconversations"]
        self.settings = db["sitesettings"]
        self.training_examples = db["cro_training_examples"]
        self._cro_id: ObjectId | None = None
        self.db["crolearnedsources"].create_index([("kind", ASCENDING), ("sourceId", ASCENDING)], unique=True)
        self.db["crolearnedsources"].create_index([("learnedAt", DESCENDING)])
        self.db["cro_learning_checkpoints"].create_index([("kind", ASCENDING)], unique=True)
        self.training_examples.create_index(
            [("sourceType", ASCENDING), ("sourceId", ASCENDING)], unique=True, sparse=True,
        )
        self.training_examples.create_index([("status", ASCENDING), ("createdAt", ASCENDING)])
        self.knowledge = KnowledgeEngine(db)
        self.knowledge.seed_identity()

    # ------------------------------------------------------------------ the Cro AI account
    def cro_user_id(self, email: str) -> ObjectId | None:
        """The website creates the account at start-up; until it exists there is nothing to answer as."""
        if self._cro_id:
            return self._cro_id
        user = self.users.find_one({"email": email.lower(), "isBot": True}, {"_id": 1})
        if user:
            self._cro_id = user["_id"]
        return self._cro_id

    # ------------------------------------------------------------------ job queue
    def claim_job(self, max_attempts: int = 3, lock_seconds: int = 180) -> dict | None:
        now = utcnow()
        return self.jobs.find_one_and_update(
            {
                "attempts": {"$lt": max_attempts},
                "$or": [{"status": "pending"}, {"status": "processing", "lockedUntil": {"$lt": now}}],
            },
            {"$set": {"status": "processing", "lockedUntil": now + timedelta(seconds=lock_seconds), "updatedAt": now},
             "$inc": {"attempts": 1}},
            sort=[("createdAt", ASCENDING)],
            return_document=ReturnDocument.AFTER,
        )

    def finish_job(self, job_id: ObjectId, status: str, *, action_id: ObjectId | None = None, error: str = "") -> None:
        update: dict[str, Any] = {"status": status, "updatedAt": utcnow(), "lockedUntil": None}
        if action_id:
            update["action"] = action_id
        if error:
            update["error"] = error[:500]
        self.jobs.update_one({"_id": job_id}, {"$set": update})

    def fail_exhausted_jobs(self, max_attempts: int = 3) -> int:
        """Jobs whose lock ran out after the last allowed attempt would otherwise sit in 'processing' forever."""
        now = utcnow()
        result = self.jobs.update_many(
            {"status": "processing", "attempts": {"$gte": max_attempts}, "lockedUntil": {"$lt": now}},
            {"$set": {"status": "failed", "error": "Cro AI could not finish this request.", "updatedAt": now}},
        )
        return result.modified_count

    def pending_job_count(self) -> int:
        return self.jobs.count_documents({"status": {"$in": ["pending", "processing"]}})

    # ------------------------------------------------------------------ actions
    def insert_action(self, doc: dict) -> ObjectId:
        now = utcnow()
        doc = {**doc, "status": doc.get("status", "proposed"), "createdAt": now, "updatedAt": now, "__v": 0}
        return self.actions.insert_one(doc).inserted_id

    def has_open_action(self, *, origin: str, mode: str = "self") -> bool:
        return self.actions.count_documents(
            {"origin": origin, "mode": mode, "status": {"$in": ["proposed", "approved", "publishing"]}}) > 0

    def last_action_time(self, *, origin: str) -> datetime | None:
        doc = self.actions.find_one({"origin": origin}, {"createdAt": 1}, sort=[("createdAt", DESCENDING)])
        return doc["createdAt"] if doc else None

    # ------------------------------------------------------------------ reading content for replies
    def get_post(self, post_id) -> dict | None:
        pid = oid(post_id)
        if not pid:
            return None
        post = self.posts.find_one({"_id": pid})
        if post:
            post["_authorName"] = self._name(post.get("author"))
        return post

    def get_comment(self, comment_id) -> dict | None:
        cid = oid(comment_id)
        if not cid:
            return None
        comment = self.comments.find_one({"_id": cid})
        if comment:
            comment["_authorName"] = self._name(comment.get("author"))
        return comment

    def _name(self, user_id) -> str:
        user = self.users.find_one({"_id": user_id}, {"name": 1}) if user_id else None
        return (user or {}).get("name") or "a member"

    def comment_chain(self, comment: dict, depth: int = 3) -> list[dict]:
        """The comment being answered plus up to `depth` ancestors, oldest first."""
        chain = [comment]
        current = comment
        for _ in range(depth):
            parent_id = current.get("parent")
            parent = self.comments.find_one({"_id": parent_id}) if parent_id else None
            if not parent:
                break
            chain.append(parent)
            current = parent
        chain.reverse()
        return chain

    # ------------------------------------------------------------------ chat history
    def conversation_context(self, conversation_id, limit: int = 3) -> list[dict[str, str]]:
        cid = oid(conversation_id)
        if not cid:
            return []
        row = self.conversations.find_one({"_id": cid}, {"messages": 1}) or {}
        messages = row.get("messages") or []
        users_by_job = {}
        pending_legacy = []
        pairs = []
        for message in messages:
            job_id = str(message.get("job")) if message.get("job") else ""
            if message.get("role") == "user":
                if job_id:
                    users_by_job[job_id] = message
                else:
                    pending_legacy.append(message)
                continue
            if message.get("role") != "assistant":
                continue
            if job_id:
                question = users_by_job.pop(job_id, None)
            else:
                question = pending_legacy.pop(0) if pending_legacy else None
            if question and question.get("content") and message.get("content"):
                pairs.append({
                    "question": short(question["content"], 300),
                    "answer": short(message["content"], 500),
                })
        safe_limit = max(0, int(limit))
        return pairs[-safe_limit:] if safe_limit else []

    def append_assistant_message(self, conversation_id, text: str, confidence: str = "",
                                 job_id=None) -> None:
        cid = oid(conversation_id)
        if not cid:
            return
        message = {"_id": ObjectId(), "role": "assistant", "content": text[:4000],
                   "confidence": confidence[:60], "createdAt": utcnow()}
        if job_id and (parsed_job_id := oid(job_id)):
            message["job"] = parsed_job_id
        self.conversations.update_one(
            {"_id": cid},
            {"$push": {"messages": {"$each": [message], "$slice": -200}},
             "$set": {"updatedAt": utcnow()}}
        )

    # ------------------------------------------------------------------ what Cro may learn from
    def _excluded_author_ids(self) -> list[ObjectId]:
        """Authors whose content is never learned: opted out, followers-only profiles, other bots."""
        rows = self.users.find(
            {"$or": [{"croAiOptOut": True}, {"privacy": "followers"}, {"isBot": True}]}, {"_id": 1})
        return [row["_id"] for row in rows]

    def _private_community_ids(self) -> list[ObjectId]:
        return [row["_id"] for row in self.communities.find({"isPrivate": True}, {"_id": 1})]

    def source_is_eligible(self, kind: str, source_id) -> dict | None:
        """Recheck visibility and opt-out immediately before a source is learned."""
        author_filter = {"$nin": self._excluded_author_ids()}
        public_community_filter = {"$nin": self._private_community_ids()}
        if kind == "posts":
            return self.posts.find_one({
                "_id": source_id, "status": "published",
                "type": {"$in": ["post", "article", "poll"]},
                "author": author_filter, "community": public_community_filter,
                "body": {"$type": "string", "$ne": ""},
            })
        if kind == "comments":
            comment = self.comments.find_one({
                "_id": source_id, "author": author_filter,
                "body": {"$type": "string", "$ne": ""},
            })
            if not comment:
                return None
            parent = self.posts.find_one({
                "_id": comment.get("post"), "status": "published",
                "author": author_filter, "community": public_community_filter,
            })
            return comment if parent else None
        return None

    def learnable_posts(self, since: datetime | None, limit: int, newest_first: bool = False) -> list[dict]:
        query: dict[str, Any] = {
            "status": "published",
            "type": {"$in": ["post", "article", "poll"]},
            "author": {"$nin": self._excluded_author_ids()},
            "community": {"$nin": self._private_community_ids()},
            "body": {"$type": "string", "$ne": ""},
        }
        if since:
            query["createdAt"] = {"$gt": since}
        order = DESCENDING if newest_first else ASCENDING
        rows = list(self.posts.find(query, {"body": 1, "createdAt": 1, "updatedAt": 1, "revision": 1,
                                            "hashtags": 1, "type": 1, "poll": 1, "author": 1})
                    .sort("createdAt", order).limit(limit))
        if newest_first:
            rows.reverse()
        return rows

    def learnable_comments(self, since: datetime | None, limit: int, newest_first: bool = False) -> list[dict]:
        query: dict[str, Any] = {
            "author": {"$nin": self._excluded_author_ids()},
            "body": {"$type": "string", "$ne": ""},
        }
        if since:
            query["createdAt"] = {"$gt": since}
        order = DESCENDING if newest_first else ASCENDING
        rows = list(self.comments.find(query, {"body": 1, "createdAt": 1, "updatedAt": 1, "post": 1, "author": 1})
                    .sort("createdAt", order).limit(limit))
        if newest_first:
            rows.reverse()
        if not rows:
            return rows
        # A comment is only as public as the post it sits on.
        post_ids = list({row["post"] for row in rows if row.get("post")})
        ok = {row["_id"] for row in self.posts.find(
            {"_id": {"$in": post_ids}, "status": "published",
             "author": {"$nin": self._excluded_author_ids()},
             "community": {"$nin": self._private_community_ids()}}, {"_id": 1})}
        return [row for row in rows if row.get("post") in ok]

    def initialize_post_backfill(self, maximum: int) -> dict:
        checkpoint = self.db["cro_learning_checkpoints"].find_one({"kind": "posts"})
        if checkpoint:
            return checkpoint
        rows = self.learnable_posts(None, maximum, newest_first=True) if maximum > 0 else []
        if rows:
            first = rows[0]
            checkpoint = {
                "kind": "posts", "complete": False,
                "createdAt": first.get("createdAt"),
                "updatedAt": utcnow(),
            }
        else:
            checkpoint = {"kind": "posts", "complete": True, "updatedAt": utcnow()}
        self.db["cro_learning_checkpoints"].update_one(
            {"kind": "posts"}, {"$setOnInsert": checkpoint}, upsert=True,
        )
        return self.db["cro_learning_checkpoints"].find_one({"kind": "posts"}) or checkpoint

    def post_backfill_slice(self, checkpoint: dict, limit: int) -> list[dict]:
        query: dict[str, Any] = {
            "status": "published",
            "type": {"$in": ["post", "article", "poll"]},
            "author": {"$nin": self._excluded_author_ids()},
            "community": {"$nin": self._private_community_ids()},
            "body": {"$type": "string", "$ne": ""},
        }
        if checkpoint.get("createdAt"):
            if checkpoint.get("sourceId"):
                query["$or"] = [
                    {"createdAt": {"$gt": checkpoint["createdAt"]}},
                    {"createdAt": checkpoint["createdAt"], "_id": {"$gt": checkpoint["sourceId"]}},
                ]
            else:
                query["createdAt"] = {"$gte": checkpoint["createdAt"]}
        return list(self.posts.find(
            query, {"body": 1, "createdAt": 1, "updatedAt": 1, "revision": 1,
                    "hashtags": 1, "type": 1, "poll": 1, "author": 1},
        ).sort([("createdAt", ASCENDING), ("_id", ASCENDING)]).limit(limit))

    def advance_post_backfill(self, last_row: dict | None, *, complete: bool = False) -> None:
        update: dict[str, Any] = {"updatedAt": utcnow(), "complete": complete}
        if last_row:
            update.update(createdAt=last_row.get("createdAt"), sourceId=last_row.get("_id"))
        self.db["cro_learning_checkpoints"].update_one(
            {"kind": "posts"}, {"$set": update}, upsert=True,
        )

    def initialize_post_edit_checkpoint(self) -> dict:
        checkpoint = self.db["cro_learning_checkpoints"].find_one({"kind": "posts-edits"})
        if checkpoint:
            return checkpoint
        now = utcnow()
        self.db["cro_learning_checkpoints"].update_one(
            {"kind": "posts-edits"},
            {"$setOnInsert": {"kind": "posts-edits", "cursorAt": now, "updatedAt": now}},
            upsert=True,
        )
        return self.db["cro_learning_checkpoints"].find_one({"kind": "posts-edits"}) or {
            "kind": "posts-edits", "cursorAt": now,
        }

    def edited_posts_slice(self, checkpoint: dict, created_before: datetime, limit: int) -> list[dict]:
        query: dict[str, Any] = {
            "status": "published",
            "type": {"$in": ["post", "article", "poll"]},
            "author": {"$nin": self._excluded_author_ids()},
            "community": {"$nin": self._private_community_ids()},
            "body": {"$type": "string", "$ne": ""},
            "createdAt": {"$lte": created_before},
        }
        if checkpoint.get("sourceId"):
            query["$or"] = [
                {"updatedAt": {"$gt": checkpoint["cursorAt"]}},
                {"updatedAt": checkpoint["cursorAt"], "_id": {"$gt": checkpoint["sourceId"]}},
            ]
        else:
            query["updatedAt"] = {"$gt": checkpoint["cursorAt"]}
        return list(self.posts.find(
            query, {"body": 1, "createdAt": 1, "updatedAt": 1, "revision": 1,
                    "hashtags": 1, "type": 1, "poll": 1, "author": 1},
        ).sort([("updatedAt", ASCENDING), ("_id", ASCENDING)]).limit(limit))

    def advance_post_edit_checkpoint(self, last_row: dict) -> None:
        self.db["cro_learning_checkpoints"].update_one(
            {"kind": "posts-edits"},
            {"$set": {"cursorAt": last_row.get("updatedAt") or last_row["createdAt"],
                      "sourceId": last_row["_id"], "updatedAt": utcnow()}},
            upsert=True,
        )

    def learned_source_count(self, kind: str) -> int:
        return self.db["crolearnedsources"].count_documents({"kind": kind})

    def cold_start_floor(self, n: int) -> datetime:
        """Creation time of the n-th newest public post: a fresh database learns from there forward, not all history."""
        if n <= 0:
            return utcnow()
        rows = list(self.posts.find({"status": "published", "author": {"$nin": self._excluded_author_ids()},
                                    "community": {"$nin": self._private_community_ids()}},
                                    {"createdAt": 1}).sort("createdAt", DESCENDING).skip(n - 1).limit(1))
        return (rows[0]["createdAt"] - timedelta(milliseconds=1)) if rows else datetime(1970, 1, 1, tzinfo=timezone.utc)

    def trending_hashtags(self, days: int = 7, limit: int = 8, min_uses: int = 2) -> list[tuple[str, int]]:
        since = utcnow() - timedelta(days=days)
        pipeline = [
            {"$match": {"status": "published", "createdAt": {"$gte": since},
                        "author": {"$nin": self._excluded_author_ids()},
                        "community": {"$nin": self._private_community_ids()}}},
            {"$unwind": "$hashtags"},
            {"$group": {"_id": "$hashtags", "n": {"$sum": 1}}},
            {"$match": {"n": {"$gte": min_uses}}},
            {"$sort": {"n": -1, "_id": 1}},
            {"$limit": limit},
        ]
        return [(row["_id"], row["n"]) for row in self.posts.aggregate(pipeline)]

    def word_limits(self) -> dict[str, int]:
        doc = self.settings.find_one({}) or {}
        return {"post": int(doc.get("postWordLimit") or DEFAULT_POST_WORDS),
                "article": int(doc.get("articleWordLimit") or DEFAULT_ARTICLE_WORDS)}

    def community_name(self, community_id) -> str:
        cid = oid(community_id)
        row = self.communities.find_one({"_id": cid}, {"name": 1}) if cid else None
        return (row or {}).get("name", "")

    # ------------------------------------------------------------------ source provenance for learned material
    def record_learned_sources(self, kind: str, rows: list[dict]) -> None:
        """Keep provenance in MongoDB without copying private source text into a second collection."""
        now = utcnow()
        for row in rows:
            source_id = row.get("_id")
            if not source_id:
                continue
            self.db["crolearnedsources"].update_one(
                {"kind": kind, "sourceId": source_id},
                {"$set": {"kind": kind, "sourceId": source_id, "author": row.get("author"),
                          "postId": row.get("post") if kind == "comments" else source_id,
                          "sourceCreatedAt": row.get("createdAt"), "learnedAt": now}},
                upsert=True,
            )

    def learning_watermark(self, kind: str) -> datetime | None:
        row = self.db["cro_learning_checkpoints"].find_one({"kind": f"watermark-{kind}"})
        return row.get("createdAt") if row else None

    def set_learning_watermark(self, kind: str, value: datetime) -> None:
        self.db["cro_learning_checkpoints"].update_one(
            {"kind": f"watermark-{kind}"},
            {"$set": {"kind": f"watermark-{kind}", "createdAt": value, "updatedAt": utcnow()}},
            upsert=True,
        )

    def queue_training_example(self, kind: str, source_id: ObjectId, author, text: str) -> bool:
        digest = hashlib.sha256(text.encode("utf-8")).hexdigest()
        existing = self.training_examples.find_one({"sourceType": kind, "sourceId": source_id})
        if existing and existing.get("contentHash") == digest:
            return False
        if existing and existing.get("status") in {"trained", "processing"}:
            self.request_learning_rebuild("source-updated-after-training")
        now = utcnow()
        self.training_examples.update_one(
            {"sourceType": kind, "sourceId": source_id},
            {"$set": {
                "sourceType": kind, "sourceId": source_id, "authorId": author,
                "contentHash": digest, "text": text, "status": "queued",
                "attempts": 0, "retryAt": None, "lockUntil": None, "updatedAt": now,
            }, "$setOnInsert": {"createdAt": now}},
            upsert=True,
        )
        return True

    def claim_training_examples(self, limit: int = 4, max_attempts: int = 3,
                                lock_seconds: int = 180) -> list[dict]:
        now = utcnow()
        self.training_examples.update_many(
            {"status": "processing", "attempts": {"$gte": max_attempts}, "lockUntil": {"$lt": now}},
            {"$set": {"status": "failed", "error": "Cro could not finish this training batch.",
                      "updatedAt": now}, "$unset": {"text": ""}},
        )
        claimed = []
        while len(claimed) < limit:
            row = self.training_examples.find_one_and_update(
                {
                    "attempts": {"$lt": max_attempts},
                    "$or": [
                        {"status": "queued", "$or": [{"retryAt": None}, {"retryAt": {"$lte": now}}]},
                        {"status": "processing", "lockUntil": {"$lt": now}},
                    ],
                },
                {"$set": {"status": "processing", "lockUntil": now + timedelta(seconds=lock_seconds),
                          "updatedAt": now},
                 "$inc": {"attempts": 1}},
                sort=[("createdAt", ASCENDING)],
                return_document=ReturnDocument.AFTER,
            )
            if not row:
                break
            claimed.append(row)
        return claimed

    def finish_training_example(self, example_id: ObjectId, status: str, *,
                                max_attempts: int = 3, error: str = "") -> str:
        row = self.training_examples.find_one({"_id": example_id}, {"attempts": 1}) or {}
        attempts = int(row.get("attempts", 0))
        now = utcnow()
        if status == "retry" and attempts < max_attempts:
            self.training_examples.update_one(
                {"_id": example_id},
                {"$set": {"status": "queued", "retryAt": now + timedelta(minutes=min(15, 2 ** (attempts - 1))),
                          "lockUntil": None, "error": error[:500], "updatedAt": now}},
            )
            return "queued"
        terminal = "failed" if status == "retry" else status
        self.training_examples.update_one(
            {"_id": example_id},
            {"$set": {"status": terminal, "lockUntil": None, "retryAt": None,
                      "updatedAt": now, **({"error": error[:500]} if error else {})},
             "$unset": {"text": ""}},
        )
        return terminal

    def upsert_learning_job(self, source_type: str, source_id: ObjectId, status: str = "pending",
                            content_hash: str = "") -> None:
        now = utcnow()
        self.db["cro_learning_jobs"].update_one(
            {"sourceType": source_type, "sourceId": source_id},
            {"$set": {"sourceType": source_type, "sourceId": source_id, "status": status,
                      "contentHash": content_hash, "updatedAt": now,
                      **({"stage": "queued"} if status == "pending" else {})},
             "$setOnInsert": {"attempts": 0, "createdAt": now}},
            upsert=True,
        )

    def set_learning_stage(self, source_type: str, row: dict, stage: str) -> None:
        now = utcnow()
        self.db["cro_learning_jobs"].update_one(
            {"sourceType": source_type, "sourceId": row["_id"]},
            {"$set": {
                "sourceType": source_type, "sourceId": row["_id"], "status": "processing",
                "stage": stage, "stageStartedAt": now, "updatedAt": now,
                "authorId": row.get("author"), "postId": row.get("post") if source_type == "comments" else row["_id"],
                "sourceCreatedAt": row.get("createdAt"), "sourceUpdatedAt": row.get("updatedAt"),
                "contentType": row.get("type") or ("comment" if source_type == "comments" else "post"),
                "error": "",
            }, "$setOnInsert": {"attempts": 0, "createdAt": now}},
            upsert=True,
        )

    def finish_learning_job(self, source_type: str, source_id: ObjectId, status: str,
                            result: dict | None = None) -> None:
        now = utcnow()
        self.db["cro_learning_jobs"].update_one(
            {"sourceType": source_type, "sourceId": source_id},
            {"$set": {"status": status, "stage": status, "result": result or {},
                      "processedAt": now, "updatedAt": now, "stageStartedAt": now}},
        )

    def retry_learning_job(self, source_type: str, source_id: ObjectId, *,
                           max_attempts: int = 3, error: str = "") -> str:
        now = utcnow()
        job = self.db["cro_learning_jobs"].find_one(
            {"sourceType": source_type, "sourceId": source_id},
            {"attempts": 1},
        ) or {}
        attempts = int(job.get("attempts", 0)) + 1
        if attempts >= max_attempts:
            status = "failed"
            retry_at = None
        else:
            status = "retry"
            retry_at = now + timedelta(minutes=min(15, 1 * (2 ** max(0, attempts - 1))))
        self.db["cro_learning_jobs"].update_one(
            {"sourceType": source_type, "sourceId": source_id},
            {"$set": {"status": status, "attempts": attempts, "retryAt": retry_at,
                      "error": error[:500], "updatedAt": now}},
        )
        return status

    def due_learning_retries(self, limit: int = 3, stale_seconds: int = 180) -> list[dict]:
        now = utcnow()
        return list(self.db["cro_learning_jobs"].find({
            "$or": [
                {"status": "retry", "$or": [{"retryAt": {"$lte": now}}, {"retryAt": None}]},
                {"status": "processing", "updatedAt": {"$lte": now - timedelta(seconds=stale_seconds)}},
            ],
        }).sort("retryAt", ASCENDING).limit(limit))

    def reconcile_missing_sources(self, limit: int = 100) -> int:
        """Remove facts whose source post/comment was deleted or is no longer eligible."""
        changed = 0
        for source in list(self.db["cro_sources"].find({"status": {"$in": ["processed", "duplicate"]}}).limit(limit)):
            source_id = source.get("sourceId")
            kind = source.get("sourceType")
            exists = self.source_is_eligible(kind, source_id)
            if not exists:
                self.knowledge.mark_unavailable(kind, source_id)
                self.db["cro_learning_jobs"].update_one(
                    {"sourceType": kind, "sourceId": source_id},
                    {"$set": {"status": "obsolete", "updatedAt": utcnow()}},
                )
                self.training_examples.update_one(
                    {"sourceType": kind, "sourceId": source_id},
                    {"$set": {"status": "obsolete", "updatedAt": utcnow()},
                     "$unset": {"text": ""}},
                )
                self.request_learning_rebuild("source-became-ineligible")
                changed += 1
        return changed

    # ------------------------------------------------------------------ status heartbeat
    def heartbeat(self, **fields: Any) -> None:
        now = utcnow()
        self.state.update_one({"_id": "status"},
                              {"$set": {**fields, "heartbeatAt": now, "updatedAt": now}}, upsert=True)

    def request_learning_rebuild(self, reason: str) -> None:
        now = utcnow()
        self.state.update_one(
            {"_id": "status"},
            {"$set": {"rebuildRequired": True, "rebuildReason": reason[:120],
                      "rebuildRequestedAt": now, "updatedAt": now}},
            upsert=True,
        )


def parse_dt(value: str | None) -> datetime | None:
    if not value:
        return None
    try:
        dt = datetime.fromisoformat(value)
    except ValueError:
        return None
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def ids(values: Iterable[Any]) -> list[ObjectId]:
    return [i for i in (oid(v) for v in values) if i]


def short(text: str, limit: int = 80) -> str:
    text = re.sub(r"\s+", " ", text or "").strip()
    return text if len(text) <= limit else text[: limit - 1] + "…"
