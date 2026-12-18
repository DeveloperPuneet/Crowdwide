"""Drafting posts, articles and polls. Facts come from the brain (provable); the closing line may be statistical.

Every draft carries a `note` saying what is solid and what is not, because a member reads it before approving.
"""
from __future__ import annotations

import random
import re
from dataclasses import dataclass, field
from datetime import date

from .brain import CroBrain
from .intent import split_options, topic_term
from .store import Store
from .textutil import has_blocked_term, sanitize_public, slug_tag, trim_words, word_count

VOICE_MIN_TOKENS = 4000   # avoid generating community-style text from a tiny sample

@dataclass
class Draft:
    ok: bool
    kind: str = "post"                       # post | article | poll
    body: str = ""
    poll_question: str = ""
    poll_options: list[str] = field(default_factory=list)
    note: str = ""
    error: str = ""


def _sentences(text: str) -> list[str]:
    return [s.strip() for s in re.split(r"(?<=[.!?])\s+", text.replace("\n", " ")) if len(s.split()) >= 3]


def _list_phrase(items: list[str]) -> str:
    items = [i for i in items if i]
    if len(items) <= 1:
        return "".join(items)
    return ", ".join(items[:-1]) + " and " + items[-1]


class Writer:
    def __init__(self, brain: CroBrain, store: Store):
        self.brain = brain
        self.store = store

    # ------------------------------------------------------------------ member-requested drafts
    def draft(self, kind: str, topic: str, seed: int | None = None) -> Draft:
        topic = (topic or "").strip()
        if kind == "poll":
            return self.draft_poll(topic, seed)
        term = topic_term(topic)
        if not term:
            return Draft(False, kind, error=f"Tell me what the {kind} should be about, for example “write a {kind} about coffee”.")
        if has_blocked_term(term):
            return Draft(False, kind, error="I won't write about that.")
        if kind == "article":
            return self.draft_article(term, seed)
        return self.draft_post(term, seed)

    def _facts(self, term: str, seed: int | None) -> tuple[str, list[str]]:
        base = term.strip()
        text = self.brain.describe(base, seed=seed)
        return base, _sentences(text)

    def _unknown(self, kind: str, term: str) -> Draft:
        return Draft(False, kind, error=f"I don't know enough about “{term}” to write about it truthfully yet. "
                                        f"Try a simpler or more common topic, or write it yourself and I can help with a poll.")

    def _voice_line(self, term: str, seed: int | None) -> str:
        if self.brain.stats().get("tokens_seen", 0) < VOICE_MIN_TOKENS:
            return ""
        line = self.brain.generate(f"People on Crowdwide say {term}", seed=seed, max_tokens=22)
        line = re.sub(r"^People on Crowdwide say\s+", "", line, flags=re.I).strip()
        if has_blocked_term(line) or not 5 <= word_count(line) <= 22 or not re.search(r"[.!?]$", line):
            return ""
        return line[0].upper() + line[1:]

    def draft_post(self, term: str, seed: int | None = None) -> Draft:
        base, facts = self._facts(term, seed)
        if not facts:
            return self._unknown("post", term)
        limit = self.store.word_limits()["post"]
        keep: list[str] = []
        for sentence in facts[:4]:
            if word_count(" ".join(keep + [sentence])) <= max(12, limit - 18):
                keep.append(sentence)
        if not keep:
            keep = [trim_words(facts[0], max(8, limit - 18))]
        tag = slug_tag(base)
        closing = f"What do you think about {term}?"
        body = " ".join(keep) + f"\n\n{closing}" + (f" #{tag}" if tag else "")
        note = "The statements come from unverified public posts; review them before publishing. The closing question is a template."
        return Draft(True, "post", sanitize_public(trim_words(body, limit) if word_count(body) > limit else body, 3900), note=note)

    def draft_article(self, term: str, seed: int | None = None) -> Draft:
        base, facts = self._facts(term, seed)
        limits = self.store.word_limits()
        if len(facts) < 2:
            return self._unknown("article", term)
        title = term[:1].upper() + term[1:]
        unique_facts: list[str] = []
        seen = set()
        for sentence in facts:
            normalized = re.sub(r"\W+", " ", sentence.lower()).strip()
            if normalized not in seen:
                seen.add(normalized)
                unique_facts.append(sentence)
        if not unique_facts:
            return self._unknown("article", term)
        parts = [
            f"# {title}",
            f"The following statements were extracted from public Crowdwide posts about {title}. "
            "They are user reports, not independently verified facts.",
            "## Public reports",
            " ".join(f"An unverified post says: {sentence}" for sentence in unique_facts[:3]),
        ]
        examples = self.brain.examples(base)
        if examples:
            examples_text = _list_phrase(examples[:8])
            parts += ["## Related terms", f"Other extracted terms include {examples_text}; these are not verified categories or statistics."]
        if len(unique_facts) > 3:
            parts += ["## More public reports", " ".join(f"An unverified post says: {sentence}" for sentence in unique_facts[3:6])]
        voice = self._voice_line(term, seed)
        if voice:
            parts += ["## A statistical language-model continuation", voice]
        body = "\n\n".join(parts)
        if word_count(body) > limits["article"]:
            body = trim_words(body, limits["article"])
        note = ("Statements are unverified reports extracted from public posts; check them before approval."
                + (" The closing paragraph is statistical language generation, not checked for truth." if voice else "")
                + (" It is short, so it may publish as a normal post." if word_count(body) < limits["post"] else ""))
        return Draft(True, "article", sanitize_public(body, 3900), note=note)

    def draft_poll(self, topic: str, seed: int | None = None) -> Draft:
        options = split_options(topic)
        term = topic_term(topic)
        if len(options) < 2 and term:
            base = singular_phrase(term)
            kinds = self.brain.examples(base)
            rng = random.Random(seed)
            if len(kinds) >= 2:
                options = [k[:1].upper() + k[1:] for k in rng.sample(kinds, min(4, len(kinds)))]
                question = f"Which {base} do you like best?"
                return self._poll(question, options, f"A quick poll about {term}. Vote, then tell us why in the comments.",
                                  "Options are extracted from unverified public posts.")
            return Draft(False, "poll", error="I need two options (“coffee or tea”) or a topic whose kinds I know, like “animals”.")
        if len(options) < 2:
            return Draft(False, "poll", error="Give me a topic or two options, for example “make a poll: coffee or tea”.")
        question = "Which do you prefer: " + _list_phrase(options) + "?"
        return self._poll(question, options, "Vote below, then tell us why in the comments.", "Options are exactly the ones you gave me.")

    def _poll(self, question: str, options: list[str], body: str, note: str) -> Draft:
        options = [o[:80] for o in options][:4]
        if any(has_blocked_term(o) for o in options + [question]):
            return Draft(False, "poll", error="I won't write that poll.")
        return Draft(True, "poll", body=body, poll_question=question[:200], poll_options=options, note=note)

    # ------------------------------------------------------------------ Cro's own ideas (always need an admin)
    def autonomous(self, today: date | None = None) -> Draft | None:
        today = today or date.today()
        tags = self.store.trending_hashtags(limit=4, min_uses=2)
        poll_day = today.toordinal() % 2 == 0
        if poll_day and len(tags) >= 3:
            return self._poll("Which topic should we dig into next?", [f"#{t}" for t, _ in tags],
                              "These are the most-used topics on Crowdwide this week. Vote for the one you want more of.",
                              "Built from this week's most-used public hashtags.")
        draft = self._fact_post(today)
        if draft:
            return draft
        if len(tags) >= 3:
            return self._poll("Which topic should we dig into next?", [f"#{t}" for t, _ in tags],
                              "These are the most-used topics on Crowdwide this week. Vote for the one you want more of.",
                              "Built from this week's most-used public hashtags.")
        return None

    def _fact_post(self, today: date) -> Draft | None:
        rng = random.Random(today.toordinal())
        terms = [term for term in self.brain.topics() if " " not in term and len(term) > 2]
        rng.shuffle(terms)
        for term in terms[:40]:
            _, facts = self._facts(term, today.toordinal())
            if len(facts) >= 2:
                tag = slug_tag(term)
                reports = " ".join(f"An unverified public post reports: {fact}" for fact in facts[:3])
                body = reports + f"\n\nWhat else do you know about {term}? #{tag}"
                return Draft(True, "post", sanitize_public(body, 3900),
                             note="Statements are unverified reports extracted from public posts; check them before approval.")
        return None

    # ------------------------------------------------------------------ commentary for a quote-post
    def quote_commentary(self, post_body: str) -> str:
        reply = self.brain.summarize(post_body)
        text = re.split(r"\n\nKey terms:", reply.text)[0].strip()
        return text if reply.ok and text else ""
