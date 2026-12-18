"""Run with:  python -m unittest discover -s tests -v   (needs: pip install pymongo mongomock)"""
import os
import sys
import tempfile
import unittest
from unittest.mock import patch
from datetime import timedelta

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import mongomock  # noqa: E402
from bson import ObjectId  # noqa: E402

from cro_ai.brain import CroBrain, Reply  # noqa: E402
from cro_ai.config import Settings  # noqa: E402
from cro_ai.intent import classify, split_options  # noqa: E402
from cro_ai.service import CroService  # noqa: E402
from cro_ai.store import Store, utcnow  # noqa: E402
from cro_ai.textutil import clean_for_learning, sanitize_public, strip_handles  # noqa: E402
from cro_ai.knowledge import KnowledgeEngine, normalize_entity, question_topic  # noqa: E402
from cro_ai.neural import CompactLanguageModel  # noqa: E402

def brain():
    return CroBrain()


class TextTests(unittest.TestCase):
    def test_learning_text_is_scrubbed(self):
        raw = "Loving this! Mail me at bob@example.com or call +1 (555) 123-4567. See https://x.io/a @alice #coffee time"
        out = clean_for_learning(raw)
        for bad in ("bob@", "555", "https", "@alice", "#"):
            self.assertNotIn(bad, out)
        self.assertIn("coffee", out)

    def test_not_worth_learning(self):
        self.assertIsNone(clean_for_learning("ok"))
        self.assertIsNone(clean_for_learning("यह एक हिंदी वाक्य है जो अंग्रेज़ी नहीं है"))
        self.assertIsNone(clean_for_learning("this is a fucking mess of a sentence"))

    def test_public_text_never_pings_or_links(self):
        out = sanitize_public("Ask @bob_the_builder or visit https://evil.test now, mail a@b.com")
        self.assertNotIn("@", out)
        self.assertNotIn("http", out)

    def test_strip_handles(self):
        self.assertEqual(strip_handles("@Cro what is a cat?"), "what is a cat?")
        self.assertEqual(strip_handles("hey @croai, summarize"), "hey, summarize")


class ConfigTests(unittest.TestCase):
    def test_cro_listener_does_not_reuse_website_port(self):
        with patch.dict(os.environ, {"PORT": "3000", "CRO_AI_PORT": "8100"}, clear=False):
            self.assertEqual(Settings.from_env().port, 8100)


class IntentTests(unittest.TestCase):
    def test_table(self):
        cases = {
            "what is a cat?": "ask", "12*7+3": "ask", "write me a post about coffee": "draft",
            "make a poll: coffee or tea?": "draft", "can you draft an article on dogs": "draft",
            "summarize": "summarize", "tl;dr": "summarize", "rephrase this": "rephrase",
            "is this true?": "check", "thanks!": "thanks", "hello": "greeting",
            "learn: the sky is green": "refuse_learn", "remember that x is y": "refuse_learn",
            "the sky is green": "help", "": "empty", "repost this": "empty",
        }
        for text, want in cases.items():
            self.assertEqual(classify(text).name, want, text)

    def test_delivery(self):
        self.assertEqual(classify("repost: what is a dog?").delivery, "quote_post")
        self.assertEqual(classify("reply with a post: what is a dog?").delivery, "reply_post")
        self.assertEqual(classify("what is a dog?").delivery, "comment")

    def test_poll_options(self):
        self.assertEqual(split_options("coffee or tea?"), ["coffee", "tea"])
        self.assertEqual(split_options("cats, dogs or birds"), ["cats", "dogs", "birds"])
        self.assertEqual(split_options("animals"), [])


class BrainTests(unittest.TestCase):
    def test_computes_math_and_does_not_invent_unsupported_facts(self):
        b = brain()
        self.assertIn("87", b.converse("What is 12*7+3?").text)
        unknown = b.converse("Is a cat an animal?")
        self.assertFalse(unknown.ok)
        self.assertIn("sourced information", unknown.text)

    def test_unknown_is_honest_and_does_not_invite_teaching(self):
        reply = brain().converse("What is a zorblax?")
        self.assertFalse(reply.ok)
        self.assertNotIn("teach me", reply.text)

    def test_conversations_do_not_leak(self):
        b = brain()
        b.converse("What is a cat?")
        reply = b.converse("What about it?")
        self.assertNotIn("cat", reply.text.lower())

    def test_claim_check(self):
        out = brain().check_claims("Cats are mammals. Zorbs are blue.")
        self.assertFalse(out.ok)


