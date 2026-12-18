"""Settings for the Cro AI service, all read from environment variables.

Nothing here is secret except MONGODB_URI (the same connection string Crowdwide itself uses) and
CRO_AI_TOKEN (a shared secret the website sends when it wakes this service).
"""
from __future__ import annotations

import os
from dataclasses import dataclass


def _int(name: str, default: int, low: int | None = None, high: int | None = None) -> int:
    try:
        value = int(os.environ.get(name, "").strip() or default)
    except ValueError:
        value = default
    if low is not None:
        value = max(low, value)
    if high is not None:
        value = min(high, value)
    return value


@dataclass
class Settings:
    mongodb_uri: str = ""
    mongodb_name: str = ""                     # only needed when the URI has no database path
    cro_email: str = "cro@crowdwide.ai"        # must match CRO_AI_EMAIL on the website
    poll_seconds: int = 5                      # how often the job queue is checked when nobody woke us
    learn_every_minutes: int = 10              # how often to look for new public posts once caught up
    learn_slice: int = 25                      # documents learned per slice (keeps replies responsive)
    learn_cold_start_max: int = 4000           # on a fresh database, learn at most this many recent items
    train_batch_size: int = 4                  # bounded examples trained when the worker is idle
    autopost_hours: int = 24                   # Cro proposes one post/poll of its own this often (0 = never)
    max_reply_chars: int = 1500
    port: int = 8100
    token: str = ""
    max_job_attempts: int = 3
    learning_job_attempts: int = 3

    @classmethod
    def from_env(cls) -> "Settings":
        env = os.environ
        return cls(
            mongodb_uri=env.get("MONGODB_URI", "").strip(),
            mongodb_name=env.get("CRO_AI_DB_NAME", "").strip(),
            cro_email=(env.get("CRO_AI_EMAIL", "").strip() or "cro@crowdwide.ai").lower(),
            poll_seconds=_int("CRO_AI_POLL_SECONDS", 5, 1, 300),
            learn_every_minutes=_int("CRO_AI_LEARN_EVERY_MINUTES", 10, 1, 1440),
            learn_slice=_int("CRO_AI_LEARN_SLICE", 25, 1, 500),
            learn_cold_start_max=_int("CRO_AI_LEARN_MAX", 4000, 0, 100000),
            train_batch_size=_int("CRO_AI_TRAIN_BATCH_SIZE", 4, 1, 16),
            autopost_hours=_int("CRO_AI_AUTOPOST_HOURS", 24, 0, 24 * 30),
            max_reply_chars=_int("CRO_AI_MAX_REPLY_CHARS", 1500, 200, 1900),
            port=_int("CRO_AI_PORT", 8100, 1, 65535),
            token=env.get("CRO_AI_TOKEN", "").strip(),
            learning_job_attempts=_int("CRO_AI_LEARNING_JOB_ATTEMPTS", 3, 1, 10),
        )
