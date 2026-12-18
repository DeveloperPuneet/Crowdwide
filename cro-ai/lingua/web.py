from __future__ import annotations

import argparse
from datetime import datetime, timezone
from email.parser import BytesParser
from email.policy import default as email_policy
import json
import logging
import mimetypes
from pathlib import Path
import re
import sqlite3
import tempfile
import threading
from urllib.parse import parse_qs, unquote, urlsplit
from uuid import uuid4
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from .config import DB_PATH
from .database import connect
from .learner import LanguageLearner


LOG = logging.getLogger("lingua.web")
STATIC_DIR = Path(__file__).with_name("web_static")
MAX_JSON_BYTES = 1_000_000
MAX_UPLOAD_BYTES = 100 * 1024 * 1024
ALLOWED_UPLOAD_SUFFIXES = {".txt", ".md"}
STATIC_FILES = {
    "/": "index.html",
    "/app.js": "app.js",
    "/styles.css": "styles.css",
    "/mind.js": "mind.js",
}
REDIRECTS = {"/brain": "/#/brain", "/combined": "/#/combined", "/language": "/#/dashboard"}


class OperationCancelled(Exception):
    pass


def _migration_required(path: Path) -> bool:
    uri = f"{path.resolve().as_uri()}?mode=ro"
    try:
        con = sqlite3.connect(uri, uri=True)
        try:
            tables = {
                row[0] for row in con.execute(
                    "SELECT name FROM sqlite_master WHERE type='table'"
                )
            }
            if "metadata" not in tables or "documents" not in tables:
                return True
            metadata = dict(con.execute("SELECT key,value FROM metadata"))
            if (
                metadata.get("schema_version") != "4"
                or metadata.get("generation_model_version") != "1"
                or metadata.get("category_evidence_model_version") != "2"
            ):
                return True
            for index in con.execute("PRAGMA index_list('documents')"):
                if index[2]:
                    index_name = index[1].replace('"', '""')
                    columns = [column[2] for column in con.execute(
                        f'PRAGMA index_info("{index_name}")'
                    )]
                    if columns == ["source"]:
                        return True
            return False
        finally:
            con.close()
    except sqlite3.Error:
        return True


def _backup_connection(source: sqlite3.Connection, database_path: Path) -> Path:
    backup_dir = database_path.parent / "backups"
    backup_dir.mkdir(parents=True, exist_ok=True)
    timestamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
    destination_path = backup_dir / f"{database_path.stem}-{timestamp}.sqlite3"
    destination = sqlite3.connect(destination_path)
    try:
        source.backup(destination)
        integrity = destination.execute("PRAGMA integrity_check").fetchone()[0]
        if integrity != "ok":
            raise RuntimeError(f"database backup integrity check failed: {integrity}")
    finally:
        destination.close()
    return destination_path


class WebOperation:
    def __init__(self, kind: str):
        self.id = uuid4().hex
        self.kind = kind
        self.status = "pending"
        self.progress = {}
        self.result = None
        self.error = None
        self.cancel_event = threading.Event()
        self._events: list[dict] = []
        self._condition = threading.Condition()
        self.created_at = datetime.now(timezone.utc).isoformat()
        self.updated_at = self.created_at

    def publish(self, event: str, data: dict) -> None:
        with self._condition:
            self.updated_at = datetime.now(timezone.utc).isoformat()
            if event == "progress":
                self.progress = dict(data)
            self._events.append({
                "id": len(self._events) + 1,
                "event": event,
                "data": data,
            })
            self._condition.notify_all()

    def set_status(self, status: str) -> None:
        with self._condition:
            self.status = status
            self.updated_at = datetime.now(timezone.utc).isoformat()
            self._condition.notify_all()

    def snapshot(self) -> dict:
        with self._condition:
            return {
                "operation_id": self.id,
                "kind": self.kind,
                "status": self.status,
                "progress": dict(self.progress),
                "result": self.result,
                "error": self.error,
                "created_at": self.created_at,
                "updated_at": self.updated_at,
            }

    def events_after(self, index: int, timeout: float = 1.0) -> list[dict]:
        with self._condition:
            if index >= len(self._events) and self.status in {"pending", "running"}:
                self._condition.wait(timeout)
            return self._events[index:]

    @property
    def event_count(self) -> int:
        with self._condition:
            return len(self._events)