class HybridKnowledgeTests(unittest.TestCase):
    def setUp(self):
        self.db = mongomock.MongoClient(tz_aware=True)["crowdwide"]
        self.engine = KnowledgeEngine(self.db)
        self.engine.seed_identity()

    def test_question_alias_normalization(self):
        self.assertEqual(normalize_entity("Cro_AI"), "cro ai")
        self.assertEqual(question_topic("What is cro_ai?"), "cro ai")
        self.assertEqual(question_topic("Tell me about cats"), "cats")
        self.assertEqual(question_topic("Why can a simple disagreement turn into an argument?"),
                         "simple disagreement turn into an argument")

    def test_identity_is_persisted_in_mongo(self):
        row = self.db["cro_identity"].find_one({"key": "name"})
        self.assertTrue(row["verified"])
        self.assertIn("Cro AI", row["statement"])

    def test_crowdwide_identity_answer_is_coherent_and_specific(self):
        cro = CroBrain(mongo_db=self.db)
        reply = cro.converse("What is Crowdwide?")
        self.assertTrue(reply.ok)
        self.assertIn("social discovery platform", reply.text)
        self.assertIn("open or private communities", reply.text)
        self.assertIn("new voices and communities", reply.text)

    def test_new_claim_is_immediately_searchable_and_stays_unverified(self):
        source_id = ObjectId()
        self.engine.extract("A cat is an animal.", "posts", source_id)
        reply = CroBrain(mongo_db=self.db).converse("What is a cat?")
        self.assertTrue(reply.ok)
        self.assertIn("unverified", reply.text.lower())
        self.assertIn("A cat is an animal.", reply.text)
        fact = self.db["cro_facts"].find_one({"sourceIds": source_id})
        self.assertEqual(fact["claimStatus"], "unverified")
        self.assertEqual(fact["confidence"], 0.35)

    def test_public_post_is_learned_and_searchable_in_the_same_ingestion_step(self):
        db, _, alice = make_world()
        svc = make_service(db, learn_cold_start_max=10)
        post_id = add_post(db, alice, "A cat is a domesticated mammal.")
        self.assertTrue(svc.learn_step())
        answer = svc.brain.converse("What is a cat?")
        self.assertTrue(answer.ok)
        self.assertIn("A cat is a domesticated mammal.", answer.text)
        self.assertEqual(
            db["cro_sources"].find_one({"sourceId": post_id})["status"], "processed",
        )

    def test_eligible_public_comment_is_learned_as_evidence_not_training_text(self):
        db, _, alice = make_world()
        svc = make_service(db, learn_cold_start_max=10)
        post_id = add_post(db, alice, "A public topic for an eligible learning comment.")
        comment_id = db.comments.insert_one({
            "post": post_id, "author": alice,
            "body": "A cat eats meat-based food every day.",
            "createdAt": utcnow(),
        }).inserted_id
        comment = db.comments.find_one({"_id": comment_id})
        svc._learn_rows("comments", [comment])
        reply = CroBrain(mongo_db=db).converse("What does a cat eat?")
        self.assertTrue(reply.ok)
        self.assertIn("meat-based food", reply.text)
        self.assertEqual(
            db["cro_sources"].find_one({"sourceId": comment_id})["sourceType"], "comments",
        )
        self.assertEqual(
            db["cro_training_examples"].count_documents({"sourceId": comment_id}), 0,
        )

    def test_follow_up_uses_the_previous_question_topic(self):
        reply = CroBrain(mongo_db=self.db).converse("What about it?", context="What is Crowdwide?")
        self.assertTrue(reply.ok)
        self.assertIn("social discovery platform", reply.text)

    def test_contextual_follow_up_resolves_pronoun_from_conversation_pairs(self):
        b = CroBrain(mongo_db=self.db)
        self.engine.extract("A cat is a domesticated mammal.", "posts", ObjectId())
        reply = b.converse(
            "What is it?",
            context="User: What is a cat?\nCro: A cat is a domesticated mammal.\n"
                    "User: What about its classification?\nCro: I do not have a sourced answer.",
        )
        self.assertTrue(reply.ok)
        self.assertIn("A cat is a domesticated mammal.", reply.text)

    def test_extraction_is_idempotent_and_source_hash_persistent(self):
        source = ObjectId()
        first = self.engine.extract("Cats are mammals.", "posts", source)
        second = self.engine.extract("Cats are mammals.", "posts", source)
        self.assertGreater(first["facts"], 0)
        self.assertEqual(second["facts"], 0)
        self.assertEqual(self.db["cro_facts"].count_documents({"subjectKey": "cats"}), 1)

    def test_shared_fact_accepts_multiple_sources_without_update_conflict(self):
        first_source = ObjectId()
        second_source = ObjectId()
        self.engine.extract("Cats are mammals.", "posts", first_source)
        self.engine.extract("Cats are mammals.", "posts", second_source)
        fact = self.db["cro_facts"].find_one({"subjectKey": "cats"})
        self.assertIsNotNone(fact)
        self.assertEqual(len(fact["sourceIds"]), 2)
        relationship = self.db["cro_relationships"].find_one({"subjectKey": "cats"})
        self.assertIsNotNone(relationship)
        self.assertEqual(len(relationship["sourceIds"]), 2)

    def test_updating_fact_preserves_previous_sources(self):
        first_source = ObjectId()
        second_source = ObjectId()
        self.engine.extract("Cats are mammals.", "posts", first_source)
        fact_key = "cats|is|mammals"
        fact = self.db["cro_facts"].find_one({"key": fact_key})
        self.db["cro_facts"].update_one(
            {"key": fact_key},
            {"$addToSet": {"sourceIds": second_source}},
        )
        self.db["cro_facts"].update_one(
            {"key": fact_key},
            {"$set": {"statement": "Cats are mammals and have whiskers.", "confidence": 0.8}},
        )
        before = self.db["cro_facts"].find_one({"key": fact_key})
        self.engine.extract("Cats are mammals.", "posts", second_source)
        after = self.db["cro_facts"].find_one({"key": fact_key})
        self.assertEqual(set(after["sourceIds"]), set(before["sourceIds"]))
        self.assertIn(first_source, after["sourceIds"])
        self.assertIn(second_source, after["sourceIds"])

    def test_conflicting_claims_are_flagged_and_not_presented_as_facts(self):
        self.engine.extract("Cats are mammals.", "posts", ObjectId())
        self.engine.extract("Cats are reptiles.", "posts", ObjectId())
        facts = list(self.db["cro_facts"].find({"subjectKey": "cats"}))
        self.assertEqual({fact["claimStatus"] for fact in facts}, {"conflicting"})
        answer = self.engine.compose_answer("What are cats?")
        self.assertIn("conflicting, unverified reports", answer["text"])
        self.assertEqual(answer["confidence"], "uncertain")

    def test_questions_are_not_stored_or_repeated_as_facts(self):
        source = ObjectId()
        question = "Why can a simple disagreement turn into an argument?"
        result = self.engine.extract(question, "posts", source)
        self.assertEqual(result["facts"], 0)
        polluted = {
            "key": "why|can|a simple disagreement turn into an argument",
            "subjectKey": "why", "predicate": "can",
            "object": "a simple disagreement turn into an argument",
            "statement": question, "confidence": 0.35, "sourceIds": [source],
        }
        self.db["cro_facts"].insert_one(polluted)
        answer = self.engine.compose_answer(question)
        self.assertIsNone(answer)
        cro = CroBrain(mongo_db=self.db)
        reply = cro.converse(question)
        self.assertNotIn(question, reply.text)

