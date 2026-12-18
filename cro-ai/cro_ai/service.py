"""The Cro AI worker: answers pings, drafts for members, learns from public posts, proposes its own content.

Every output is a document in `croactions`. The website decides whether it publishes straight away (replies to a
ping) or waits for a human (everything written for a member, and Cro's own posts).
"""
from __future__ import annotations

import logging
import hashlib
import re
import threading
import time
import os
from datetime import timedelta
from typing import Any

from bson import ObjectId

from .brain import CroBrain, Reply
from .config import Settings
from .intent import Intent, classify
from .knowledge import question_topic
from .store import Store, short, utcnow
from .textutil import clean_for_learning, sanitize_public, strip_handles, trim_words, word_count
from .writer import Draft, Writer

log = logging.getLogger("cro_ai")

HELP = ("I'm Cro AI. Ask me a question (“@cro what is a cat?”), maths, or to “summarize”, “rephrase”, or "
        "“is this true?” on a post. I can also “write a post / article / poll about …” for you: you approve it "
        "before it goes live. I only know simple facts, and I say so when I don't know.")
LEARN_REFUSED = "I can't be taught by messages, because anyone could then teach me wrong things. I learn how people write from public posts."
LIMITS_NOTE = "I could not find anything in this to work with."


class CroService:
    def __init__(self, settings: Settings, store: Store, brain: CroBrain):
        self.s = settings
        self.store = store
        self.brain = brain
        self.writer = Writer(brain, store)
        self._floor_set = False
        self.started = utcnow()
        self.last_learn_check = 0.0
        self.backlog = True
        self._post_backfill_cursor: dict | None = None

    # ================================================================== jobs
    def process_jobs(self, limit: int = 20) -> int:
        cro_id = self.store.cro_user_id(self.s.cro_email)
        if not cro_id:
            return 0
        self.store.fail_exhausted_jobs(self.s.max_job_attempts)
        done = 0
        while done < limit:
            job = self.store.claim_job(self.s.max_job_attempts)
            if not job:
                break
            try:
                self.process_job(job, cro_id)
            except Exception as exc:  # one bad request must not stop the queue
                log.exception("job %s failed", job.get("_id"))
                self.store.finish_job(job["_id"], "failed" if job.get("attempts", 1) >= self.s.max_job_attempts else "pending",
                                      error=f"{type(exc).__name__}")
            done += 1
        return done

    def process_job(self, job: dict, cro_id: ObjectId) -> None:
        if job.get("type") == "draft":
            self._draft_job(job, cro_id)
        elif job.get("type") == "chat":
            self._chat_job(job)
        else:
            self._mention_job(job, cro_id)

    # ------------------------------------------------------------------ private member chat on /cro
    def _chat_job(self, job: dict) -> None:
        question = sanitize_public(str(job.get("text") or ""), 1800)
        if not question:
            self.store.finish_job(job["_id"], "failed", error="Please enter a message.")
            return
        exchanges = self.store.conversation_context(job.get("conversation"), limit=3)
        context = ""
        prompt = question
        references = r"\b(?:it|they|them|this|that|those|these|he|she|him|her)\b"
        continues_topic = bool(
            re.search(references, question, re.I)
            or re.match(r"^\s*(?:what|how)\s+about\b", question, re.I)
            or re.match(r"^\s*(?:and|also)\b", question, re.I)
        )
        if exchanges and continues_topic:
            context = "\n".join(
                f"User: {exchange['question']}\nCro: {exchange['answer']}"
                for exchange in exchanges
            )
        if exchanges and re.search(references, question, re.I):
            ignored = {
                "it", "its", "itself", "they", "them", "their", "theirs", "themselves",
                "this", "that", "those", "these", "he", "she", "him", "her", "his", "hers",
            }
            prior_topic = ""
            for exchange in reversed(exchanges):
                candidate = question_topic(exchange["question"])
                if candidate and not (set(candidate.split()) & ignored):
                    prior_topic = candidate
                    break
            if prior_topic:
                prompt = re.sub(
                    references, prior_topic, question, count=1, flags=re.I,
                )
        reply = self.brain.converse(prompt, context=context)
        answer = reply.text or "I don't know that yet. I can answer questions supported by my current knowledge."
        self.store.append_assistant_message(
            job.get("conversation"), answer, reply.confidence, job_id=job.get("_id"),
        )
        self.store.finish_job(job["_id"], "done")

    # ------------------------------------------------------------------ "write me a post" from the /cro page
    def _draft_job(self, job: dict, cro_id: ObjectId) -> None:
        req = job.get("request") or {}
        requester = job.get("requestedBy")
        draft = self.writer.draft(str(req.get("kind") or "post"), str(req.get("topic") or ""), seed=None)
        if not draft.ok:
            self.store.finish_job(job["_id"], "failed", error=draft.error)
            return
        action_id = self.store.insert_action(self._draft_action(draft, requester, job, req.get("community")))
        self.store.finish_job(job["_id"], "done", action_id=action_id)

    def _draft_action(self, draft: Draft, requester: ObjectId, job: dict | None, community=None) -> dict:
        payload: dict[str, Any] = {"body": draft.body}
        if draft.kind == "poll":
            payload["pollQuestion"] = draft.poll_question
            payload["pollOptions"] = draft.poll_options
        if community:
            payload["community"] = community
        return {"kind": draft.kind, "mode": "for_user", "origin": "draft_request", "actor": requester,
                "requestedBy": requester, "approver": requester, "job": job["_id"] if job else None,
                "target": {}, "payload": payload, "note": draft.note, "confidence": "draft"}

    # ------------------------------------------------------------------ a ping in a post or comment
    def _mention_job(self, job: dict, cro_id: ObjectId) -> None:
        post = self.store.get_post(job.get("post"))
        comment = self.store.get_comment(job.get("comment")) if job.get("comment") else None
        if not post:
            self.store.finish_job(job["_id"], "skipped", error="The post is gone.")
            return
        command = strip_handles(job.get("text", ""))
        intent = classify(command)
        post_text = clean_for_learning(post.get("body", ""), min_chars=1) or (post.get("body") or "")
        # In a comment the "this" being asked about is the post, unless the comment itself carries text to work on.
        requester = job.get("requestedBy")

        if intent.name == "draft":
            self._draft_from_ping(job, intent, requester)
            return

        if intent.name == "thanks":
            action = self._base_action("like", cro_id, requester, job, post, comment)
            action["payload"] = {}
            self._finish(job, action)
            return

        reply = self._answer(intent, command, post_text)
        body = reply.text or HELP
        delivery = intent.delivery
        if delivery == "quote_post" and not reply.ok:
            delivery = "comment"        # never repost a non-answer
        if delivery in {"quote_post", "reply_post"}:
            body = trim_words(body, self.store.word_limits()["post"])
        else:
            body = sanitize_public(body, self.s.max_reply_chars)
        action = self._base_action(delivery if delivery != "comment" else "comment", cro_id, requester, job, post, comment)
        action["payload"] = {"body": body}
        action["note"] = intent.name
        action["confidence"] = reply.confidence
        self._finish(job, action)

    def _draft_from_ping(self, job: dict, intent: Intent, requester: ObjectId) -> None:
        post = self.store.get_post(job.get("post"))
        draft = self.writer.draft(intent.draft_kind, intent.topic)
        if draft.ok:
            action = self._draft_action(draft, requester, job, post.get("community") if post else None)
            self._finish(job, action)
            return
        # Could not draft: say so in the thread, briefly, so the member is not left guessing.
        cro_id = self.store.cro_user_id(self.s.cro_email)
        comment = self.store.get_comment(job.get("comment")) if job.get("comment") else None
        action = self._base_action("comment", cro_id, requester, job, post, comment)
        action["payload"] = {"body": sanitize_public(f"I couldn't draft that. {draft.error}", self.s.max_reply_chars)}
        action["note"] = "draft_failed"
        action["confidence"] = "unknown"
        self._finish(job, action)

    def _base_action(self, kind: str, cro_id: ObjectId, requester, job: dict, post: dict, comment: dict | None) -> dict:
        target: dict[str, Any] = {"post": post["_id"]}
        if comment is not None:
            target["comment"] = comment["_id"]
        return {"kind": kind, "mode": "self", "origin": "ping", "actor": cro_id, "requestedBy": requester,
                "approver": None, "job": job["_id"], "target": target, "payload": {}, "note": "", "confidence": ""}

    def _finish(self, job: dict, action: dict) -> None:
        action_id = self.store.insert_action(action)
        self.store.finish_job(job["_id"], "done", action_id=action_id)

    # ------------------------------------------------------------------ choose how to answer
    def _answer(self, intent: Intent, command: str, post_text: str) -> Reply:
        brain = self.brain
        context = intent.text if word_count(intent.text) >= 6 else post_text
        if intent.name in {"empty", "summarize"}:
            if word_count(context) < 6:
                return Reply(HELP, ok=False, kind="help")
            return brain.summarize(context)
        if intent.name == "rephrase":
            return brain.rephrase(context) if word_count(context) >= 3 else Reply(LIMITS_NOTE, ok=False)
        if intent.name == "check":
            return brain.check_claims(context) if word_count(context) >= 3 else Reply(LIMITS_NOTE, ok=False)
        if intent.name == "greeting":
            return Reply("Hi! " + HELP, ok=True, kind="greeting", confidence="stated")
        if intent.name == "refuse_learn":
            return Reply(LEARN_REFUSED, ok=True, kind="refuse", confidence="stated")
        if intent.name == "ask":
            reply = brain.converse(intent.question or intent.topic)
            if reply.kind == "learned" or not reply.text:
                return Reply(HELP, ok=False, kind="help")
            if not reply.ok:
                return Reply(self._dont_know(reply.text, intent.topic), ok=False, kind=reply.kind)
            return reply
        return Reply(HELP, ok=False, kind="help")

    @staticmethod
    def _dont_know(text: str, question: str) -> str:
        text = text.strip()
        if re.match(r"(?i)^(i don't know|i do not know|i can't|i couldn't|i need to know)", text):
            return text
        return (f"I don't know that yet. I only say what I can prove, compute or look up. "
                f"{short(text, 200)}").strip()

    # ================================================================== learning
    def _process_learning_retries(self) -> int:
        processed = 0
        for job in self.store.due_learning_retries(limit=3):
            kind = str(job.get("sourceType") or "")
            source_id = job.get("sourceId")
            row = self.store.source_is_eligible(kind, source_id)
            if not row:
                self.store.knowledge.mark_unavailable(kind, source_id)
                self.store.finish_learning_job(kind, source_id, "obsolete")
                self.store.request_learning_rebuild("source-became-ineligible")
                continue
            text = clean_for_learning(row.get("body", ""))
            if not text:
                self.store.finish_learning_job(kind, source_id, "skipped")
                continue
            self.store.set_learning_stage(kind, row, "recovering-and-extracting")
            try:
                result = self.store.knowledge.extract(
                    text, kind, source_id, row.get("author"), evidence="user-generated",
                )
                self.store.finish_learning_job(kind, source_id, "done", result)
                self.store.record_learned_sources(kind, [row])
                if kind == "posts" and not result.get("duplicate"):
                    self.store.queue_training_example(kind, source_id, row.get("author"), text)
                processed += 1
            except Exception as exc:
                status = self.store.retry_learning_job(
                    kind, source_id, max_attempts=self.s.learning_job_attempts,
                    error=f"{type(exc).__name__}: {exc}",
                )
                log.warning("learning retry for %s source %s ended in %s", kind, source_id, status)
        return processed

    def _learn_rows(self, kind: str, rows: list[dict]) -> None:
        for row in rows:
            source_id = row["_id"]
            self.store.set_learning_stage(kind, row, "checking-eligibility")
            eligible_row = self.store.source_is_eligible(kind, source_id)
            if not eligible_row:
                self.store.knowledge.mark_unavailable(kind, source_id)
                self.store.finish_learning_job(kind, source_id, "obsolete")
                self.store.request_learning_rebuild("source-became-ineligible")
                continue
            row = eligible_row
            text = clean_for_learning(row.get("body", ""))
            if not text:
                self.store.upsert_learning_job(kind, source_id, "skipped")
                self.store.finish_learning_job(kind, source_id, "skipped")
                continue
            self.store.set_learning_stage(kind, row, "extracting-concepts-and-claims")
            try:
                result = self.store.knowledge.extract(
                    text, kind, source_id, row.get("author"), evidence="user-generated",
                )
                self.store.set_learning_stage(kind, row, "saving-knowledge-and-provenance")
                self.store.record_learned_sources(kind, [row])
                if kind == "posts" and not result.get("duplicate"):
                    self.store.set_learning_stage(kind, row, "queueing-language-example")
                    self.store.queue_training_example(kind, source_id, row.get("author"), text)
                self.store.finish_learning_job(kind, source_id, "done", result)
            except Exception as exc:
                self.store.set_learning_stage(kind, row, "failed")
                status = self.store.retry_learning_job(
                    kind, source_id, max_attempts=self.s.learning_job_attempts,
                    error=f"{type(exc).__name__}: {exc}",
                )
                log.warning("learning source %s %s ended in %s", kind, source_id, status)

    def learn_step(self) -> bool:
        """Learn from one slice of new public content. Returns True while there is still a backlog."""
        self._process_learning_retries()
        checkpoint = self.store.initialize_post_backfill(self.s.learn_cold_start_max)
        edit_checkpoint = self.store.initialize_post_edit_checkpoint()
        if not checkpoint.get("complete"):
            cursor = self._post_backfill_cursor or checkpoint
            rows = self.store.post_backfill_slice(cursor, self.s.learn_slice)
            if rows:
                self._learn_rows("posts", rows)
                self._post_backfill_cursor = {
                    "kind": "posts", "complete": False,
                    "createdAt": rows[-1].get("createdAt"), "sourceId": rows[-1]["_id"],
                }
                self.store.advance_post_backfill(rows[-1])
                self._post_backfill_cursor = None
                self.backlog = True
                return True
            self.store.advance_post_backfill(None, complete=True)

        wm_posts = self.store.learning_watermark("posts")
        wm_comments = self.store.learning_watermark("comments")
        if wm_posts is None and wm_comments is None:
            floor = self.store.cold_start_floor(self.s.learn_cold_start_max)
            self.store.set_learning_watermark("posts", floor)
            self.store.set_learning_watermark("comments", floor)
            wm_posts = wm_comments = floor
        for kind, wm, fetch in (("posts", wm_posts, self.store.learnable_posts), ("comments", wm_comments, self.store.learnable_comments)):
            rows = fetch(wm, self.s.learn_slice)
            if not rows:
                continue
            self._learn_rows(kind, rows)
            self.store.set_learning_watermark(kind, rows[-1]["createdAt"])
            self.backlog = True
            return True
        if wm_posts:
            edited = self.store.edited_posts_slice(edit_checkpoint, wm_posts, self.s.learn_slice)
            if edited:
                self._learn_rows("posts", edited)
                self.store.advance_post_edit_checkpoint(edited[-1])
                self.backlog = True
                return True
        self.store.reconcile_missing_sources()
        self.backlog = False
        return False

    def train_step(self) -> int:
        """Train a bounded neural batch from eligible posts, separately from fact extraction."""
        examples = self.store.claim_training_examples(limit=self.s.train_batch_size)
        if not examples:
            return 0
        texts = []
        valid_examples = []
        for example in examples:
            kind = str(example.get("sourceType") or "")
            source_id = example.get("sourceId")
            row = self.store.source_is_eligible(kind, source_id)
            if not row:
                self.store.knowledge.mark_unavailable(kind, source_id)
                self.store.finish_training_example(example["_id"], "obsolete")
                self.store.request_learning_rebuild("source-became-ineligible")
                continue
            current_text = clean_for_learning(row.get("body", ""))
            if not current_text:
                self.store.finish_training_example(example["_id"], "skipped")
                continue
            digest = hashlib.sha256(current_text.encode("utf-8")).hexdigest()
            if digest != example.get("contentHash"):
                self.store.queue_training_example(kind, source_id, row.get("author"), current_text)
                continue
            texts.append(current_text)
            valid_examples.append(example)
        if not valid_examples:
            return 0
        batch_id = hashlib.sha256("|".join(
            f"{row.get('sourceType')}:{row.get('sourceId')}:{row.get('contentHash')}" for row in valid_examples
        ).encode("utf-8")).hexdigest()
        try:
            result = self.brain.train_batch(texts, batch_id)
        except Exception as exc:
            log.exception("Cro neural training batch failed")
            for example in valid_examples:
                self.store.finish_training_example(
                    example["_id"], "retry", max_attempts=self.s.learning_job_attempts,
                    error=f"{type(exc).__name__}: {exc}",
                )
            return len(valid_examples)
        status = "trained" if result.get("accepted") else "rejected"
        for example in valid_examples:
            self.store.finish_training_example(example["_id"], status)
        if not result.get("accepted"):
            log.info("Cro neural candidate rejected: %s", result.get("reason", "validation"))
        return len(valid_examples)

    # ================================================================== Cro's own initiative
    def autopost_step(self) -> bool:
        hours = self.s.autopost_hours
        cro_id = self.store.cro_user_id(self.s.cro_email)
        if not hours or not cro_id or self.store.has_open_action(origin="autonomous"):
            return False
        last = self.store.last_action_time(origin="autonomous")
        if last and utcnow() - last < timedelta(hours=hours):
            return False
        draft = self.writer.autonomous()
        if not draft or not draft.ok:
            return False
        payload: dict[str, Any] = {"body": draft.body}
        if draft.kind == "poll":
            payload.update(pollQuestion=draft.poll_question, pollOptions=draft.poll_options)
        self.store.insert_action({"kind": draft.kind, "mode": "self", "origin": "autonomous", "actor": cro_id,
                                  "requestedBy": None, "approver": None, "job": None, "target": {},
                                  "payload": payload, "note": draft.note, "confidence": "draft"})
        return True

    # ================================================================== heartbeat + loop
    def heartbeat(self) -> None:
        stats = self.brain.stats()
        learned_posts = self.store.learned_source_count("posts")
        learned_comments = self.store.learned_source_count("comments")
        try:
            with open("/proc/self/statm", encoding="ascii") as statm:
                resident_pages = int(statm.read().split()[1])
            memory_mb = resident_pages * os.sysconf("SC_PAGE_SIZE") / (1024 * 1024)
        except (OSError, ValueError, IndexError, AttributeError):
            memory_mb = 0
        self.store.heartbeat(
            version="2", startedAt=self.started,
            modelVersion=stats.get("version", "unknown"),
            modelParameters=stats.get("parameters", 0),
            processCpuSeconds=time.process_time(),
            processMemoryMb=round(memory_mb, 2),
            learnedPosts=learned_posts,
            learnedComments=learned_comments,
            sentences=stats.get("tokens_seen", 0), facts=stats.get("facts", 0),
            documents=learned_posts + learned_comments, languageBatches=stats.get("documents", 0),
            vocabulary=stats.get("vocabulary", 0), wordOccurrences=stats.get("tokens_seen", 0),
            grammarPatterns=0, categoryHypotheses=0,
            learningEvents=self.store.db["cro_learning_events"].count_documents({}),
            catchingUp=self.backlog, queue=self.store.pending_job_count(),
            research=False, webLookup=False)

    def run_forever(self, stop: threading.Event, wake: threading.Event) -> None:
        log.info("Cro AI worker started")
        last_beat = 0.0
        while not stop.is_set():
            try:
                worked = self.process_jobs()
                if not worked:
                    due = time.monotonic() - self.last_learn_check >= self.s.learn_every_minutes * 60
                    if self.backlog or due:
                        self.last_learn_check = time.monotonic()
                        self.learn_step()
                    self.train_step()
                    self.autopost_step()
                if time.monotonic() - last_beat > 15:
                    self.heartbeat()
                    last_beat = time.monotonic()
            except Exception:
                log.exception("worker loop error")
                stop.wait(10)
                continue
            # Keep learning flat out while there is a backlog, otherwise sleep until woken or the poll interval.
            if not (self.backlog and not self.store.pending_job_count()):
                wake.wait(self.s.poll_seconds)
                wake.clear()