class WebApplication:
    def __init__(self, database_path: str | Path = DB_PATH, web_lookup: bool = False):
        self.web_lookup = web_lookup
        self.database_path = Path(database_path).expanduser().resolve()
        self.database_path.parent.mkdir(parents=True, exist_ok=True)
        self.automatic_backup = None
        if self.database_path.exists() and self.database_path.stat().st_size:
            if _migration_required(self.database_path):
                read_only = sqlite3.connect(
                    f"{self.database_path.as_uri()}?mode=ro",
                    uri=True,
                )
                try:
                    self.automatic_backup = _backup_connection(
                        read_only,
                        self.database_path,
                    )
                finally:
                    read_only.close()
        self.connection = connect(
            self.database_path,
            check_same_thread=False,
        )
        self.learner = LanguageLearner(self.connection)
        self._mind = None
        self._companion = None
        self.database_lock = threading.RLock()
        self._operations_lock = threading.Lock()
        self.operations: dict[str, WebOperation] = {}

    @property
    def mind(self):
        from .brain.mind import Mind

        with self.database_lock:
            if self._mind is None:
                self._mind = Mind(self.connection, learner=self.learner, web=self.web_lookup)
                if not self._mind.has_knowledge():
                    self._mind.load_starter()
            return self._mind

    @property
    def companion(self):
        from .companion import Companion

        mind = self.mind
        with self.database_lock:
            if self._companion is None:
                self._companion = Companion(mind, self.learner)
            return self._companion

    def close(self) -> None:
        with self.database_lock:
            self.connection.close()

    def start_operation(self, kind: str, work) -> WebOperation | None:
        with self._operations_lock:
            for operation in self.operations.values():
                if operation.kind == kind and operation.status in {
                    "pending", "running",
                }:
                    return None
            while len(self.operations) >= 200:
                finished_id = next(
                    (
                        operation_id
                        for operation_id, item in self.operations.items()
                        if item.status not in {"pending", "running"}
                    ),
                    None,
                )
                if finished_id is None:
                    break
                del self.operations[finished_id]
            operation = WebOperation(kind)
            self.operations[operation.id] = operation

        def run() -> None:
            operation.set_status("running")
            operation.publish("status", {"status": "running"})
            try:
                with self.database_lock:
                    result = work(operation)
                with operation._condition:
                    operation.result = result
                operation.publish("result", result)
                cancelled = (
                    operation.cancel_event.is_set()
                    and isinstance(result, dict)
                    and result.get("generation_profile", {}).get(
                        "termination_reason"
                    ) == "interrupted"
                )
                final_status = "cancelled" if cancelled else "completed"
                operation.publish("done", {"status": final_status})
                operation.set_status(final_status)
            except OperationCancelled:
                operation.publish("done", {"status": "cancelled"})
                operation.set_status("cancelled")
            except Exception as error:
                LOG.exception("Web operation %s failed", operation.id)
                with operation._condition:
                    operation.error = str(error)
                operation.publish("operation_error", {"message": str(error)})
                operation.publish("done", {"status": "failed"})
                operation.set_status("failed")

        thread = threading.Thread(
            target=run,
            name=f"lingua-web-{kind}-{operation.id[:8]}",
            daemon=True,
        )
        thread.start()
        return operation

    def operation(self, operation_id: str) -> WebOperation | None:
        return self.operations.get(operation_id)


def _brain_facts(mind, search: str, limit: int) -> dict:
    from .brain.logic import Lit

    rows = mind.con.execute(
        "SELECT neg, pred, a, b, source, trust FROM brain_facts ORDER BY id DESC"
    ).fetchall()
    items = []
    for neg, pred, a, b, source, trust in rows:
        text = mind.say(Lit(bool(neg), pred, a, b))
        if search and search not in text.lower():
            continue
        items.append({"text": text, "source": source, "trust": trust})
        if len(items) >= limit:
            break
    return {"total": len(rows), "items": items, "stats": mind.stats(),
            "rules": [r[0] for r in mind.con.execute("SELECT spec FROM brain_rules").fetchall()][:50]}


def _safe_limit(value: str | None, default: int = 50, maximum: int = 500) -> int:
    if value is None:
        return default
    try:
        parsed = int(value)
    except ValueError as error:
        raise ValueError("limit must be an integer") from error
    if not 1 <= parsed <= maximum:
        raise ValueError(f"limit must be between 1 and {maximum}")
    return parsed


def _database_size(app: WebApplication) -> int:
    size = 0
    for candidate in (
        app.database_path,
        Path(f"{app.database_path}-wal"),
        Path(f"{app.database_path}-shm"),
    ):
        try:
            size += candidate.stat().st_size
        except FileNotFoundError:
            pass
    return size


def _dashboard(app: WebApplication) -> dict:
    with app.database_lock:
        stats = app.learner.stats()
        generation = app.learner.generation_stats()
        page = app.connection.execute(
            "PRAGMA page_count"
        ).fetchone()[0]
        page_size = app.connection.execute(
            "PRAGMA page_size"
        ).fetchone()[0]
        recent_learning = [
            dict(row) for row in app.connection.execute(
                "SELECT events.event_type,events.details_json,events.created_at,"
                "documents.source FROM learning_events AS events "
                "LEFT JOIN documents ON documents.id=events.document_id "
                "ORDER BY events.event_id DESC LIMIT 8"
            ).fetchall()
        ]
        recent_generation = [
            dict(row) for row in app.connection.execute(
                "SELECT prompt_token_count,output_count,generated_token_count,"
                "status,duration_ms,created_at FROM generation_history "
                "ORDER BY generation_id DESC LIMIT 8"
            ).fetchall()
        ]
    return {
        "status": "online",
        "database": {
            "path": str(app.database_path),
            "exists": app.database_path.exists(),
            "size_bytes": _database_size(app),
            "page_count": page,
            "page_size": page_size,
            "integrity": "connected",
            "automatic_backup": (
                str(app.automatic_backup) if app.automatic_backup else None
            ),
        },
        "stats": stats,
        "generation": generation,
        "recent_learning": recent_learning,
        "recent_generation": recent_generation,
    }


