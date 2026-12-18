"""Companion: the combined Language + Brain assistant.

It is not a neural network and needs no training.  Every message is routed to
the part that can handle it soundly:

* Brain  – logic, exact maths, facts, proofs, word meanings, comparisons,
           and (only when it knows nothing) local/Wikipedia search.
* Language – the n-gram model: fluency ranking, free "continue/write" text,
           and learning from everything you say.

Each reply says which parts were used and how sure it is, so a statistical
guess is never presented as a proven fact.
"""

from __future__ import annotations

import random
import re
from collections import Counter

from .brain.morph import pluralize, singular_phrase
from .brain.search import STOP, keywords

GREETING = re.compile(r"^(hi|hello|hey|hiya|yo|good (morning|afternoon|evening)|greetings)\b[\s!.,]*$", re.I)
THANKS = re.compile(r"^(thanks|thank you|thx|ty|cheers)\b", re.I)
BYE = re.compile(r"^(bye|goodbye|see you|good night|cya)\b", re.I)
HOW_ARE_YOU = re.compile(r"^(how are you|how's it going|how do you do|what's up|sup)\b", re.I)
WHO_ARE_YOU = re.compile(r"^(who|what) are you\b|^(your name|what is your name|what's your name)\b", re.I)
CAPABILITIES = re.compile(r"^(what can you do|help|what do you do|how do you work|what are your (abilities|limits|limitations))\b", re.I)
IS_LLM = re.compile(r"\b(are you (an? )?(llm|gpt|chatgpt|language model|neural|ai)|do you use (a )?neural)", re.I)
WHY_FOLLOW = re.compile(r"^(why|how do you know|how come|prove it|explain (that|why)|how so)\??$", re.I)
ABOUT_FOLLOW = re.compile(r"^(and|what about|how about|same for|what of)\s+(.+?)\??$", re.I)
WHAT_KNOW = re.compile(r"^(what do you know|what have i told you|what did i tell you|show (me )?(your )?(knowledge|memory)|list (your )?facts)\??$", re.I)
SUMMARIZE = re.compile(r"^(summari[sz]e|tl;?dr|shorten|key points( of| from)?)\s*(this|the following|it)?\s*[:\-]?\s*(.+)$", re.I | re.S)
REPHRASE = re.compile(r"^(rephrase|reword|paraphrase|say (this|it) differently|say differently)\s*[:\-]?\s*(.+)$", re.I | re.S)
UNDERSTAND = re.compile(r"^(understand|read|learn|remember( this)?|study)\s*[:\-]\s*(.+)$", re.I | re.S)
COMPARE = re.compile(r"^(compare|contrast)\s+(.+?)\s+(?:and|with|to|vs\.?|versus)\s+(.+?)\??$|"
                     r"^(?:what(?:'s| is) the )?(?:difference|differences) between\s+(.+?)\s+and\s+(.+?)\??$|"
                     r"^how (?:are|is)\s+(.+?)\s+(?:and|vs\.?|versus)\s+(.+?)\s+(?:alike|similar|different)\??$", re.I)
EXAMPLES = re.compile(r"^(?:give me |name |list |show me )?(?:some |a few |all )?(?:examples? of|kinds? of|types? of)\s+(.+?)\??$|"
                      r"^(?:name|list) (?:some |all )?(.+?)\??$", re.I)
DESCRIBE = re.compile(r"^(?:tell me (?:something )?about|describe|explain|what do you know about|"
                      r"what(?:'s| is| are)|who(?:'s| is| are)|define|meaning of|what does (.+?) mean)\s*(?:the |an? )?(.*?)\??$", re.I)
WRITE = re.compile(r"^(?:write|compose|say|continue|complete|finish|babble)\s*(?:me )?(?:a |an |some |something )?"
                   r"(?:short |little |brief )?(?:paragraph|text|passage|story|sentence|sentences|thing|something)?\s*"
                   r"(?:about|on|with|from|:)?\s*(.*)$", re.I)
SIMPLE_WORD = re.compile(r"^[A-Za-z][A-Za-z '-]{0,40}$")
PRONOUN_IT = re.compile(r"\b(it|its)\b", re.I)
PRONOUN_THEY = re.compile(r"\b(they|them|their)\b", re.I)

LIMITS = (
    "I read and write simple present/past English and reason over facts I hold. I can't write code, long "
    "creative fiction, or translate, and I know only what you teach me or what I can look up."
)


