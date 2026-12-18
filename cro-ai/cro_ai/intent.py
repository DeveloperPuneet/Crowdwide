"""Work out what a member is asking Cro AI to do. Plain regular expressions: predictable, and nothing to train."""
from __future__ import annotations

import re
from dataclasses import dataclass

QUESTION_WORDS = {
    "who", "what", "where", "when", "why", "how", "which", "whose", "whom",
}
COMPARE = re.compile(r"^(?:compare|contrast|difference between)\b", re.I)
DESCRIBE = re.compile(r"^(?:describe|define|explain|what is|what are)\b", re.I)
EXAMPLES = re.compile(r"^(?:give|list|name)\s+(?:me\s+)?(?:some\s+)?examples?\b", re.I)
GREETING = re.compile(r"^(?:hi|hello|hey|good morning|good afternoon|good evening)\b", re.I)
THANKS = re.compile(r"^(?:thanks|thank you|thx)\b", re.I)
WRITE = re.compile(r"^(?:write|draft|create|make|compose)\b", re.I)

DRAFT_RE = re.compile(
    r"^(?:(?:please|pls|hey|hi)\s+)*(?:(?:can|could|would|will)\s+you\s+)?(?:(?:please|pls)\s+)?"
    r"(?:write|draft|create|make|compose|prepare|put together|start)\s+(?:me\s+|us\s+)?"
    r"(?:an?\s+|the\s+|some\s+)?(?:(?:new|short|quick|little|small|simple)\s+)*"
    r"(?P<kind>blog post|post|article|poll|survey)\b"
    r"(?:\s+(?:for me|for us|please))*\s*(?:about|on|regarding|around|covering|called|titled|:|-)?\s*(?P<topic>.*)$",
    re.I | re.S,
)
SUMMARY_RE = re.compile(
    r"^(?:please\s+)?(?:summari[sz]e|summary|tl;?\s?dr|sum (?:it )?up|give me (?:a |the )?(?:summary|tl;?\s?dr|gist)|"
    r"shorten|key points|what(?:'s| is) (?:this|the post|the article) about|what does (?:this|it) (?:say|mean)|"
    r"explain(?: this| it| that| the post| the article)?)\b[^:\-]{0,25}?[:\-]?\s*(?P<text>.*)$",
    re.I | re.S,
)
REPHRASE_RE = re.compile(
    r"^(?:please\s+)?(?:rephrase|reword|paraphrase|simplify|say (?:this|it|that) (?:differently|another way)|"
    r"put (?:this|it) (?:in|into) (?:simple|plain) (?:words|terms|english))\b[^:\-]{0,20}?[:\-]?\s*(?P<text>.*)$",
    re.I | re.S,
)
CHECK_RE = re.compile(
    r"^(?:is|are|was|were)\s+(?:this|that|it|the (?:post|article|claim|story))\s+"
    r"(?:true|correct|right|accurate|real|legit|legitimate|fake|false|a fact|factual|reliable)\??$|"
    r"^(?:please\s+)?(?:fact[- ]?check|verify|check)\b(?:\s+(?:this|it|that|the post))?\s*[:\-]?\s*(?P<text>.*)$|"
    r"^(?:does|do)\s+(?:this|that|it)\s+(?:make sense|hold up|add up)\??$",
    re.I | re.S,
)
LEARN_RE = re.compile(r"^(?:please\s+)?(?:learn|remember|memori[sz]e|teach|study|understand|read)\b", re.I)
QUOTE_RE = re.compile(r"\b(?:re-?post|quote[- ]?post|quote (?:this|it|that)|boost this)\b", re.I)
REPLY_POST_RE = re.compile(r"\breply (?:with|using|via|as) (?:a )?post\b|\bpost (?:a )?reply\b", re.I)
MATH_RE = re.compile(r"\d\s*[-+*/^x×÷%]\s*\d|\bsquare root\b|\bpercent of\b|\bsqrt\b", re.I)
GENERIC_TOPICS = {"", "something", "anything", "whatever", "stuff", "it", "this", "that", "me", "one"}


@dataclass
class Intent:
    name: str                       # draft | summarize | rephrase | check | ask | thanks | greeting | help | refuse_learn | empty
    delivery: str = "comment"       # comment | quote_post | reply_post
    draft_kind: str = ""            # post | article | poll          (draft only)
    topic: str = ""                 # draft: what to write about; ask: the question
    text: str = ""                  # summarize / rephrase / check: text the member typed after the command
    question: str = ""              # original question phrasing, retained for "why/how" response composition