def _vocabulary(
    app: WebApplication,
    query: str,
    sort: str,
    limit: int,
    offset: int = 0,
) -> dict:
    order_by = {
        "frequency_desc": "frequency DESC, words.word COLLATE NOCASE",
        "frequency_asc": "frequency ASC, words.word COLLATE NOCASE",
        "token_asc": "words.word COLLATE NOCASE ASC",
        "token_desc": "words.word COLLATE NOCASE DESC",
    }.get(sort)
    if order_by is None:
        raise ValueError("unsupported vocabulary sort order")
    escaped = query.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    with app.database_lock:
        rows = app.connection.execute(
            "SELECT words.word, words.count AS frequency, "
            "(SELECT hypotheses.category FROM category_hypotheses AS hypotheses "
            "WHERE hypotheses.token=words.word "
            "ORDER BY hypotheses.confidence DESC,hypotheses.evidence_count DESC LIMIT 1) "
            "AS category, "
            "(SELECT hypotheses.confidence FROM category_hypotheses AS hypotheses "
            "WHERE hypotheses.token=words.word "
            "ORDER BY hypotheses.confidence DESC,hypotheses.evidence_count DESC LIMIT 1) "
            "AS confidence "
            "FROM word_stats AS words WHERE words.word LIKE ? ESCAPE '\\' "
            f"ORDER BY {order_by} LIMIT ? OFFSET ?",
            (f"%{escaped}%", limit, offset),
        ).fetchall()
        total = app.connection.execute(
            "SELECT COUNT(*) FROM word_stats WHERE word LIKE ? ESCAPE '\\'",
            (f"%{escaped}%",),
        ).fetchone()[0]
    return {
        "query": query,
        "sort": sort,
        "total": total,
        "offset": offset,
        "items": [dict(row) for row in rows],
    }


def _safe_offset(value: str | None, maximum: int = 1_000_000) -> int:
    if value is None:
        return 0
    try:
        parsed = int(value)
    except ValueError as error:
        raise ValueError("offset must be an integer") from error
    if not 0 <= parsed <= maximum:
        raise ValueError(f"offset must be between 0 and {maximum}")
    return parsed


def _vocabulary_detail(app: WebApplication, token: str) -> dict:
    token = token.casefold()
    with app.database_lock:
        word = app.connection.execute(
            "SELECT word,count AS frequency FROM word_stats WHERE word=?",
            (token,),
        ).fetchone()
        if word is None:
            raise KeyError(f"No learned vocabulary entry for '{token}'.")
        categories = [
            dict(row) for row in app.connection.execute(
                "SELECT token,category,evidence_count,confidence,updated_at "
                "FROM category_hypotheses WHERE token=? "
                "ORDER BY confidence DESC,evidence_count DESC",
                (token,),
            ).fetchall()
        ]
        evidence = [
            dict(row) for row in app.connection.execute(
                "SELECT example,evidence_type,SUM(occurrence_count) AS occurrences "
                "FROM category_evidence_summary WHERE token=? "
                "GROUP BY example,evidence_type "
                "ORDER BY MAX(quality_weight) DESC,example LIMIT 12",
                (token,),
            ).fetchall()
        ]
        examples = [
            row[0] for row in app.connection.execute(
                "SELECT DISTINCT text FROM learned_sentences "
                "WHERE instr(lower(text),?)>0 ORDER BY sentence_id DESC LIMIT 8",
                (token,),
            ).fetchall()
        ]
    return {
        "word": dict(word),
        "categories": categories,
        "evidence": evidence,
        "examples": examples,
        "interpretation": "Category confidence is a heuristic evidence score, not a probability.",
    }


