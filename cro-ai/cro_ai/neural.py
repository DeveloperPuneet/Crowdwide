"""A deliberately small, framework-free classifier used only as a language hint.

No request triggers training.  The built-in rules remain authoritative and this
module can be removed or disabled without changing LINGUA or answer correctness.
"""
from __future__ import annotations

import math
import re
from collections import Counter


TOKEN_RE = re.compile(r"[a-z0-9]+")


class LightweightClassifier:
    def __init__(self):
        self.weights: dict[str, dict[str, float]] = {}
        self.model_version = "lightweight-naive-bayes-v1"
        self.enabled = True

    def restore(self, document: dict | None) -> bool:
        weights = (document or {}).get("weights")
        if not isinstance(weights, dict):
            return False
        clean = {}
        for label, values in weights.items():
            if isinstance(values, dict):
                clean[str(label)] = {str(k): float(v) for k, v in values.items()}
        if clean:
            self.weights = clean
            self.model_version = str((document or {}).get("version") or self.model_version)
            return True
        return False

    @staticmethod
    def _tokens(text: str) -> list[str]:
        return TOKEN_RE.findall((text or "").lower())

    def predict(self, text: str) -> tuple[str, float]:
        if not self.enabled or not self.weights:
            return "unknown", 0.0
        tokens = Counter(self._tokens(text))
        scores: dict[str, float] = {}
        for label, weights in self.weights.items():
            score = float(weights.get("__bias__", 0.0))
            for token, count in tokens.items():
                score += float(weights.get(token, 0.0)) * count
            scores[label] = score
        if not scores:
            return "unknown", 0.0
        label = max(scores, key=scores.get)
        best = scores[label]
        second = sorted(scores.values(), reverse=True)[1] if len(scores) > 1 else best - 1
        confidence = 1.0 / (1.0 + math.exp(-(best - second))) if second < best else 0.5
        return label, round(confidence, 3)

    def similarity(self, left: str, right: str) -> float:
        a = set(self._tokens(left))
        b = set(self._tokens(right))
        if not a or not b:
            return 0.0
        return len(a & b) / math.sqrt(len(a) * len(b))
