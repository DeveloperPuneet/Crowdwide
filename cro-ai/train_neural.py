"""Offline training utility for the framework-free Cro intent classifier.

Run separately; normal Crowdwide requests and the Cro worker never train a model.
Usage: MONGODB_URI=... python cro-ai/train_neural.py
"""
from __future__ import annotations

import os
import sys
from collections import defaultdict
from datetime import datetime, timezone

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from pymongo import MongoClient


EXAMPLES = {
    "define": ["what is a cat", "define cats", "tell me about cats", "explain a cat"],
    "why": ["why do cats purr", "why does rain fall"],
    "how": ["how do cats communicate", "how does the platform work"],
    "who": ["who is Cro", "who created this"],
    "where": ["where is a cat", "where does it live"],
    "when": ["when did it happen", "when was it released"],
    "compare": ["compare cats and dogs", "cats versus dogs"],
}


def main() -> int:
    uri = os.environ.get("MONGODB_URI", "").strip()
    if not uri:
        raise SystemExit("MONGODB_URI is required")
    client = MongoClient(uri, serverSelectionTimeoutMS=15000)
    db = client.get_default_database()
    weights: dict[str, dict[str, float]] = {}
    counts = defaultdict(int)
    for label, examples in EXAMPLES.items():
        weights[label] = {"__bias__": 0.0}
        for text in examples:
            for token in text.lower().replace("?", " ").split():
                token = "".join(c for c in token if c.isalnum())
                if token:
                    weights[label][token] = weights[label].get(token, 0.0) + 1.0
                    counts[label] += 1
        db["cro_training_examples"].insert_many([
            {"intent": label, "text": text, "source": "offline-builtin", "split": "train",
             "createdAt": datetime.now(timezone.utc)}
            for text in examples
        ])
    now = datetime.now(timezone.utc)
    db["cro_neural_models"].update_many({"name": "cro-intent"}, {"$set": {"active": False}})
    db["cro_neural_models"].insert_one({
        "name": "cro-intent",
        "version": "lightweight-naive-bayes-v2",
        "framework": "none",
        "active": True,
        "weights": weights,
        "config": {"maxTokens": 256, "offlineTraining": True},
        "trainingMetadata": {"method": "token-count", "trained": True, "examples": sum(counts.values())},
        "createdAt": now,
    })
    db["cro_model_metrics"].insert_one({
        "modelName": "cro-intent", "version": "lightweight-naive-bayes-v2",
        "metrics": {"examples": sum(counts.values())}, "createdAt": now,
    })
    print("Stored lightweight Cro intent model in MongoDB.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