def _grammar_items(app: WebApplication, search: str, limit: int) -> list[dict]:
    if not search:
        with app.database_lock:
            return app.learner.grammar(limit=limit)
    escaped = search.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    pattern = f"%{escaped}%"
    with app.database_lock:
        candidates = app.connection.execute(
            "SELECT candidate_id,pattern,construction,support_count,"
            "exception_count,variation_count,confidence "
            "FROM grammar_candidates WHERE support_count>=2 AND ("
            "pattern LIKE ? ESCAPE '\\' OR construction LIKE ? ESCAPE '\\' OR "
            "EXISTS (SELECT 1 FROM grammar_evidence "
            "WHERE candidate_id=grammar_candidates.candidate_id "
            "AND example LIKE ? ESCAPE '\\')) "
            "ORDER BY support_count DESC,confidence DESC,pattern LIMIT ?",
            (pattern, pattern, pattern, limit),
        ).fetchall()
        results = []
        for candidate in candidates:
            evidence = app.connection.execute(
                "SELECT evidence_type,example FROM grammar_evidence "
                "WHERE candidate_id=? ORDER BY "
                "CASE evidence_type WHEN 'support' THEN 0 "
                "WHEN 'exception' THEN 1 ELSE 2 END,evidence_id DESC LIMIT 9",
                (candidate["candidate_id"],),
            ).fetchall()
            results.append({
                "pattern": candidate["pattern"],
                "construction": candidate["construction"],
                "support_count": candidate["support_count"],
                "exception_count": candidate["exception_count"],
                "variation_count": candidate["variation_count"],
                "confidence": candidate["confidence"],
                "supporting_examples": [
                    row["example"] for row in evidence
                    if row["evidence_type"] == "support"
                ],
                "exceptions": [
                    row["example"] for row in evidence
                    if row["evidence_type"] == "exception"
                ],
                "variations": [
                    row["example"] for row in evidence
                    if row["evidence_type"] == "variation"
                ],
            })
    return results


def _context_detail(app: WebApplication, token: str, limit: int) -> dict:
    with app.database_lock:
        result = app.learner.context(token, limit)
        examples = [
            row[0] for row in app.connection.execute(
                "SELECT DISTINCT sentence.text FROM context_observations AS observations "
                "JOIN learned_sentences AS sentence "
                "ON sentence.sentence_id=observations.sentence_id "
                "WHERE observations.token=? "
                "ORDER BY sentence.sentence_id DESC LIMIT ?",
                (token.casefold(), limit),
            ).fetchall()
        ]
        categories = [
            dict(row) for row in app.connection.execute(
                "SELECT category,evidence_count,confidence FROM category_hypotheses "
                "WHERE token=? ORDER BY confidence DESC,evidence_count DESC",
                (token.casefold(),),
            ).fetchall()
        ]
        patterns = [
            dict(row) for row in app.connection.execute(
                "SELECT candidates.pattern,candidates.construction,"
                "candidates.support_count,candidates.confidence "
                "FROM grammar_candidates AS candidates "
                "JOIN grammar_evidence AS evidence "
                "ON evidence.candidate_id=candidates.candidate_id "
                "WHERE instr(lower(evidence.example),?)>0 "
                "AND candidates.support_count>=2 "
                "GROUP BY candidates.candidate_id "
                "ORDER BY candidates.support_count DESC,candidates.confidence DESC "
                "LIMIT ?",
                (token.casefold(), limit),
            ).fetchall()
        ]
    return {
        **result,
        "examples": examples,
        "categories": categories,
        "related_patterns": patterns,
    }


def _parse_upload(body: bytes, content_type: str) -> list[tuple[str, bytes]]:
    message = BytesParser(policy=email_policy).parsebytes(
        b"Content-Type: "
        + content_type.encode("ascii", "strict")
        + b"\r\nMIME-Version: 1.0\r\n\r\n"
        + body
    )
    if not message.is_multipart():
        raise ValueError("upload must use multipart/form-data")
    files = []
    for part in message.iter_parts():
        filename = part.get_filename()
        if not filename:
            continue
        name = Path(filename.replace("\\", "/")).name
        if Path(name).suffix.casefold() not in ALLOWED_UPLOAD_SUFFIXES:
            raise ValueError(f"unsupported document type: {name}")
        payload = part.get_payload(decode=True) or b""
        if not payload.strip():
            raise ValueError(f"{name} is empty")
        try:
            payload.decode("utf-8")
        except UnicodeDecodeError as error:
            raise ValueError(f"{name} must be UTF-8 encoded text") from error
        files.append((name, payload))
    if not files:
        raise ValueError("select at least one .txt or .md file")
    return files