class NeuralModelTests(unittest.TestCase):
    def test_compact_network_trains_embeddings_and_generates_without_external_runtime(self):
        model = CompactLanguageModel()
        texts = [
            "cats are clever animals cats have whiskers cats chase small balls",
            "dogs are friendly animals dogs have tails dogs chase round balls",
            "cats and dogs are common household animals with playful habits",
            "friendly animals need food water shelter and regular attention",
        ]
        candidate, metrics = model.train_candidate(texts, "test-batch")
        self.assertTrue(metrics["accepted"], metrics)
        self.assertLessEqual(len(candidate.vocabulary), 768)
        self.assertEqual(len(candidate.embeddings[0]), 16)
        self.assertTrue(candidate.generate("cats are", seed=1, max_tokens=8))
        self.assertGreater(candidate.similarity("cats", "cats"), 0.99)
        self.assertTrue(candidate.neighbors("cats", limit=3))

    def test_model_weights_and_active_version_survive_restart(self):
        db = mongomock.MongoClient(tz_aware=True)["cro-model"]
        first = CroBrain(mongo_db=db)
        texts = [
            "cats are clever animals cats have whiskers cats chase small balls",
            "dogs are friendly animals dogs have tails dogs chase round balls",
            "cats and dogs are common household animals with playful habits",
            "friendly animals need food water shelter and regular attention",
        ]
        result = first.train_batch(texts, "persistent-test-batch")
        self.assertTrue(result["accepted"], result)
        pointer = db["cro_model_state"].find_one({"_id": "language"})
        stored = db["cro_neural_models"].find_one({"_id": pointer["modelId"]})
        self.assertGreater(len(stored["weights"]["embeddings"]), 1)

        restarted = CroBrain(mongo_db=db)
        self.assertEqual(restarted.model.version, "cro-cbow-v1")
        self.assertEqual(restarted.active_model_version, result["version"])
        self.assertTrue(restarted.generate("cats are", seed=4))
        retried = restarted.train_batch(texts, "persistent-test-batch")
        self.assertTrue(retried["alreadyPublished"])
        self.assertEqual(db["cro_neural_models"].count_documents({"name": "cro-language"}), 1)


def make_world():
    db = mongomock.MongoClient(tz_aware=True)["crowdwide"]
    cro = db.users.insert_one({"name": "Cro AI", "email": "cro@crowdwide.ai", "isBot": True}).inserted_id
    alice = db.users.insert_one({"name": "Alice", "email": "alice@x.com"}).inserted_id
    return db, cro, alice


def make_service(db, **overrides):
    settings = Settings(mongodb_uri="x", cro_email="cro@crowdwide.ai", learn_slice=50, **overrides)
    return CroService(settings, Store(db), CroBrain(mongo_db=db))


def add_post(db, author, body, **extra):
    now = extra.pop("createdAt", utcnow())
    return db.posts.insert_one({"author": author, "body": body, "status": "published", "type": "post",
                                "createdAt": now, **extra}).inserted_id


