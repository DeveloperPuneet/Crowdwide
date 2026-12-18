"""A small trainable CBOW language model implemented without numerical runtimes."""
from __future__ import annotations

import copy
import math
import random
import re
from collections import Counter


TOKEN_RE = re.compile(r"[a-z0-9]+(?:['’][a-z0-9]+)?", re.I)
UNKNOWN = "<unk>"
EMBEDDING_SIZE = 16
MAX_VOCABULARY = 768
CONTEXT_WINDOW = 4
MAX_TOKENS_PER_DOCUMENT = 160
NEGATIVE_SAMPLES = 3


def tokenize(text: str) -> list[str]:
    return [token.lower().replace("’", "'") for token in TOKEN_RE.findall(text or "")]


class CompactLanguageModel:
    """Predict the next token from a mean-pooled context and retain learned token vectors."""

    def __init__(self) -> None:
        self.vocabulary = [UNKNOWN]
        self.token_ids = {UNKNOWN: 0}
        self.embeddings: list[list[float]] = [self._initial_vector(UNKNOWN, 0)]
        self.output_weights: list[list[float]] = [[0.0] * EMBEDDING_SIZE]
        self.output_bias = [0.0]
        self.documents_seen = 0
        self.tokens_seen = 0
        self.version = "cro-cbow-untrained"

    @staticmethod
    def _initial_vector(token: str, index: int) -> list[float]:
        rng = random.Random(f"cro-cbow:{index}:{token}")
        scale = 0.1 / math.sqrt(EMBEDDING_SIZE)
        return [rng.uniform(-scale, scale) for _ in range(EMBEDDING_SIZE)]

    def _add_vocabulary(self, documents: list[list[str]]) -> None:
        counts = Counter(token for document in documents for token in document)
        additions = sorted(
            (token for token in counts if token not in self.token_ids),
            key=lambda token: (-counts[token], token),
        )
        for token in additions[:max(0, MAX_VOCABULARY - len(self.vocabulary))]:
            index = len(self.vocabulary)
            self.token_ids[token] = index
            self.vocabulary.append(token)
            self.embeddings.append(self._initial_vector(token, index))
            self.output_weights.append([0.0] * EMBEDDING_SIZE)
            self.output_bias.append(0.0)

    def _context(self, token_ids: list[int], target_index: int) -> tuple[list[int], list[float]]:
        context_ids = token_ids[max(0, target_index - CONTEXT_WINDOW):target_index]
        if not context_ids:
            context_ids = [0]
        inverse = 1.0 / len(context_ids)
        hidden = [
            sum(self.embeddings[token_id][dimension] for token_id in context_ids) * inverse
            for dimension in range(EMBEDDING_SIZE)
        ]
        return context_ids, hidden

    @staticmethod
    def _sigmoid(value: float) -> float:
        value = max(-30.0, min(30.0, value))
        return 1.0 / (1.0 + math.exp(-value))

    def _train_target(self, token_ids: list[int], target_index: int, rng: random.Random) -> None:
        context_ids, hidden = self._context(token_ids, target_index)
        positive = token_ids[target_index]
        targets = [(positive, 1.0)]
        for _ in range(NEGATIVE_SAMPLES):
            negative = rng.randrange(1, len(self.vocabulary))
            while negative == positive and len(self.vocabulary) > 2:
                negative = rng.randrange(1, len(self.vocabulary))
            if negative != positive:
                targets.append((negative, 0.0))

        hidden_gradient = [0.0] * EMBEDDING_SIZE
        for token_id, expected in targets:
            output = self.output_weights[token_id]
            score = sum(hidden[d] * output[d] for d in range(EMBEDDING_SIZE))
            error = expected - self._sigmoid(score + self.output_bias[token_id])
            for dimension in range(EMBEDDING_SIZE):
                hidden_gradient[dimension] += error * output[dimension]
                output[dimension] += 0.035 * error * hidden[dimension]
            self.output_bias[token_id] += 0.035 * error

        scale = 0.035 / len(context_ids)
        for token_id in context_ids:
            vector = self.embeddings[token_id]
            for dimension in range(EMBEDDING_SIZE):
                vector[dimension] += scale * hidden_gradient[dimension]

    def _windows(self, tokenized: list[list[str]]) -> list[tuple[list[int], int]]:
        windows = []
        for words in tokenized:
            ids = [self.token_ids.get(word, 0) for word in words]
            if len(ids) < 3:
                continue
            windows.extend((ids, index) for index in range(2, len(ids)))
        return windows

    def _loss(self, windows: list[tuple[list[int], int]]) -> float:
        if not windows:
            return 0.0
        total = 0.0
        for ids, target_index in windows:
            target = ids[target_index]
            _, hidden = self._context(ids, target_index)
            scores = [
                sum(hidden[d] * weights[d] for d in range(EMBEDDING_SIZE)) + self.output_bias[index]
                for index, weights in enumerate(self.output_weights)
            ]
            maximum = max(scores)
            normalizer = sum(math.exp(score - maximum) for score in scores)
            total += math.log(normalizer) + maximum - scores[target]
        return total / len(windows)

    def train_candidate(self, texts: list[str], batch_id: str) -> tuple["CompactLanguageModel", dict]:
        documents = [tokenize(text)[:MAX_TOKENS_PER_DOCUMENT] for text in texts]
        documents = [document for document in documents if len(document) >= 3]
        if not documents:
            return copy.deepcopy(self), {"accepted": False, "reason": "no-trainable-text", "tokens": 0}

        candidate = copy.deepcopy(self)
        candidate._add_vocabulary(documents)
        windows = candidate._windows(documents)
        validation = [window for i, window in enumerate(windows) if i % 5 == 4]
        training = [window for i, window in enumerate(windows) if i % 5 != 4]
        if not validation and len(windows) > 1:
            validation = [windows[-1]]
            training = windows[:-1]
        if not training or not validation:
            return candidate, {"accepted": False, "reason": "insufficient-validation-data", "tokens": 0}

        before = candidate._loss(validation)
        rng = random.Random(batch_id)
        for epoch in range(2):
            rng.shuffle(training)
            for ids, target_index in training:
                candidate._train_target(ids, target_index, rng)

        after = candidate._loss(validation)
        token_count = sum(len(document) for document in documents)
        valid = math.isfinite(before) and math.isfinite(after) and after <= before + 0.15
        metrics = {
            "accepted": valid,
            "reason": "" if valid else "validation-regression",
            "validationLossBefore": before,
            "validationLossAfter": after,
            "examples": len(documents),
            "tokens": token_count,
            "trainingWindows": len(training),
            "validationWindows": len(validation),
            "batchId": batch_id,
        }
        if valid:
            candidate.documents_seen += len(documents)
            candidate.tokens_seen += token_count
            candidate.version = "cro-cbow-v1"
        return candidate, metrics

    def vector(self, text: str) -> list[float]:
        ids = [self.token_ids[token] for token in tokenize(text) if token in self.token_ids and token != UNKNOWN]
        if not ids:
            return [0.0] * EMBEDDING_SIZE
        return [
            sum(self.embeddings[token_id][dimension] for token_id in ids) / len(ids)
            for dimension in range(EMBEDDING_SIZE)
        ]

    def similarity(self, left: str, right: str) -> float:
        a = self.vector(left)
        b = self.vector(right)
        norm_a = math.sqrt(sum(value * value for value in a))
        norm_b = math.sqrt(sum(value * value for value in b))
        if not norm_a or not norm_b:
            return 0.0
        return sum(x * y for x, y in zip(a, b)) / (norm_a * norm_b)

    def neighbors(self, text: str, limit: int = 8) -> list[str]:
        query = self.vector(text)
        norm_query = math.sqrt(sum(value * value for value in query))
        if not norm_query:
            return []
        results = []
        for index, token in enumerate(self.vocabulary[1:], start=1):
            vector = self.embeddings[index]
            norm = math.sqrt(sum(value * value for value in vector))
            if not norm:
                continue
            score = sum(a * b for a, b in zip(query, vector)) / (norm_query * norm)
            results.append((score, token))
        results.sort(reverse=True)
        return [token for score, token in results[:max(0, limit)] if score > 0.15]

    def generate(self, prompt: str, *, seed: int | None = None, max_tokens: int = 28, top_k: int = 8) -> str:
        words = tokenize(prompt)
        ids = [self.token_ids[word] for word in words if word in self.token_ids]
        if not ids or self.documents_seen == 0:
            return ""
        rng = random.Random(seed)
        generated = []
        for _ in range(max(0, min(64, max_tokens))):
            context = ids[-CONTEXT_WINDOW:]
            hidden = [
                sum(self.embeddings[token_id][dimension] for token_id in context) / len(context)
                for dimension in range(EMBEDDING_SIZE)
            ]
            scores = [
                sum(hidden[d] * weights[d] for d in range(EMBEDDING_SIZE)) + self.output_bias[index]
                for index, weights in enumerate(self.output_weights)
            ]
            options = sorted(range(1, len(scores)), key=scores.__getitem__, reverse=True)[:max(1, top_k)]
            if not options:
                break
            maximum = max(scores[index] for index in options)
            probabilities = [math.exp((scores[index] - maximum) / 0.8) for index in options]
            selected = rng.choices(options, weights=probabilities, k=1)[0]
            if selected == 0:
                break
            ids.append(selected)
            generated.append(self.vocabulary[selected])
            if len(generated) >= 4 and generated[-1] in {"stop", "end"}:
                break
        if not generated:
            return ""
        text = " ".join(generated)
        return text[:1].upper() + text[1:] + "."

    def to_document(self) -> dict:
        return {
            "version": self.version,
            "config": {
                "embeddingSize": EMBEDDING_SIZE,
                "maxVocabulary": MAX_VOCABULARY,
                "contextWindow": CONTEXT_WINDOW,
            },
            "vocabulary": self.vocabulary,
            "embeddings": self.embeddings,
            "outputWeights": self.output_weights,
            "outputBias": self.output_bias,
            "documentsSeen": self.documents_seen,
            "tokensSeen": self.tokens_seen,
        }

    def restore(self, document: dict) -> bool:
        try:
            if document.get("config", {}).get("embeddingSize") != EMBEDDING_SIZE:
                return False
            vocabulary = document["vocabulary"]
            embeddings = document["embeddings"]
            output_weights = document["outputWeights"]
            output_bias = document["outputBias"]
            size = len(vocabulary)
            if not 1 < size <= MAX_VOCABULARY or any(
                len(matrix) != size for matrix in (embeddings, output_weights)
            ) or len(output_bias) != size:
                return False
            if any(len(row) != EMBEDDING_SIZE for row in embeddings + output_weights):
                return False
            numbers = [value for row in embeddings + output_weights for value in row] + output_bias
            if any(not math.isfinite(float(value)) for value in numbers):
                return False
            self.vocabulary = [str(token) for token in vocabulary]
            self.token_ids = {token: index for index, token in enumerate(self.vocabulary)}
            self.embeddings = [[float(value) for value in row] for row in embeddings]
            self.output_weights = [[float(value) for value in row] for row in output_weights]
            self.output_bias = [float(value) for value in output_bias]
            self.documents_seen = int(document.get("documentsSeen") or 0)
            self.tokens_seen = int(document.get("tokensSeen") or 0)
            self.version = str(document.get("version") or "cro-cbow-v1")
        except (KeyError, TypeError, ValueError, OverflowError):
            return False
        return True
