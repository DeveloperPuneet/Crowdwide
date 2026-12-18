"""Settings for the Cro AI service, all read from environment variables.

Nothing here is secret except MONGODB_URI (the same connection string Crowdwide itself uses) and
CRO_AI_TOKEN (a shared secret the website sends when it wakes this service).
"""
from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent


def _flag(name: str, default: bool) -> bool:
    raw = os.environ.get(name)
    if raw is None or raw.strip() == "":
        return default
    return raw.strip().lower() in {"1", "true", "on", "yes", "y"}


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
    db_path: Path = field(default_factory=lambda: HERE / "data" / "cro.sqlite3")
    poll_seconds: int = 5                      # how often the job queue is checked when nobody woke us
    learn_every_minutes: int = 10              # how often to look for new public posts once caught up
    learn_slice: int = 25                      # documents learned per slice (keeps replies responsive)
    persist_every_slices: int = 5              # snapshot full brain to MongoDB after this many slices
    learn_cold_start_max: int = 4000           # on a fresh database, learn at most this many recent items
    learn_facts: bool = False                  # also turn posts into logic "facts" (off: opinions are not facts)
    research: bool = False                     # let the brain search what it has learned from the community
    web_lookup: bool = False                   # let the brain look things up on Wikipedia
    autopost_hours: int = 24                   # Cro proposes one post/poll of its own this often (0 = never)
    max_reply_chars: int = 1500
    port: int = 8100
    token: str = ""
    seed: int | None = None
    max_job_attempts: int = 3
    learning_job_attempts: int = 3

    @classmethod
    def from_env(cls) -> "Settings":
        env = os.environ
        seed_raw = env.get("CRO_AI_SEED", "").strip()
        return cls(
            mongodb_uri=env.get("MONGODB_URI", "").strip(),
            mongodb_name=env.get("CRO_AI_DB_NAME", "").strip(),
            cro_email=(env.get("CRO_AI_EMAIL", "").strip() or "cro@crowdwide.ai").lower(),
            db_path=Path(env.get("CRO_AI_DB_PATH", "").strip() or HERE / "data" / "cro.sqlite3"),
            poll_seconds=_int("CRO_AI_POLL_SECONDS", 5, 1, 300),
            learn_every_minutes=_int("CRO_AI_LEARN_EVERY_MINUTES", 10, 1, 1440),
            learn_slice=_int("CRO_AI_LEARN_SLICE", 25, 1, 500),
            persist_every_slices=_int("CRO_AI_PERSIST_EVERY_SLICES", 5, 1, 100),
            learn_cold_start_max=_int("CRO_AI_LEARN_MAX", 4000, 0, 100000),
            learn_facts=_flag("CRO_AI_LEARN_FACTS", False),
            research=_flag("CRO_AI_RESEARCH", False),
            web_lookup=_flag("CRO_AI_WEB_LOOKUP", False),
            autopost_hours=_int("CRO_AI_AUTOPOST_HOURS", 24, 0, 24 * 30),
            max_reply_chars=_int("CRO_AI_MAX_REPLY_CHARS", 1500, 200, 1900),
            port=_int("CRO_AI_PORT", 8100, 1, 65535),
            token=env.get("CRO_AI_TOKEN", "").strip(),
            seed=int(seed_raw) if seed_raw.lstrip("-").isdigit() else None,
            learning_job_attempts=_int("CRO_AI_LEARNING_JOB_ATTEMPTS", 3, 1, 10),
        )