class LinguaRequestHandler(BaseHTTPRequestHandler):
    server_version = "LINGUA-Web/1.0"

    @property
    def app(self) -> WebApplication:
        return self.server.app

    def log_message(self, format_string: str, *args) -> None:
        LOG.info("%s - %s", self.address_string(), format_string % args)

    def _json(self, status: int, payload: dict) -> None:
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(data)

    def _read_body(self, maximum: int) -> bytes:
        raw_length = self.headers.get("Content-Length")
        if raw_length is None:
            raise ValueError("Content-Length is required")
        try:
            length = int(raw_length)
        except ValueError as error:
            raise ValueError("invalid Content-Length") from error
        if length < 0:
            raise ValueError("invalid Content-Length")
        if length > maximum:
            raise OverflowError(f"request exceeds the {maximum}-byte limit")
        body = self.rfile.read(length)
        if len(body) != length:
            raise ValueError("request body ended before Content-Length bytes arrived")
        return body

    def _json_body(self) -> dict:
        content_type = self.headers.get_content_type()
        if content_type != "application/json":
            raise ValueError("Content-Type must be application/json")
        try:
            payload = json.loads(self._read_body(MAX_JSON_BYTES))
        except (json.JSONDecodeError, UnicodeDecodeError) as error:
            raise ValueError("request body must contain valid JSON") from error
        if not isinstance(payload, dict):
            raise ValueError("request body must be a JSON object")
        return payload

    def _check_origin(self) -> None:
        origin = self.headers.get("Origin")
        if not origin:
            return
        parsed = urlsplit(origin)
        if parsed.netloc.casefold() != self.headers.get("Host", "").casefold():
            raise PermissionError("cross-origin requests are not allowed")

    def do_GET(self) -> None:
        request = urlsplit(self.path)
        path = request.path
        query = parse_qs(request.query)
        try:
            if path in STATIC_FILES:
                self._static(STATIC_FILES[path])
            elif path in REDIRECTS:
                self.send_response(302)
                self.send_header("Location", REDIRECTS[path])
                self.send_header("Content-Length", "0")
                self.end_headers()
            elif path == "/api/health":
                with self.app.database_lock:
                    self.app.connection.execute("SELECT 1").fetchone()
                self._json(200, {
                    "status": "online",
                    "database_integrity": "connected",
                })
            elif path == "/api/dashboard":
                self._json(200, _dashboard(self.app))
            elif path == "/api/brain/facts":
                mind = self.app.mind
                search = (query.get("search", [""])[0] or "").strip().lower()
                limit = _safe_limit(query.get("limit", [None])[0], 100, 500)
                with self.app.database_lock:
                    self._json(200, _brain_facts(mind, search, limit))
            elif path == "/api/brain/stats":
                mind = self.app.mind
                with self.app.database_lock:
                    self._json(200, mind.stats())
            elif path == "/api/settings":
                with self.app.database_lock:
                    settings = {
                        "generation": self.app.learner.generation_settings(),
                        "database": {
                            "path": str(self.app.database_path),
                            "exists": self.app.database_path.exists(),
                            "size_bytes": _database_size(self.app),
                            "integrity": "connected",
                        },
                        "automatic_backup": (
                            str(self.app.automatic_backup)
                            if self.app.automatic_backup else None
                        ),
                        "automatic_backup_name": (
                            self.app.automatic_backup.name
                            if self.app.automatic_backup else None
                        ),
                    }
                self._json(200, settings)
            elif path == "/api/vocabulary":
                self._json(200, _vocabulary(
                    self.app,
                    query.get("q", [""])[0],
                    query.get("sort", ["frequency_desc"])[0],
                    _safe_limit(query.get("limit", [None])[0], 50, 500),
                    _safe_offset(query.get("offset", [None])[0]),
                ))
            elif path.startswith("/api/vocabulary/"):
                token = unquote(path.removeprefix("/api/vocabulary/"))
                self._json(200, _vocabulary_detail(self.app, token))
            elif path == "/api/categories":
                search = query.get("q", [""])[0]
                limit = _safe_limit(query.get("limit", [None])[0], 100, 500)
                escaped = search.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
                with self.app.database_lock:
                    rows = self.app.connection.execute(
                        "SELECT token,category,evidence_count,confidence,updated_at "
                        "FROM category_hypotheses "
                        "WHERE token LIKE ? ESCAPE '\\' "
                        "ORDER BY confidence DESC,evidence_count DESC,token,category "
                        "LIMIT ?",
                        (f"%{escaped}%", limit),
                    ).fetchall()
                self._json(200, {"items": [dict(row) for row in rows]})
            elif path == "/api/grammar":
                search = query.get("q", [""])[0].casefold()
                limit = _safe_limit(query.get("limit", [None])[0], 100, 500)
                self._json(200, {
                    "items": _grammar_items(self.app, search, limit),
                })
            elif path.startswith("/api/context/"):
                token = unquote(path.removeprefix("/api/context/"))
                self._json(200, _context_detail(
                    self.app,
                    token,
                    _safe_limit(query.get("limit", [None])[0], 12, 100),
                ))
            elif path.startswith("/api/backups/"):
                name = unquote(path.removeprefix("/api/backups/"))
                if not re.fullmatch(r"[A-Za-z0-9._-]+\.sqlite3", name):
                    self._json(404, {"error": "Backup not found"})
                    return
                backup_dir = (self.app.database_path.parent / "backups").resolve()
                backup = (backup_dir / name).resolve()
                if backup.parent != backup_dir or not backup.is_file():
                    self._json(404, {"error": "Backup not found"})
                    return
                self._download_file(backup)
            elif path == "/api/activity":
                dashboard = _dashboard(self.app)
                self._json(200, {
                    "recent_learning": dashboard["recent_learning"],
                    "recent_generation": dashboard["recent_generation"],
                })
            elif path == "/api/export":
                with self.app.database_lock:
                    snapshot = _dashboard(self.app)
                    patterns = self.app.learner.grammar(limit=500)
                    generation = self.app.learner.generation_stats()
                self._download_json("lingua-statistics.json", {
                    "exported_at": datetime.now(timezone.utc).isoformat(),
                    "dashboard": snapshot,
                    "patterns": patterns,
                    "generation": generation,
                })
            elif path.startswith("/api/operations/"):
                self._get_operation(path, query)
            else:
                self._json(404, {"error": "Not found"})
        except KeyError as error:
            self._json(404, {"error": str(error).strip("'")})
        except (ValueError, OverflowError) as error:
            self._json(400 if not isinstance(error, OverflowError) else 413, {
                "error": str(error),
            })
        except Exception as error:
            LOG.exception("GET %s failed", path)
            self._json(500, {"error": str(error)})

    def do_POST(self) -> None:
        request = urlsplit(self.path)
        path = request.path
        try:
            self._check_origin()
            if path == "/api/generate":
                self._start_generation(self._json_body())
            elif path == "/api/learn/text":
                self._start_text_learning(self._json_body())
            elif path == "/api/learn/files":
                self._start_file_learning()
            elif path == "/api/analyze":
                payload = self._json_body()
                sentence = _required_text(payload, "sentence")
                with self.app.database_lock:
                    result = self.app.learner.analyze_sentence(sentence)
                self._json(200, result)
            elif path == "/api/similarity":
                payload = self._json_body()
                first = _required_text(payload, "sentence_one")
                second = _required_text(payload, "sentence_two")
                with self.app.database_lock:
                    result = self.app.learner.similarity(first, second)
                self._json(200, result)
            elif path == "/api/predict":
                payload = self._json_body()
                prompt = _required_text(payload, "prompt", allow_empty=True)
                options = _sampling_options(payload)
                with self.app.database_lock:
                    result = self.app.learner.predict_next(prompt, **options)
                self._json(200, result)
            elif path == "/api/brain/chat":
                payload = self._json_body()
                message = _required_text(payload, "message")
                mind = self.app.mind
                with self.app.database_lock:
                    result = mind.chat(message)
                self._json(200, result)
            elif path == "/api/combined/chat":
                payload = self._json_body()
                message = _required_text(payload, "message")
                companion = self.app.companion
                with self.app.database_lock:
                    result = companion.converse(message)
                self._json(200, result)
            elif path == "/api/combined/reset":
                companion = self.app.companion
                with self.app.database_lock:
                    companion.reset()
                self._json(200, {"status": "reset"})
            elif path == "/api/brain/understand":
                payload = self._json_body()
                text = _required_text(payload, "text")
                mind = self.app.mind
                with self.app.database_lock:
                    result = mind.understand(text, remember=bool(payload.get("remember", True)))
                told = result.pop("told", None)
                self._json(200, {**result, "told": told.to_dict() if told else None})
            elif path == "/api/brain/describe":
                payload = self._json_body()
                term = _required_text(payload, "term")
                mind = self.app.mind
                with self.app.database_lock:
                    info = mind.meaning(term.strip().lower())
                    answer = mind.describe(term, variety=0.6)
                info["lits"] = {g: [mind.say(l) for l in lits] for g, lits in info["groups"].items()}
                info.pop("groups")
                self._json(200, {**info, "text": answer.text, "status": answer.status})
            elif path == "/api/brain/rephrase":
                payload = self._json_body()
                text = _required_text(payload, "text")
                mind = self.app.mind
                with self.app.database_lock:
                    res = mind.rephrase(text, n=int(payload.get("n", 3)), seed=int(payload.get("seed", 0)))
                self._json(200, {"versions": [v.text for v in res["versions"]],
                                 "understood": [mind.say(l) for l in res["understood"]],
                                 "not_understood": [{"sentence": a, "reason": b} for a, b in res["not_understood"]]})
            elif path == "/api/brain/forget":
                payload = self._json_body()
                text = _required_text(payload, "text")
                mind = self.app.mind
                with self.app.database_lock:
                    self._json(200, {"result": mind.forget(text)})
            elif path == "/api/brain/ask":
                payload = self._json_body()
                question = _required_text(payload, "question")
                mind = self.app.mind
                with self.app.database_lock:
                    answer = mind.ask(question)
                self._json(200, {**answer.to_dict(), "rendered": answer.render()})
            elif path == "/api/brain/tell":
                payload = self._json_body()
                text = _required_text(payload, "text")
                mind = self.app.mind
                with self.app.database_lock:
                    result = mind.tell(text)
                self._json(200, {**result.to_dict(), "rendered": result.render()})
            elif path == "/api/backup":
                with self.app.database_lock:
                    backup = _backup_connection(
                        self.app.connection,
                        self.app.database_path,
                    )
                self._json(201, {
                    "status": "created",
                    "path": str(backup),
                    "size_bytes": backup.stat().st_size,
                })
            elif path == "/api/database/check":
                with self.app.database_lock:
                    integrity = self.app.connection.execute(
                        "PRAGMA quick_check"
                    ).fetchone()[0]
                self._json(200, {
                    "status": "ok" if integrity == "ok" else "error",
                    "integrity": integrity,
                })
            elif path.startswith("/api/operations/") and path.endswith("/cancel"):
                operation_id = path.split("/")[-2]
                operation = self.app.operation(operation_id)
                if operation is None:
                    self._json(404, {"error": "Operation not found"})
                elif operation.status not in {"pending", "running"}:
                    self._json(409, {"error": "Operation is no longer active"})
                else:
                    operation.cancel_event.set()
                    operation.publish("cancel_requested", {"status": "cancelling"})
                    self._json(202, {"status": "cancelling"})
            else:
                self._json(404, {"error": "Not found"})
        except PermissionError as error:
            self._json(403, {"error": str(error)})
        except KeyError as error:
            self._json(400, {"error": str(error).strip("'")})
        except (ValueError, OverflowError) as error:
            self._json(400 if not isinstance(error, OverflowError) else 413, {
                "error": str(error),
            })
        except Exception as error:
            LOG.exception("POST %s failed", path)
            self._json(500, {"error": str(error)})

    def _start_generation(self, payload: dict) -> None:
        prompt = _required_text(payload, "prompt", allow_empty=True)
        options = {
            key: value for key, value in payload.items()
            if key in {
                "temperature", "top_k", "top_p", "seed", "max_tokens",
                "candidates", "max_runtime_seconds",
            }
        }
        from .generation import GenerationSettings

        GenerationSettings(**options)

        def work(operation: WebOperation) -> dict:
            result = self.app.learner.generate(
                prompt,
                **options,
                cancel_event=operation.cancel_event,
                on_token=lambda event: operation.publish("token", event),
                on_progress=lambda event: operation.publish("progress", event),
            )
            return result

        operation = self.app.start_operation("generation", work)
        if operation is None:
            self._json(409, {"error": "A generation request is already active"})
            return
        self._json(202, {"operation_id": operation.id, "status": operation.status})

    def _start_text_learning(self, payload: dict) -> None:
        text = _required_text(payload, "text")
        source = payload.get("source", "browser text input")
        if not isinstance(source, str) or not source.strip() or len(source) > 250:
            raise ValueError("source must be a non-empty label of at most 250 characters")

        def work(operation: WebOperation) -> dict:
            def progress(event: dict) -> None:
                if operation.cancel_event.is_set() and not event.get("completed"):
                    raise OperationCancelled
                operation.publish("progress", event)

            return self.app.learner.learn_text(
                text,
                source=source,
                on_progress=progress,
            )

        operation = self.app.start_operation("learning", work)
        if operation is None:
            self._json(409, {"error": "A learning request is already active"})
            return
        self._json(202, {"operation_id": operation.id, "status": operation.status})

    def _start_file_learning(self) -> None:
        content_type = self.headers.get("Content-Type", "")
        if not content_type.casefold().startswith("multipart/form-data;"):
            raise ValueError("upload must use multipart/form-data")
        files = _parse_upload(
            self._read_body(MAX_UPLOAD_BYTES),
            content_type,
        )

        def work(operation: WebOperation) -> dict:
            results = []
            with tempfile.TemporaryDirectory(prefix="lingua-upload-") as temp_dir:
                for index, (filename, payload) in enumerate(files):
                    if operation.cancel_event.is_set():
                        raise OperationCancelled
                    path = Path(temp_dir) / f"{index}{Path(filename).suffix.lower()}"
                    path.write_bytes(payload)

                    def progress(event: dict) -> None:
                        if operation.cancel_event.is_set() and not event.get("completed"):
                            raise OperationCancelled
                        operation.publish("progress", {
                            **event,
                            "file_name": filename,
                            "file_index": index + 1,
                            "file_count": len(files),
                        })

                    result = self.app.learner.learn_file(
                        path,
                        on_progress=progress,
                        source=f"upload:{filename}",
                    )
                    results.append({"file_name": filename, **result})
            return {"status": "learned", "files": results}

        operation = self.app.start_operation("learning", work)
        if operation is None:
            self._json(409, {"error": "A learning request is already active"})
            return
        self._json(202, {"operation_id": operation.id, "status": operation.status})

    def _get_operation(self, path: str, query: dict) -> None:
        match = re.fullmatch(r"/api/operations/([0-9a-f]{32})(?:/events)?", path)
        if match is None:
            self._json(404, {"error": "Not found"})
            return
        operation = self.app.operation(match.group(1))
        if operation is None:
            self._json(404, {"error": "Operation not found"})
            return
        if path.endswith("/events"):
            self._stream_operation(operation, query)
        else:
            self._json(200, operation.snapshot())

    def _stream_operation(self, operation: WebOperation, query: dict) -> None:
        try:
            requested_index = int(
                query.get("after", [self.headers.get("Last-Event-ID", "0")])[0]
            )
            index = max(0, requested_index)
        except ValueError as error:
            raise ValueError("after must be a non-negative integer") from error
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-cache, no-transform")
        self.send_header("Connection", "close")
        self.send_header("X-Accel-Buffering", "no")
        self.end_headers()
        self.close_connection = True
        try:
            while True:
                events = operation.events_after(index, timeout=1.0)
                for item in events:
                    payload = json.dumps(item["data"], ensure_ascii=False)
                    block = (
                        f"id: {item['id']}\n"
                        f"event: {item['event']}\n"
                        f"data: {payload}\n\n"
                    )
                    self.wfile.write(block.encode("utf-8"))
                    self.wfile.flush()
                    index = item["id"]
                if operation.status not in {"pending", "running"} and index >= operation.event_count:
                    return
                if not events:
                    self.wfile.write(b": keep-alive\n\n")
                    self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError):
            return

    def _static(self, filename: str) -> None:
        path = STATIC_DIR / filename
        data = path.read_bytes()
        content_type = mimetypes.guess_type(filename)[0] or "application/octet-stream"
        if filename.endswith(".js"):
            content_type = "text/javascript"
        self.send_response(200)
        self.send_header("Content-Type", f"{content_type}; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-cache")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header(
            "Content-Security-Policy",
            "default-src 'self'; connect-src 'self'; style-src 'self' 'unsafe-inline'; "
            "script-src 'self'; img-src 'self' data:; object-src 'none'; "
            "base-uri 'self'; frame-ancestors 'none'",
        )
        self.end_headers()
        self.wfile.write(data)

    def _download_json(self, filename: str, payload: dict) -> None:
        data = json.dumps(payload, ensure_ascii=False, indent=2).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Disposition", f'attachment; filename="{filename}"')
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _download_file(self, path: Path) -> None:
        self.send_response(200)
        self.send_header("Content-Type", "application/vnd.sqlite3")
        self.send_header(
            "Content-Disposition",
            f'attachment; filename="{path.name}"',
        )
        self.send_header("Content-Length", str(path.stat().st_size))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        with path.open("rb") as stream:
            while chunk := stream.read(64 * 1024):
                self.wfile.write(chunk)