class Companion:
    def __init__(self, mind, learner, seed: int | None = None):
        self.mind = mind
        self.learner = learner
        self.rng = random.Random(seed)
        self.reset()

    def reset(self) -> None:
        self.topic: str | None = None
        self.last_question: str | None = None
        self.last_answer = None
        self.history: list[tuple[str, str]] = []

    # ----------------------------------------------------------------- helpers
    def _pick(self, options: list[str]) -> str:
        return self.rng.choice(options)

    def _term(self, raw: str) -> str:
        raw = re.sub(r"^(the|a|an|some)\s+", "", raw.strip().lower().strip("?.! "))
        return singular_phrase(raw) if raw else raw

    def _reply(self, kind: str, text: str, used: list[str], **extra) -> dict:
        out = {"kind": kind, "text": text, "used": used, "confidence": extra.pop("confidence", "n/a")}
        out.update(extra)
        self.history.append((kind, text))
        return out

    # --------------------------------------------------------------- main entry
    def converse(self, message: str) -> dict:
        text = (message or "").strip()
        if not text:
            return self._reply("none", "", [])
        result = self._route(text)
        result.setdefault("topic", self.topic)
        return result

    def _route(self, text: str) -> dict:
        social = self._social(text)
        if social:
            return social
        m = WHAT_KNOW.match(text)
        if m:
            return self._what_i_know()
        m = UNDERSTAND.match(text)
        if m:
            return self._understand(m.group(3))
        m = SUMMARIZE.match(text)
        if m and len(m.group(4)) > 40:
            return self._summarize(m.group(4))
        m = REPHRASE.match(text)
        if m:
            return self._rephrase(m.group(3))
        if WHY_FOLLOW.match(text):
            return self._why()
        m = COMPARE.match(text)
        if m:
            groups = [g for g in m.groups() if g]
            return self._compare(groups[-2], groups[-1])
        m = ABOUT_FOLLOW.match(text)
        if m and self.last_question and self.topic:
            return self._follow_up(m.group(2))
        m = WRITE.match(text)
        if m and re.match(r"^(write|compose|say|continue|complete|finish|babble)\b", text, re.I):
            about = re.match(r"^(write|compose|say|babble)\b.*?\b(about|on)\b", text, re.I)
            return self._write(m.group(1), continuation=not about)
        m = EXAMPLES.match(text)
        if m:
            term = self._term(m.group(1) or m.group(2) or "")
            if term and term not in {"me", "something"}:
                return self._examples(term)
        m = DESCRIBE.match(text)
        if m:
            term = self._term(m.group(1) or m.group(2) or "")
            if term and re.fullmatch(r"[a-z][a-z '-]*", term) and len(term.split()) <= 3 and \
               not re.match(r"^(what|who) (is|are) (the|a|an)? ?\w+ (of|in|on|at|to) ", text.lower()):
                return self._describe(term, text)
        if text.endswith("?") and SIMPLE_WORD.match(text[:-1]) and len(text.split()) <= 2:
            return self._describe(self._term(text[:-1]), text)
        text = self._resolve_pronouns(text)
        return self._brain(text)

    # ------------------------------------------------------------------- social
    def _social(self, text: str) -> dict | None:
        t = text.strip()
        if GREETING.match(t):
            return self._reply("social", self._pick([
                "Hello! Tell me something, or ask me anything — I'll show how I know it.",
                "Hi there. Teach me facts or ask questions; I'll reason from what I know.",
                "Hey! What shall we work out?"]), ["language"])
        if THANKS.match(t):
            return self._reply("social", self._pick(["You're welcome.", "Happy to help.", "Any time."]), ["language"])
        if BYE.match(t):
            return self._reply("social", self._pick(["Goodbye — everything you taught me is saved.", "See you. I'll remember what you told me."]), ["language"])
        if HOW_ARE_YOU.match(t):
            stats = self.mind.stats()
            return self._reply("social", f"I'm running fine. I currently hold {stats.get('asserted_facts', 0)} facts. What would you like to know?", ["brain"])
        if IS_LLM.search(t):
            return self._reply("social", (
                "No. I'm not a neural network and I'm not trained. A logic engine (the brain) proves answers from facts, "
                "and an n-gram model (the language side) handles wording. " + LIMITS), ["brain", "language"])
        if WHO_ARE_YOU.match(t) or CAPABILITIES.match(t):
            return self._reply("social", (
                "I'm Lingua's combined mind: a logic brain plus a language model, with no training. I can: answer "
                "yes/no and who/what questions with proofs; do exact maths; learn from text you give me and understand word "
                "meanings (\"big means large\"); describe, compare and list things; summarise text; say the same facts in "
                "different ways; look things up when I don't know; and continue text statistically. " + LIMITS),
                ["brain", "language"])
        return None

    # ------------------------------------------------------------------- brain
    def _brain(self, text: str) -> dict:
        used = ["brain"]
        chat = self.mind.chat(text)
        if chat["kind"] == "answer":
            answer = self.mind.ask(text) if False else None
            a = chat["answer"]
            body = chat["text"]
            if a["status"] in {"yes", "no"}:
                body = self._with_lead(a["status"], body)
            if a.get("sources") and any(str(s).startswith(("web", "local")) for s in a["sources"]):
                used.append("search")
            if a["status"] == "unknown" and not a.get("reported"):
                body += "\n" + self._pick([
                    "You can teach me — just tell me a fact.",
                    "If you tell me something relevant I can work it out.",
                ])
            self.last_question = text
            self.last_answer = a
            terms = self._terms_in(text)
            if terms:
                self.topic = terms[0]
            return self._reply("answer", body, used, confidence=a.get("confidence", "n/a"),
                               reasoning=a.get("reasoning", []), sources=a.get("sources", []),
                               answer=a)
        if chat["kind"] == "greeting":
            return self._reply("social", chat["text"], ["language"])
        result = chat.get("result", {})
        used.append("language")  # the language model also learns the sentence
        accepted = result.get("accepted") or []
        if accepted:
            subj = self._terms_in(" ".join(accepted))
            if subj:
                self.topic = subj[0]
        body = chat["text"]
        if accepted and not result.get("rejected"):
            body = self._pick(["Got it.", "Understood.", "Noted.", "OK, I've learned that."]) + " " + " ".join(accepted)
        return self._reply("learned", body, used, confidence="stated", result=result)

    def _with_lead(self, status: str, body: str) -> str:
        lead = self.mind.expresser.lead(status, self.rng)
        parts = body.split("\n", 1)
        first = re.sub(r"^(Yes|No)[.,]?\s*", "", parts[0]).strip()
        new = f"{lead} {first}".strip()
        return new + ("\n" + parts[1] if len(parts) > 1 else "")

    def _terms_in(self, text: str) -> list[str]:
        known = self.mind.lex.kinds
        out = []
        for w in re.findall(r"[a-z][a-z'-]*", text.lower()):
            s = singular_phrase(w)
            if s in known and s not in STOP and s not in out:
                out.append(s)
        return out

    # ----------------------------------------------------------------- follow-up
    def _resolve_pronouns(self, text: str) -> str:
        if not self.topic or not text.endswith("?"):
            return text
        t = self.topic
        kind = self.mind.lex.kinds.get(t, "count")
        if PRONOUN_THEY.search(text):
            return PRONOUN_THEY.sub(lambda m: pluralize(t) if m.group(1).lower() == "they" else pluralize(t), text)
        if PRONOUN_IT.search(text):
            word = f"a {t}" if kind == "count" else t
            return PRONOUN_IT.sub(lambda m: word, text, count=1)
        return text

    def _follow_up(self, new_raw: str) -> dict:
        new = self._term(new_raw)
        old = self.topic or ""
        q = self.last_question or ""
        forms = [(pluralize(old), pluralize(new)), (old, new)]
        for a, b in forms:
            rewritten = re.sub(rf"\b{re.escape(a)}\b", b, q, flags=re.I)
            if rewritten != q:
                self.topic = new
                return self._brain(rewritten)
        return self._describe(new, new)

    def _why(self) -> dict:
        a = self.last_answer
        if not a:
            return self._reply("answer", "Why what? Ask me something first and I'll show my reasoning.", ["brain"])
        steps = a.get("reasoning") or []
        if steps:
            return self._reply("answer", self._pick(["Here is the proof.", "Because of these facts.", "This is how I got there."]), ["brain"],
                               confidence=a.get("confidence", "n/a"), reasoning=steps)
        return self._reply("answer", "That was a direct fact I was told, so there is nothing further to derive.", ["brain"])

    # -------------------------------------------------------------- describe etc.
    def _describe(self, term: str, original: str) -> dict:
        used = ["brain"]
        ans = self.mind.describe(term, seed=self.rng.randrange(10**6), variety=0.6)
        if ans.status == "unknown":
            self.mind.ask(f"What is a {term}?")          # triggers research (local + Wikipedia) and learning
            ans = self.mind.describe(term, seed=self.rng.randrange(10**6), variety=0.6)
            used.append("search")
        if ans.status == "unknown":
            reported = self.mind._snippets([term])
            if reported:
                body = f"I can't prove anything about “{term}”, but my sources say (unverified):\n" + \
                       "\n".join(f"  • {r['text']} [{r['source']}]" for r in reported)
                return self._reply("answer", body, used + ["search"], confidence="reported")
            return self._reply("answer", f"I don't know anything about “{term}” yet. Tell me something about it and I'll learn.",
                               used, confidence="unknown")
        self.topic = term
        self.last_question = f"What is a {term}?"
        return self._reply("describe", ans.text, used, confidence="proven", topic=term)

    def _examples(self, term: str) -> dict:
        info = self.mind.meaning(term)
        ex = info["examples"]
        if not ex:
            return self._describe(term, term) if info["known"] else self._reply(
                "answer", f"I don't know any examples of “{term}”.", ["brain"], confidence="unknown")
        names = [pluralize(e) if self.mind.lex.kinds.get(e) == "count" else e for e in ex]
        listing = ", ".join(names[:-1]) + (" and " if len(names) > 1 else "") + names[-1]
        self.topic = term
        return self._reply("answer", self._pick([f"Kinds of {pluralize(term)} I know: {listing}.",
                                                 f"Examples: {listing}.",
                                                 f"I know of {listing}."]), ["brain"], confidence="proven")

    def _compare(self, a_raw: str, b_raw: str) -> dict:
        a, b = self._term(a_raw), self._term(b_raw)
        ia, ib = self.mind.meaning(a), self.mind.meaning(b)
        if not ia["known"] or not ib["known"]:
            missing = [t for t, i in ((a, ia), (b, ib)) if not i["known"]]
            return self._reply("answer", f"I need to know more about {' and '.join(missing)} before I can compare.",
                               ["brain"], confidence="unknown")

        def facts(info):
            return {(l.pred, l.b, l.neg): l for g in info["groups"].values() for l in g}
        fa, fb = facts(ia), facts(ib)
        shared = [k for k in fa if k in fb]
        only_a = [k for k in fa if k not in fb and (k[0], k[1], not k[2]) not in fb]
        only_b = [k for k in fb if k not in fa and (k[0], k[1], not k[2]) not in fa]
        clash = [k for k in fa if (k[0], k[1], not k[2]) in fb]
        say = self.mind.say
        pa, pb = pluralize(a), pluralize(b)
        lines = []
        if shared:
            from .brain.logic import Lit
            lits = [Lit(k[2], k[0], pa, k[1]) for k in shared]
            lits = [fa[k].__class__(fa[k].neg, fa[k].pred, a, fa[k].b) for k in shared]
            both = self.mind.expresser.render([fa[k] for k in shared][:6], seed=1, variety=0.0).text
            lines.append(f"What {pa} and {pb} have in common: " + ", ".join(
                f"{self._strip_subject(say(fa[k]), a)}" for k in shared[:6]) + ".")
        if only_a:
            lines.append(f"Only {pa}: " + "; ".join(self._strip_subject(say(fa[k]), a) for k in only_a[:5]) + ".")
        if only_b:
            lines.append(f"Only {pb}: " + "; ".join(self._strip_subject(say(fb[k]), b) for k in only_b[:5]) + ".")
        if clash:
            lines.append("They differ on: " + "; ".join(
                f"{pa} — {self._strip_subject(say(fa[k]), a)} / {pb} — {self._strip_subject(say(fb[(k[0], k[1], not k[2])]), b)}"
                for k in clash[:4]) + ".")
        if not lines:
            lines.append("I don't know enough facts to say how they differ.")
        self.topic = a
        return self._reply("compare", "\n".join(lines), ["brain"], confidence="proven")

    @staticmethod
    def _strip_subject(sentence: str, term: str) -> str:
        s = sentence.rstrip(".")
        s = re.sub(rf"^(all |a |an |the |most |some |few )?{re.escape(term)}s?\b\s*", "", s, flags=re.I)
        s = re.sub(rf"^(all |a |an |the |most |some |few )?{re.escape(pluralize(term))}\b\s*", "", s, flags=re.I)
        return s.strip()

    # ---------------------------------------------------------------- text tools
    def _understand(self, text: str) -> dict:
        res = self.mind.understand(text, remember=True)
        lines = []
        for s in res["sentences"]:
            if s["meaning"]:
                lines.append("✓ " + " ".join(s["meaning"]))
            else:
                lines.append(f"✗ “{s['sentence']}” — {s['problem']}")
        n = sum(1 for s in res["sentences"] if s["meaning"])
        head = f"I understood {n} of {len(res['sentences'])} sentences and stored them:"
        return self._reply("learned", head + "\n" + "\n".join(lines), ["brain", "language"], confidence="stated",
                           understood=res["sentences"])

    def _rephrase(self, text: str) -> dict:
        res = self.mind.rephrase(text, n=3, seed=self.rng.randrange(10**6))
        if not res["versions"]:
            why = res["not_understood"][0][1] if res["not_understood"] else "nothing readable"
            return self._reply("answer", f"I couldn't understand that well enough to rephrase it ({why}).", ["brain"],
                               confidence="unknown")
        body = "\n".join(f"  {i}. {v.text}" for i, v in enumerate(res["versions"], 1))
        if res["not_understood"]:
            body += "\n(Skipped what I couldn't read: " + "; ".join(s for s, _ in res["not_understood"]) + ")"
        return self._reply("rephrase", "Same facts, different wording (each re-read and checked):\n" + body,
                           ["brain", "language"], confidence="proven")

    def _summarize(self, text: str) -> dict:
        sentences = [s.strip() for s in re.split(r"(?<=[.!?])\s+", text) if len(s.split()) >= 3]
        if len(sentences) <= 2:
            return self._reply("summary", " ".join(sentences) or text, ["language"], confidence="extractive")
        freq = Counter(w for s in sentences for w in keywords(s))
        scored = []
        for i, s in enumerate(sentences):
            ws = keywords(s)
            score = sum(freq[w] for w in ws) / (len(ws) ** 0.6 + 1) + (0.5 if i == 0 else 0)
            scored.append((score, i, s))
        k = max(2, round(len(sentences) / 4))
        picked = sorted(sorted(scored, reverse=True)[:k], key=lambda x: x[1])
        top = [w for w, _ in freq.most_common(6)]
        out = " ".join(s for _, _, s in picked)
        return self._reply("summary", out + f"\n\nKey terms: {', '.join(top)}.", ["language", "brain"],
                           confidence="extractive")

    def _what_i_know(self) -> dict:
        rows = self.mind.con.execute(
            "SELECT neg, pred, a, b FROM brain_facts WHERE source='told' ORDER BY id DESC LIMIT 12").fetchall()
        stats = self.mind.stats()
        if not rows:
            return self._reply("answer", f"You haven't told me anything yet. I hold {stats.get('asserted_facts', 0)} starter/background facts.",
                               ["brain"], confidence="proven")
        from .brain.logic import Lit
        lines = [self.mind.say(Lit(bool(n), p, a, b)) for n, p, a, b in rows][::-1]
        return self._reply("answer", "Recently you told me:\n" + "\n".join(f"  • {l}" for l in lines) +
                           f"\n(I hold {stats.get('asserted_facts', 0)} facts in total.)", ["brain"], confidence="proven")

    # ------------------------------------------------------------------ language
    def _write(self, topic_raw: str, continuation: bool = False) -> dict:
        topic = topic_raw.strip().rstrip(".")
        used = ["language"]
        parts: list[str] = []
        proven = False
        term = self._term(topic) if SIMPLE_WORD.match(topic) else ""
        if term and not continuation and not self.mind.meaning(term)["known"]:
            self.mind.ask(f"What is a {term}?")          # research before writing
            used.append("search")
        if term and not continuation and not self.mind.meaning(term)["known"]:
            return self._reply("answer", f"I don't know enough about “{term}” to write about it truthfully. "
                               "Tell me some facts, or give me a start to continue (\"continue: The sun is\").",
                               used, confidence="unknown")
        if term and not continuation and self.mind.meaning(term)["known"]:
            parts.append(self.mind.describe(term, seed=self.rng.randrange(10**6), variety=0.7).text)
            used.insert(0, "brain")
            proven = True
            prompt = f"{pluralize(term).capitalize()} are" if self.mind.lex.kinds.get(term) == "count" else f"{term.capitalize()} is"
        else:
            prompt = topic or ""
        try:
            gen = self.learner.generate(prompt, seed=self.rng.randrange(10**6), max_tokens=30, candidates=1,
                                        temperature=0.8, top_k=8)
            out = (gen.get("outputs") or [{}])[0].get("text", "").strip()
        except Exception:
            out = ""
        if out and out.lower() != prompt.lower() and not proven:
            parts.append(out)
        if not parts:
            return self._reply("answer", "My language model has nothing learned about that yet. Give me text to read "
                               "(\"learn: …\") and I can continue it.", used, confidence="unknown")
        conf = "proven" if proven else "statistical (unverified)"
        return self._reply("write", "\n".join(parts), used, confidence=conf)
