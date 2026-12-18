"""Start Cro AI:  MONGODB_URI=... python run.py   (see README.md for every setting)."""
from __future__ import annotations

import logging
import os
import sys
import threading
import signal

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

from pymongo import MongoClient  # noqa: E402
from pymongo.errors import ConfigurationError  # noqa: E402

from cro_ai.brain import CroBrain  # noqa: E402
from cro_ai.config import Settings  # noqa: E402
from cro_ai.server import make_server  # noqa: E402
from cro_ai.service import CroService  # noqa: E402
from cro_ai.store import Store  # noqa: E402


def main() -> int:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    settings = Settings.from_env()
    if not settings.mongodb_uri:
        print("MONGODB_URI is not set. Use the same connection string as the Crowdwide website.", file=sys.stderr)
        return 2
    client = MongoClient(settings.mongodb_uri, tz_aware=True, serverSelectionTimeoutMS=15000)
    try:
        db = client.get_default_database()
    except ConfigurationError:
        db = client[settings.mongodb_name or "crowdwide"]
    client.admin.command("ping")
    logging.info("Connected to MongoDB database %r", db.name)

    brain = CroBrain(settings.db_path, research=settings.research, web=settings.web_lookup,
                     learn_facts=settings.learn_facts, seed=settings.seed, mongo_db=db)
    brain.flush_to_mongo()
    service = CroService(settings, Store(db), brain)
    stop, wake = threading.Event(), threading.Event()
    def request_stop(*_):
        stop.set()
        wake.set()

    signal.signal(signal.SIGTERM, request_stop)
    if hasattr(signal, "SIGINT"):
        signal.signal(signal.SIGINT, request_stop)

    def status() -> dict:
        return {"queue": service.store.pending_job_count(), "catchingUp": service.backlog}

    server = make_server(settings.port, settings.token, wake, status)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    logging.info("Listening on port %s (GET /health, POST /wake)", settings.port)
    try:
        service.run_forever(stop, wake)
    except KeyboardInterrupt:
        stop.set()
    finally:
        stop.set()
        try:
            brain.flush_to_mongo()
        except Exception:
            logging.exception("Could not persist Lingua brain during shutdown")
        server.shutdown()
        client.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