def _required_text(
    payload: dict,
    key: str,
    *,
    allow_empty: bool = False,
) -> str:
    value = payload.get(key)
    if not isinstance(value, str):
        raise ValueError(f"{key} must be text")
    if not allow_empty and not value.strip():
        raise ValueError(f"{key} cannot be empty")
    return value


def _sampling_options(payload: dict) -> dict:
    options = {
        key: payload[key] for key in ("temperature", "top_k", "top_p")
        if key in payload
    }
    limit = payload.get("limit", 8)
    if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 100:
        raise ValueError("limit must be between 1 and 100")
    options["limit"] = limit
    return options


def create_server(
    database_path: str | Path = DB_PATH,
    host: str = "0.0.0.0",
    port: int = 8000,
    web_lookup: bool = False,
) -> ThreadingHTTPServer:
    app = WebApplication(database_path, web_lookup=web_lookup)
    server = ThreadingHTTPServer((host, port), LinguaRequestHandler)
    server.daemon_threads = True
    server.app = app
    return server


def main() -> None:
    parser = argparse.ArgumentParser(description="LINGUA browser application")
    parser.add_argument("--db", default=str(DB_PATH), help="SQLite database path")
    parser.add_argument("--host", default="0.0.0.0", help="HTTP bind host")
    parser.add_argument("--port", default=8000, type=int, help="HTTP port")
    parser.add_argument("--no-browser", action="store_true", help="Do not open the browser automatically")
    parser.add_argument("--offline", action="store_true",
                        help="Brain does not look facts up on Wikipedia")
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    server = create_server(args.db, args.host, args.port, web_lookup=not args.offline)
    LOG.info("LINGUA web UI listening on http://%s:%d", args.host, args.port)
    if server.app.automatic_backup:
        LOG.warning(
            "Database migration backup created: %s",
            server.app.automatic_backup,
        )
    if not args.no_browser:
        import webbrowser

        shown = "localhost" if args.host in {"0.0.0.0", "::"} else args.host
        threading.Timer(0.8, lambda: webbrowser.open(f"http://{shown}:{args.port}/")).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        LOG.info("Shutting down LINGUA web UI")
    finally:
        server.shutdown()
        server.server_close()
        server.app.close()


if __name__ == "__main__":
    main()
