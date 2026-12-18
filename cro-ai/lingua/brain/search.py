"""Evidence retrieval: Lingua's learned corpus (local) and Wikipedia (optional web)."""
from __future__ import annotations

import json
import math
import re
import urllib.parse
import urllib.request
from typing import Callable

from .morph import pluralize, singular

STOP = {
    "the", "a", "an", "is", "are", "was", "were", "of", "in", "on", "at", "to", "and", "or", "what",
    "who", "which", "where", "when", "why", "how", "do", "does", "did", "can", "could", "it", "that",
    "this", "these", "those", "be", "been", "for", "with", "as", "by", "about", "tell", "me", "you",
    "i", "my", "your", "there", "have", "has", "had", "not", "no", "yes", "if", "then", "so", "than",
}


def keywords(text: str) -> list[str]:
    words = re.findall(r"[A-Za-z][A-Za-z'-]*", text.lower())
    seen: list[str] = []
    for w in words:
        if w not in STOP and len(w) > 1 and w not in seen:
            seen.append(w)
    return seen


class LocalSearch:
    """BM25-style retrieval over sentences Lingua has already learned."""

    def __init__(self, con):
        self.con = con

    def available(self) -> bool:
        try:
            return self.con.execute("SELECT 1 FROM learned_sentences LIMIT 1").fetchone() is not None
        except Exception:
            return False

    def find(self, query: str, k: int = 5, must_contain: str | None = None) -> list[dict]:
        terms = keywords(query)
        if not terms:
            return []
        try:
            total = self.con.execute("SELECT COUNT(*) FROM learned_sentences").fetchone()[0]
            if not total:
                return []
            scores: dict[int, float] = {}
            for term in terms[:8]:
                forms = {term, singular(term), pluralize(term)}
                ids: set[int] = set()
                for form in forms:
                    ids.update(
                        r[0] for r in self.con.execute(
                            "SELECT DISTINCT sentence_id FROM sentence_tokens WHERE normalized=? LIMIT 4000", (form,)
                        )
                    )
                if not ids:
                    continue
                idf = math.log(1 + (total - len(ids) + 0.5) / (len(ids) + 0.5))
                for sid in ids:
                    scores[sid] = scores.get(sid, 0.0) + idf
            if not scores:
                return []
            top = sorted(scores.items(), key=lambda kv: -kv[1])[: k * 6]
            out = []
            for sid, score in top:
                row = self.con.execute(
                    "SELECT s.text, d.source FROM learned_sentences s JOIN documents d ON d.id=s.document_id "
                    "WHERE s.sentence_id=? AND d.source NOT LIKE 'brain:%'", (sid,)
                ).fetchone()
                if not row:
                    continue
                text = row[0]
                if must_contain and must_contain.lower() not in text.lower() and singular(must_contain.lower()) not in text.lower():
                    continue
                n_words = max(8, len(text.split()))
                out.append({"text": text, "source": "corpus:" + re.split(r"[\\/]", row[1])[-1], "score": score / math.sqrt(n_words / 12)})
            out.sort(key=lambda d: -d["score"])
            return out[:k]
        except Exception:
            return []


Fetcher = Callable[[str], str]


def default_fetcher(url: str) -> str:
    request = urllib.request.Request(url, headers={"User-Agent": "Lingua-Brain/1.0 (educational project)"})
    with urllib.request.urlopen(request, timeout=8) as response:
        return response.read().decode("utf-8", "replace")


class WebSearch:
    """Wikipedia lookups.  Network errors never propagate: they return no evidence."""

    def __init__(self, fetcher: Fetcher | None = None):
        self.fetch = fetcher or default_fetcher

    def summary(self, term: str) -> dict | None:
        title = urllib.parse.quote(term.strip().replace(" ", "_"))
        try:
            data = json.loads(self.fetch(f"https://en.wikipedia.org/api/rest_v1/page/summary/{title}?redirect=true"))
        except Exception:
            return self._via_search(term)
        if data.get("type") == "disambiguation" or not data.get("extract"):
            return self._via_search(term)
        return {"title": data.get("title", term), "extract": data["extract"],
                "url": data.get("content_urls", {}).get("desktop", {}).get("page", "")}

    def _via_search(self, term: str) -> dict | None:
        try:
            q = urllib.parse.quote(term)
            data = json.loads(self.fetch(
                f"https://en.wikipedia.org/w/api.php?action=opensearch&search={q}&limit=1&format=json"))
            if data[1]:
                title = urllib.parse.quote(data[1][0].replace(" ", "_"))
                page = json.loads(self.fetch(f"https://en.wikipedia.org/api/rest_v1/page/summary/{title}"))
                if page.get("extract") and page.get("type") != "disambiguation":
                    return {"title": page.get("title", data[1][0]), "extract": page["extract"],
                            "url": page.get("content_urls", {}).get("desktop", {}).get("page", "")}
        except Exception:
            pass
        return None