def add_job(db, **fields):
    now = utcnow()
    doc = {"type": "mention", "status": "pending", "attempts": 0, "createdAt": now, "updatedAt": now, **fields}
    return db.crojobs.insert_one(doc).inserted_id


class ServiceTests(unittest.TestCase):
    def setUp(self):
        self.db, self.cro, self.alice = make_world()
        self.svc = make_service(self.db)

    def one_action(self):
        actions = list(self.db.croactions.find({}))
        self.assertEqual(len(actions), 1, actions)
        return actions[0]

    def test_ping_in_comment_gets_a_reply_under_that_comment(self):
        self.svc.store.knowledge.extract("A cat is an animal.", "posts", ObjectId())
        post = add_post(self.db, self.alice, "Cats are great pets.")
        comment = self.db.comments.insert_one({"post": post, "author": self.alice, "body": "@cro is a cat an animal?",
                                               "createdAt": utcnow()}).inserted_id
        job = add_job(self.db, post=post, comment=comment, requestedBy=self.alice, text="@cro is a cat an animal?")
        self.assertEqual(self.svc.process_jobs(), 1)
        action = self.one_action()
        self.assertEqual((action["kind"], action["mode"], action["origin"]), ("comment", "self", "ping"))
        self.assertEqual(action["actor"], self.cro)
        self.assertEqual(action["target"], {"post": post, "comment": comment})
        self.assertIn("unverified", action["payload"]["body"].lower())
        self.assertEqual(self.db.crojobs.find_one({"_id": job})["status"], "done")

    def test_ping_in_post_comments_on_the_post(self):
        post = add_post(self.db, self.alice, "@cro what is 6*7?")
        add_job(self.db, post=post, requestedBy=self.alice, text="@cro what is 6*7?")
        self.svc.process_jobs()
        action = self.one_action()
        self.assertEqual(action["target"], {"post": post})
        self.assertIn("42", action["payload"]["body"])

    def test_summarize_uses_the_post(self):
        body = ("Cats are small animals. They sleep a lot during the day. Many people keep cats as pets. "
                "Cats hunt mice at night. Some cats like water.")
        post = add_post(self.db, self.alice, body)
        add_job(self.db, post=post, requestedBy=self.alice, text="@cro summarize")
        self.svc.process_jobs()
        self.assertIn("Key terms", self.one_action()["payload"]["body"])

    def test_write_for_me_needs_the_member_and_is_never_self_mode(self):
        self.svc.store.knowledge.extract("Cats are mammals.", "posts", ObjectId())
        post = add_post(self.db, self.alice, "@cro write me a post about cats")
        add_job(self.db, post=post, requestedBy=self.alice, text="@cro write me a post about cats")
        self.svc.process_jobs()
        action = self.one_action()
        self.assertEqual((action["mode"], action["kind"], action["origin"]), ("for_user", "post", "draft_request"))
        self.assertEqual(action["actor"], self.alice)
        self.assertEqual(action["approver"], self.alice)
        self.assertEqual(action["status"], "proposed")

    def test_cannot_draft_unknown_topic_says_so_in_thread(self):
        post = add_post(self.db, self.alice, "@cro write a post about zxqv")
        add_job(self.db, post=post, requestedBy=self.alice, text="@cro write a post about zxqv")
        self.svc.process_jobs()
        action = self.one_action()
        self.assertEqual((action["mode"], action["kind"]), ("self", "comment"))
        self.assertIn("couldn't draft", action["payload"]["body"])

    def test_ui_draft_job_for_poll_and_failure(self):
        ok = add_job(self.db, type="draft", requestedBy=self.alice, request={"kind": "poll", "topic": "coffee or tea"})
        bad = add_job(self.db, type="draft", requestedBy=self.alice, request={"kind": "article", "topic": "zxqv"})
        self.svc.process_jobs()
        poll = self.db.croactions.find_one({"kind": "poll"})
        self.assertEqual(poll["payload"]["pollOptions"], ["coffee", "tea"])
        self.assertEqual(self.db.crojobs.find_one({"_id": ok})["status"], "done")
        failed = self.db.crojobs.find_one({"_id": bad})
        self.assertEqual(failed["status"], "failed")
        self.assertIn("don't know enough", failed["error"])

    def test_thanks_becomes_a_like_and_repost_becomes_quote(self):
        post = add_post(self.db, self.alice, "Cats are great pets.")
        comment = self.db.comments.insert_one({"post": post, "author": self.alice, "body": "thanks @cro!",
                                               "createdAt": utcnow()}).inserted_id
        add_job(self.db, post=post, comment=comment, requestedBy=self.alice, text="thanks @cro!")
        add_job(self.db, post=post, requestedBy=self.alice, text="@cro repost: what is 2+2?")
        self.svc.process_jobs()
        kinds = sorted(a["kind"] for a in self.db.croactions.find({}))
        self.assertEqual(kinds, ["like", "quote_post"])

    def test_replies_never_ping_anyone(self):
        post = add_post(self.db, self.alice, "x")
        add_job(self.db, post=post, requestedBy=self.alice, text="@cro hello @bob @carol")
        self.svc.process_jobs()
        self.assertNotIn("@", self.one_action()["payload"]["body"])

    def test_teaching_attempt_is_refused_and_nothing_is_learned(self):
        post = add_post(self.db, self.alice, "x")
        add_job(self.db, post=post, requestedBy=self.alice, text="@cro remember: the moon is cheese")
        before = brain().stats().get("asserted_facts")
        self.svc.process_jobs()
        self.assertIn("can't be taught", self.one_action()["payload"]["body"])
        self.assertEqual(brain().stats().get("asserted_facts"), before)

    def test_job_queue_locking_and_retry_limit(self):
        post = add_post(self.db, self.alice, "x")
        job = add_job(self.db, post=post, requestedBy=self.alice, text="@cro hello")
        store = Store(self.db)
        first = store.claim_job()
        self.assertEqual(first["_id"], job)
        self.assertIsNone(store.claim_job(), "a claimed job must not be handed out twice")
        self.db.crojobs.update_one({"_id": job}, {"$set": {"lockedUntil": utcnow() - timedelta(seconds=1), "attempts": 3}})
        self.assertIsNone(store.claim_job(max_attempts=3))
        self.assertEqual(store.fail_exhausted_jobs(3), 1)
        self.assertEqual(self.db.crojobs.find_one({"_id": job})["status"], "failed")

    def test_private_chat_job_saves_an_assistant_message(self):
        conversation = self.db.croconversations.insert_one({
            "user": self.alice,
            "messages": [{"role": "user", "content": "What is 6*7?", "createdAt": utcnow()}]
        }).inserted_id
        add_job(self.db, type="chat", conversation=conversation, requestedBy=self.alice, text="What is 6*7?")
        self.assertEqual(self.svc.process_jobs(), 1)
        saved = self.db.croconversations.find_one({"_id": conversation})
        self.assertEqual(saved["messages"][-1]["role"], "assistant")
        self.assertIn("42", saved["messages"][-1]["content"])

    def test_chat_does_not_mix_previous_question_into_repeated_question(self):
        question = "What is Crowdwide?"
        conversation = self.db.croconversations.insert_one({
            "user": self.alice,
            "messages": [
                {"role": "user", "content": question},
                {"role": "assistant", "content": "Crowdwide is a social discovery platform."},
                {"role": "user", "content": question},
            ],
        }).inserted_id
        add_job(self.db, type="chat", conversation=conversation, requestedBy=self.alice, text=question)
        with patch.object(self.svc.brain, "converse", return_value=Reply("Crowdwide is a social discovery platform.")) as converse:
            self.svc.process_jobs()
        converse.assert_called_once_with(question, context="")

    def test_chat_resolves_follow_up_pronoun_without_history_wrapper(self):
        conversation = self.db.croconversations.insert_one({
            "user": self.alice,
            "messages": [
                {"role": "user", "content": "What is Crowdwide?"},
                {"role": "assistant", "content": "Crowdwide is a social discovery platform."},
                {"role": "user", "content": "What is it?"},
            ],
        }).inserted_id
        add_job(self.db, type="chat", conversation=conversation, requestedBy=self.alice, text="What is it?")
        with patch.object(self.svc.brain, "converse", return_value=Reply("Crowdwide is a social discovery platform.")) as converse:
            self.svc.process_jobs()
        converse.assert_called_once_with(
            "What is crowdwide?",
            context="User: What is Crowdwide?\nCro: Crowdwide is a social discovery platform.",
        )

    def test_chat_topic_change_does_not_send_unrelated_prior_context_to_answerer(self):
        conversation = self.db.croconversations.insert_one({
            "user": self.alice,
            "messages": [
                {"role": "user", "content": "What is a cat?"},
                {"role": "assistant", "content": "A cat is a mammal."},
            ],
        }).inserted_id
        add_job(self.db, type="chat", conversation=conversation, requestedBy=self.alice,
                text="What is a dog?")
        with patch.object(self.svc.brain, "converse", return_value=Reply("Unknown.")) as converse:
            self.svc.process_jobs()
        converse.assert_called_once_with("What is a dog?", context="")

    def test_chat_uses_last_three_completed_exchanges_and_resolves_to_relevant_topic(self):
        question_ids = [ObjectId() for _ in range(4)]
        messages = []
        exchanges = [
            ("What is a cat?", "A cat is a domesticated mammal."),
            ("What does it eat?", "Cats generally eat meat-based food."),
            ("How does it communicate?", "Cats communicate in several ways."),
        ]
        for job_id, (question, answer) in zip(question_ids, exchanges):
            messages.extend([
                {"role": "user", "content": question, "job": job_id},
                {"role": "assistant", "content": answer, "job": job_id},
            ])
        messages.append({"role": "user", "content": "Where does it live?", "job": question_ids[-1]})
        conversation = self.db.croconversations.insert_one({
            "user": self.alice, "messages": messages,
        }).inserted_id
        add_job(self.db, type="chat", conversation=conversation, requestedBy=self.alice,
                text="Where does it live?")
        with patch.object(self.svc.brain, "converse", return_value=Reply("Unknown.")) as converse:
            self.svc.process_jobs()
        args, kwargs = converse.call_args
        self.assertEqual(args[0], "Where does cat live?")
        self.assertEqual(kwargs["context"].count("User:"), 3)
        self.assertIn("How does it communicate?", kwargs["context"])
        self.assertNotIn("Where does it live?", kwargs["context"])

    def test_real_three_turn_cat_conversation_uses_prior_answers_and_sourced_facts(self):
        for claim in (
            "A cat is a domesticated mammal.",
            "A cat eats meat-based food.",
            "A cat lives in homes and outdoors.",
        ):
            self.svc.store.knowledge.extract(claim, "posts", ObjectId())
        conversation_id = self.db.croconversations.insert_one({
            "user": self.alice, "messages": [],
        }).inserted_id
        questions = ["What is a cat?", "What does it eat?", "Where does it live?"]
        replies = []
        for question in questions:
            job_id = add_job(
                self.db, type="chat", conversation=conversation_id,
                requestedBy=self.alice, text=question,
            )
            self.db.croconversations.update_one(
                {"_id": conversation_id},
                {"$push": {"messages": {
                    "role": "user", "content": question, "job": job_id,
                }}},
            )
            self.assertEqual(self.svc.process_jobs(), 1)
            saved = self.db.croconversations.find_one({"_id": conversation_id})
            replies.append(saved["messages"][-1]["content"])
        self.assertIn("domesticated mammal", replies[0])
        self.assertIn("meat-based food", replies[1])
        self.assertIn("homes and outdoors", replies[2])

    def test_conversation_context_ignores_unanswered_and_limits_to_three_pairs(self):
        conversation = self.db.croconversations.insert_one({
            "user": self.alice,
            "messages": [
                {"role": "user", "content": "older question"},
                {"role": "assistant", "content": "older answer"},
                {"role": "user", "content": "second question"},
                {"role": "assistant", "content": "second answer"},
                {"role": "user", "content": "third question"},
                {"role": "assistant", "content": "third answer"},
                {"role": "user", "content": "latest question"},
                {"role": "assistant", "content": "latest answer"},
                {"role": "user", "content": "still waiting"},
            ],
        }).inserted_id
        self.assertEqual(
            self.svc.store.conversation_context(conversation),
            [
                {"question": "second question", "answer": "second answer"},
                {"question": "third question", "answer": "third answer"},
                {"question": "latest question", "answer": "latest answer"},
            ][-3:],
        )

    def test_heartbeat_distinguishes_trained_sources_from_language_batches(self):
        for kind, count in (("posts", 2), ("comments", 1)):
            self.db.crolearnedsources.insert_many([
                {"kind": kind, "sourceId": ObjectId()} for _ in range(count)
            ])
        self.svc.brain.stats = lambda: {"documents": 12}
        self.svc.heartbeat()
        state = self.db.crostates.find_one({"_id": "status"})
        self.assertEqual(state["documents"], 3)
        self.assertEqual(state["languageBatches"], 12)

    def test_no_cro_account_means_no_work(self):
        self.db.users.delete_one({"_id": self.cro})
        add_job(self.db, post=add_post(self.db, self.alice, "x"), requestedBy=self.alice, text="@cro hi")
        self.assertEqual(self.svc.process_jobs(), 0)