def _delivery(text: str) -> tuple[str, str]:
    """Pick how the answer should be delivered and return the text with that instruction removed."""
    if REPLY_POST_RE.search(text):
        return "reply_post", re.sub(r"[,;]?\s*" + REPLY_POST_RE.pattern, "", text, flags=re.I).strip(" ,;:-")
    if QUOTE_RE.search(text):
        return "quote_post", re.sub(r"[,;]?\s*(?:and\s+|then\s+|to\s+)?" + QUOTE_RE.pattern, "", text, flags=re.I).strip(" ,;:-")
    return "comment", text


def looks_like_question(text: str) -> bool:
    t = text.strip()
    if not t:
        return False
    first = re.split(r"\W+", t.lower())[0]
    context_words = set(QUESTION_WORDS) | {"who", "where", "when", "why", "how", "define", "explain"}
    return bool(t.endswith("?") or first in context_words or MATH_RE.search(t)
                or COMPARE.match(t) or EXAMPLES.match(t) or DESCRIBE.match(t) or WRITE.match(t))


def classify(command: str) -> Intent:
    """`command` is the ping with the '@cro' handle already removed."""
    text = re.sub(r"\s+", " ", command or "").strip()
    delivery, text = _delivery(text)
    bare = text.strip(" .!?")
    if not bare or bare.lower() in {"this", "it", "that", "this post"}:
        return Intent("empty", delivery)
    if THANKS.match(bare):
        return Intent("thanks", delivery)
    if GREETING.match(text):
        return Intent("greeting", delivery)
    m = DRAFT_RE.match(text)
    if m:
        kind = m.group("kind").lower()
        kind = {"blog post": "article", "survey": "poll"}.get(kind, kind)
        topic = (m.group("topic") or "").strip(" .!:-")
        return Intent("draft", "comment", kind, topic)
    if LEARN_RE.match(text):
        return Intent("refuse_learn", delivery)
    m = CHECK_RE.match(text)
    if m:
        return Intent("check", delivery, text=(m.groupdict().get("text") or "").strip())
    m = REPHRASE_RE.match(text)
    if m:
        return Intent("rephrase", delivery, text=(m.group("text") or "").strip())
    m = SUMMARY_RE.match(text)
    if m:
        return Intent("summarize", delivery, text=(m.group("text") or "").strip())
    if looks_like_question(text):
        topic = re.sub(
            r"^(?:please\s+)?(?:what(?:\s+is|\s+are)?|who(?:\s+is|\s+are)?|where(?:\s+is|\s+are)?|"
            r"when(?:\s+did|\s+was|\s+is)?|why(?:\s+can|\s+could|\s+do|\s+does|\s+did|\s+is|\s+are|\s+will|\s+would)?|"
            r"how(?:\s+do|\s+does|\s+did|\s+is|\s+are|\s+can)?|define|explain|"
            r"tell\s+me\s+(?:all\s+)?about)\b\s*",
            "", text, flags=re.I,
        ).strip(" ?!.")
        topic = re.sub(r"[_-]+", " ", topic).strip()
        return Intent("ask", delivery, topic=topic or text, question=text)
    return Intent("help", delivery)


def split_options(topic: str) -> list[str]:
    """'coffee or tea' / 'cats, dogs or birds' / 'pizza vs pasta' -> ['coffee', 'tea']"""
    text = re.sub(r"^(?:which|what)\b.*?[:?]\s*", "", topic.strip(), flags=re.I)
    parts = re.split(r"\s*(?:,|/|\bor\b|\bvs\.?\b|\bversus\b)\s*", text.strip(" ?."), flags=re.I)
    cleaned: list[str] = []
    for part in parts:
        part = re.sub(r"^(?:and|the|a|an)\s+", "", part.strip(" ?.!"), flags=re.I)
        if part and part.lower() not in {c.lower() for c in cleaned} and len(part) <= 80:
            cleaned.append(part)
    return cleaned[:4] if len(cleaned) >= 2 else []


def topic_term(topic: str) -> str:
    """Reduce 'about the history of cats' style input to the bare topic words ('history of cats')."""
    t = re.sub(r"^(?:about|on|regarding|around|covering)\s+", "", topic.strip(), flags=re.I)
    t = re.sub(r"^(?:the|a|an)\s+", "", t, flags=re.I)
    t = re.sub(r"[?.!]+$", "", t).strip().lower()
    return t if t not in GENERIC_TOPICS else ""
