"""Text cleaning shared by learning (what goes in) and publishing (what comes out)."""
from __future__ import annotations

import os
import re

URL_RE = re.compile(r"(?:https?://|www\.)\S+", re.I)
EMAIL_RE = re.compile(r"\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b")
PHONE_RE = re.compile(r"(?<!\w)\+?\d[\d\s().-]{7,}\d(?!\w)")
MENTION_RE = re.compile(r"(?<![\w@])@([A-Za-z0-9][A-Za-z0-9._-]{1,39})")
HASHTAG_RE = re.compile(r"(?<![\w#])#([A-Za-z0-9_]{2,30})")
CODE_FENCE_RE = re.compile(r"```.*?```", re.S)
MARKDOWN_NOISE_RE = re.compile(r"[*_`>~|]+")
SENTENCE_END_RE = re.compile(r"[.!?…][\"')\]]*$")

# Cro never learns from, or says, these. Extend with CRO_AI_BLOCKLIST="word1,word2".
_BASE_BLOCKLIST = {
    "fuck", "fucking", "fucked", "shit", "shitty", "bitch", "bastard", "asshole", "cunt", "dickhead",
    "motherfucker", "bullshit", "whore", "slut",
}

# Handles that mean "talk to Cro AI". Matched case-insensitively. Keep in step with CRO_HANDLES in src/services/croAi.js.
CRO_HANDLES = ("cro", "croai", "cro_ai", "cro-ai", "cro.ai")
CRO_HANDLE_RE = re.compile(r"(?<![\w@])@(?:%s)(?![A-Za-z0-9])" % "|".join(re.escape(h) for h in CRO_HANDLES), re.I)


def blocklist() -> set[str]:
    extra = {w.strip().lower() for w in os.environ.get("CRO_AI_BLOCKLIST", "").split(",") if w.strip()}
    return _BASE_BLOCKLIST | extra


def has_blocked_term(text: str) -> bool:
    words = set(re.findall(r"[a-z']+", text.lower()))
    return bool(words & blocklist())


def word_count(text: str) -> int:
    return len(re.findall(r"\S+", text or ""))


def looks_english(text: str, threshold: float = 0.85) -> bool:
    """Lingua models English. Skip text that is mostly another script (the n-gram model would only learn noise)."""
    letters = [c for c in text if c.isalpha()]
    if len(letters) < 8:
        return False
    ascii_letters = sum(1 for c in letters if c.isascii())
    return ascii_letters / len(letters) >= threshold


def strip_handles(text: str) -> str:
    """Remove every '@cro' style handle and tidy what is left, e.g. '@cro what is a cat?' -> 'what is a cat?'."""
    out = CRO_HANDLE_RE.sub(" ", text or "")
    out = re.sub(r"\s+", " ", out)
    out = re.sub(r"\s+([,;:.!?])", r"\1", out).strip(" \t\r\n,:;-")
    return out


def has_cro_handle(text: str) -> bool:
    return bool(CRO_HANDLE_RE.search(text or ""))


def _ensure_sentence_end(line: str) -> str:
    line = line.strip()
    if not line:
        return ""
    return line if SENTENCE_END_RE.search(line) else line + "."


def clean_for_learning(text: str, *, min_chars: int = 20, max_chars: int = 1500) -> str | None:
    """Turn a post or comment into plain sentences Lingua can learn from, or None if it is not worth learning.

    Removes links, e-mail addresses, phone numbers, @mentions and code, drops lines with blocked words, and makes
    sure every line ends like a sentence (Lingua splits sentences on punctuation).
    """
    if not text:
        return None
    text = CODE_FENCE_RE.sub(" ", text)
    text = URL_RE.sub(" ", text)
    text = EMAIL_RE.sub(" ", text)
    text = PHONE_RE.sub(" ", text)
    text = MENTION_RE.sub(" ", text)
    text = HASHTAG_RE.sub(r"\1", text)
    text = MARKDOWN_NOISE_RE.sub(" ", text)
    text = re.sub(r"^\s*#{1,6}\s*", "", text, flags=re.M)
    lines = []
    for raw in re.split(r"\n+", text):
        line = re.sub(r"\s+", " ", raw).strip()
        if len(line.split()) < 3 or has_blocked_term(line):
            continue
        lines.append(_ensure_sentence_end(line))
    cleaned = " ".join(lines)[:max_chars].strip()
    if len(cleaned) < min_chars or not looks_english(cleaned):
        return None
    return cleaned


def sanitize_public(text: str, max_chars: int = 1500) -> str:
    """Make text safe for Cro to publish: no pings of other people, no links, no blocked words, bounded length."""
    text = text or ""
    text = URL_RE.sub("", text)
    text = EMAIL_RE.sub("", text)
    text = MENTION_RE.sub(lambda m: m.group(1), text)   # '@someone' -> 'someone' so nobody gets pinged
    text = "\n".join(re.sub(r"[ \t]+", " ", line).rstrip() for line in text.splitlines())
    text = re.sub(r"\n{3,}", "\n\n", text).strip()
    words = text.split(" ")
    kept = [w for w in words if re.sub(r"[^a-z']", "", w.lower()) not in blocklist()]
    text = " ".join(kept)
    return trim_chars(text, max_chars)


def trim_chars(text: str, limit: int) -> str:
    if len(text) <= limit:
        return text
    cut = text[:limit]
    end = max(cut.rfind(". "), cut.rfind("! "), cut.rfind("? "), cut.rfind("\n"))
    if end >= limit * 0.5:
        return cut[: end + 1].rstrip()
    return cut.rstrip() + "…"


def trim_words(text: str, limit: int) -> str:
    """Keep at most `limit` words, preferring to stop at a sentence end."""
    words = text.split()
    if len(words) <= limit:
        return text.strip()
    cut = " ".join(words[:limit])
    end = max(cut.rfind(". "), cut.rfind("! "), cut.rfind("? "))
    if end >= len(cut) * 0.6:
        return cut[: end + 1].strip()
    return cut.strip().rstrip(",;:") + "…"


def slug_tag(topic: str) -> str:
    tag = re.sub(r"[^a-z0-9]+", "", (topic or "").lower())
    return tag[:30] if len(tag) >= 2 else ""