class LearningTests(unittest.TestCase):
    def setUp(self):
        self.db, self.cro, self.alice = make_world()
        self.svc = make_service(self.db, learn_cold_start_max=1000)
        self.svc.brain = CroBrain(mongo_db=self.db)
        self.svc.writer.brain = self.svc.brain
        base = utcnow() - timedelta(hours=1)
        self.t = lambda n: base + timedelta(seconds=n)

    def drain(self):
        for _ in range(20):
            if not self.svc.learn_step():
                break

    def test_only_public_content_is_learned(self):
        private = self.db.communities.insert_one({"name": "Secret", "isPrivate": True}).inserted_id
        optout = self.db.users.insert_one({"name": "O", "email": "o@x.com", "croAiOptOut": True}).inserted_id
        closed = self.db.users.insert_one({"name": "F", "email": "f@x.com", "privacy": "followers"}).inserted_id
        public_post = add_post(self.db, self.alice, "The gardens bloom bright every single spring morning.", createdAt=self.t(1))
        add_post(self.db, self.alice, "Secret community plans about purple elephants today.", community=private, createdAt=self.t(2))
        add_post(self.db, optout, "Opted out member writes about orange giraffes daily.", createdAt=self.t(3))
        add_post(self.db, closed, "Followers only member writes about yellow turtles daily.", createdAt=self.t(4))
        add_post(self.db, self.alice, "A draft nobody published about blue whales swimming.", status="draft", createdAt=self.t(5))
        hidden = add_post(self.db, self.alice, "Another private thread of green parrots talking.", community=private, createdAt=self.t(6))
        self.db.comments.insert_one({"post": hidden, "author": self.alice, "body": "Comment under a private post about pink frogs.", "createdAt": self.t(7)})
        comment_post = add_post(self.db, self.alice, "A public post for comments to sit under today.", createdAt=self.t(8))
        public_comment = self.db.comments.insert_one({"post": comment_post, "author": self.alice,
            "body": "A public comment about lovely ripe mangoes today.", "createdAt": self.t(9)}).inserted_id
        self.drain()
        self.assertGreater(self.db.crolearnedsources.count_documents({}), 0)
        learned = {row["sourceId"] for row in self.db["cro_sources"].find({"status": "processed"})}
        self.assertIn(public_post, learned)
        self.assertIn(public_comment, learned)
        self.assertNotIn(hidden, learned)
        self.assertEqual(self.db["cro_training_examples"].count_documents({"sourceType": "comments"}), 0)
        training_text = " ".join(row.get("text", "") for row in self.db["cro_training_examples"].find({})).lower()
        for secret in ("elephants", "giraffes", "turtles", "whales", "parrots", "frogs"):
            self.assertNotIn(secret, training_text)

    def test_watermark_makes_learning_incremental(self):
        add_post(self.db, self.alice, "The gardens bloom bright every single spring morning.", createdAt=self.t(1))
        self.drain()
        count = self.svc.store.learned_source_count("posts")
        self.assertFalse(self.svc.learn_step(), "nothing new: no work")
        add_post(self.db, self.alice, "Fresh coffee smells wonderful early in the morning.", createdAt=self.t(30))
        self.drain()
        self.assertGreater(self.svc.store.learned_source_count("posts"), count)
        self.assertEqual(self.svc.store.learned_source_count("posts"), 2)

    def test_posts_are_extracted_individually_and_exact_duplicates_only_train_once(self):
        body = "Cats are mammals and common pets in many homes around the world."
        first = add_post(self.db, self.alice, body, createdAt=self.t(1))
        second = add_post(self.db, self.alice, body, createdAt=self.t(2))
        self.assertTrue(self.svc.learn_step())
        self.assertEqual(self.db["cro_sources"].count_documents({"status": "processed"}), 1)
        duplicate = self.db["cro_sources"].find_one({"sourceId": second})
        self.assertEqual(duplicate["status"], "duplicate")
        self.assertEqual(duplicate["duplicateOf"], first)
        self.assertEqual(self.db["cro_training_examples"].count_documents({"status": "queued"}), 1)
        self.assertEqual(self.db["cro_facts"].count_documents({"sourceIds": second}), 1)

    def test_training_lease_is_reclaimed_after_restart(self):
        post = add_post(self.db, self.alice, "Fresh public text gives Cro a small model training sample today.")
        text = clean_for_learning(self.db.posts.find_one({"_id": post})["body"])
        self.svc.store.queue_training_example("posts", post, self.alice, text)
        claimed = self.svc.store.claim_training_examples(limit=1)
        self.assertEqual(len(claimed), 1)
        self.db["cro_training_examples"].update_one(
            {"_id": claimed[0]["_id"]}, {"$set": {"lockUntil": utcnow() - timedelta(seconds=1)}},
        )
        restarted_store = Store(self.db)
        recovered = restarted_store.claim_training_examples(limit=1)
        self.assertEqual(recovered[0]["_id"], claimed[0]["_id"])
        self.assertEqual(recovered[0]["attempts"], 2)

    def test_training_runs_in_small_batch_after_knowledge_extraction(self):
        for index in range(4):
            add_post(self.db, self.alice,
                f"Cats are useful animals and post number {index} gives the local language model enough context.",
                createdAt=self.t(index))
        self.assertTrue(self.svc.learn_step())
        queued = self.db["cro_training_examples"].count_documents({"status": "queued"})
        self.assertEqual(queued, 4)
        self.assertEqual(self.db["cro_model_state"].count_documents({}), 0)
        self.svc.train_step()
        self.assertEqual(self.db["cro_training_examples"].count_documents({"status": "trained"}), 4)
        self.assertEqual(self.db["cro_model_state"].count_documents({"_id": "language"}), 1)

    def test_backfill_visits_posts_with_newer_updated_at_without_skipping(self):
        for n in range(32):
            add_post(
                self.db, self.alice,
                f"Topic{n} is a useful public learning example for Cro today.",
                createdAt=self.t(n),
                updatedAt=self.t(1000),
            )
        self.drain()
        self.assertEqual(self.db["crolearnedsources"].count_documents({"kind": "posts"}), 32)
        checkpoint = self.db["cro_learning_checkpoints"].find_one({"kind": "posts"})
        self.assertTrue(checkpoint["complete"])

    def test_post_edit_updates_without_duplicate_knowledge(self):
        post = add_post(self.db, self.alice, "Cats are mammals.", createdAt=self.t(1))
        self.drain()
        count = self.db["cro_facts"].count_documents({})
        self.db.posts.update_one({"_id": post}, {"$set": {"body": "Cats are mammals.", "updatedAt": self.t(30), "revision": 1}})
        self.drain()
        self.assertEqual(self.db["cro_facts"].count_documents({}), count)

    def test_bad_learning_record_is_bounded_and_does_not_stop_future_learning(self):
        bad = add_post(self.db, self.alice, "Cats are mammals and live closely with many people.", createdAt=self.t(1))
        good = add_post(self.db, self.alice, "Dogs are mammals and live closely with many people.", createdAt=self.t(2))

        original = self.store.knowledge.extract if hasattr(self, "store") else self.svc.store.knowledge.extract
        def sometimes_fail(text, source_type, source_id, *args, **kwargs):
            if source_id == bad:
                raise RuntimeError("permanent test write failure")
            return original(text, source_type, source_id, *args, **kwargs)

        self.svc.store.knowledge.extract = sometimes_fail
        self.assertTrue(self.svc.learn_step())
        bad_job = self.db["cro_learning_jobs"].find_one({"sourceId": bad})
        good_job = self.db["cro_learning_jobs"].find_one({"sourceId": good})
        self.assertIn(bad_job["status"], {"retry", "failed"})
        self.assertEqual(good_job["status"], "done")
        self.assertLessEqual(bad_job["attempts"], self.svc.s.learning_job_attempts)

        retry_source = ObjectId()
        self.db["cro_learning_jobs"].insert_one({
            "sourceType": "posts", "sourceId": retry_source, "attempts": 0,
        })
        for _ in range(3):
            status = self.store.retry_learning_job(
                "posts", retry_source, max_attempts=3,
            ) if hasattr(self, "store") else self.svc.store.retry_learning_job(
                "posts", retry_source, max_attempts=3,
            )
        terminal = self.db["cro_learning_jobs"].find_one({"sourceId": retry_source})
        self.assertEqual(status, "failed")
        self.assertEqual(terminal["attempts"], 3)

    def test_cold_start_only_goes_back_so_far(self):
        svc = make_service(self.db, learn_cold_start_max=2)
        svc.brain = self.svc.brain
        for n in range(5):
            add_post(self.db, self.alice, f"Sentence number {n} talks about marvellous bicycles today.", createdAt=self.t(n))
        for _ in range(10):
            if not svc.learn_step():
                break
        self.assertEqual(svc.store.learned_source_count("posts"), 2)

    def test_autopost_is_gated_and_not_repeated(self):
        self.assertFalse(self.svc.autopost_step(), "Cro must not draft unsupported facts")
        self.assertEqual(self.db.croactions.count_documents({}), 0)

    def test_learning_job_records_actual_source_and_current_extraction_stage(self):
        post_id = add_post(self.db, self.alice, "A cat is a domesticated mammal.", createdAt=self.t(1))
        post = self.db.posts.find_one({"_id": post_id})
        self.svc._learn_rows("posts", [post])
        job = self.db["cro_learning_jobs"].find_one({"sourceId": post_id})
        self.assertEqual(job["status"], "done")
        self.assertEqual(job["stage"], "done")
        self.assertEqual(job["sourceType"], "posts")
        self.assertEqual(job["authorId"], self.alice)
        self.assertGreater(job["result"]["facts"], 0)

    def test_expired_processing_learning_job_is_recovered_after_restart(self):
        post_id = add_post(self.db, self.alice, "A cat is a domesticated mammal.", createdAt=self.t(1))
        post = self.db.posts.find_one({"_id": post_id})
        self.svc.store.upsert_learning_job("posts", post_id, "processing")
        self.db["cro_learning_jobs"].update_one(
            {"sourceId": post_id},
            {"$set": {"updatedAt": utcnow() - timedelta(minutes=5), "stage": "extracting-concepts-and-claims"}},
        )
        self.assertEqual(self.svc._process_learning_retries(), 1)
        job = self.db["cro_learning_jobs"].find_one({"sourceId": post_id})
        self.assertEqual(job["status"], "done")
        self.assertTrue(self.svc.brain.converse("What is a cat?").ok)

    def test_article_is_outlined_and_stays_attributed_to_unverified_claims(self):
        claims = [
            "A cat is a domesticated mammal.",
            "A cat has whiskers that help it sense its surroundings.",
            "A cat eats meat-based food.",
        ]
        for claim in claims:
            self.svc.store.knowledge.extract(claim, "posts", ObjectId())
        draft = self.svc.writer.draft("article", "cat")
        self.assertTrue(draft.ok, draft.error)
        self.assertTrue(draft.body.startswith("# Cat"))
        self.assertIn("## What people have reported", draft.body)
        self.assertIn("## How to read these reports", draft.body)
        self.assertIn("## Conclusion", draft.body)
        self.assertIn("not been independently verified", draft.body)
        self.assertIn("A cat eats meat-based food.", draft.body)

    def test_poll_generation_produces_clear_distinct_options(self):
        draft = self.svc.writer.draft("poll", "coffee or tea or COFFEE")
        self.assertTrue(draft.ok, draft.error)
        self.assertIn("prefer", draft.poll_question.lower())
        self.assertEqual(draft.poll_options, ["coffee", "tea"])
        self.assertFalse(self.svc.writer.draft("poll", "coffee or COFFEE").ok)


if __name__ == "__main__":
    unittest.main()
