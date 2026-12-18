import sqlite3
from pathlib import Path
from .config import DB_PATH

SCHEMA = """
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS metadata (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS documents (
    id INTEGER PRIMARY KEY,
    source TEXT NOT NULL,
    content_hash TEXT NOT NULL,
    char_count INTEGER NOT NULL,
    learned_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS vocabulary (
    token_id INTEGER PRIMARY KEY AUTOINCREMENT,
    token TEXT NOT NULL UNIQUE,
    frequency INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS merges (
    merge_id INTEGER PRIMARY KEY AUTOINCREMENT,
    left_token TEXT NOT NULL,
    right_token TEXT NOT NULL,
    merged_token TEXT NOT NULL UNIQUE,
    frequency INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS patterns (
    pattern TEXT PRIMARY KEY,
    count INTEGER NOT NULL DEFAULT 0,
    example TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS word_stats (
    word TEXT PRIMARY KEY,
    count INTEGER NOT NULL DEFAULT 0
);
"""

PHASE2_SCHEMA = """
CREATE TABLE IF NOT EXISTS learned_sentences (
    sentence_id INTEGER PRIMARY KEY AUTOINCREMENT,
    document_id INTEGER NOT NULL REFERENCES documents(id),
    sentence_index INTEGER NOT NULL,
    text TEXT NOT NULL,
    sentence_type TEXT NOT NULL,
    UNIQUE(document_id, sentence_index)
);
CREATE TABLE IF NOT EXISTS sentence_tokens (
    sentence_id INTEGER NOT NULL REFERENCES learned_sentences(sentence_id),
    token_index INTEGER NOT NULL,
    word_position INTEGER,
    surface TEXT NOT NULL,
    normalized TEXT NOT NULL,
    is_word INTEGER NOT NULL,
    is_sentence_initial INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(sentence_id, token_index)
);
CREATE INDEX IF NOT EXISTS sentence_tokens_normalized_idx
    ON sentence_tokens(normalized);
CREATE INDEX IF NOT EXISTS sentence_tokens_initial_idx
    ON sentence_tokens(normalized, is_sentence_initial);
CREATE TABLE IF NOT EXISTS context_observations (
    sentence_id INTEGER NOT NULL REFERENCES learned_sentences(sentence_id),
    token_index INTEGER NOT NULL,
    token TEXT NOT NULL,
    context_token TEXT NOT NULL,
    relation TEXT NOT NULL,
    distance INTEGER NOT NULL,
    PRIMARY KEY(sentence_id, token_index, context_token, relation, distance)
);
CREATE TABLE IF NOT EXISTS context_counts (
    token TEXT NOT NULL,
    context_token TEXT NOT NULL,
    relation TEXT NOT NULL,
    distance INTEGER NOT NULL,
    count INTEGER NOT NULL,
    PRIMARY KEY(token, context_token, relation, distance)
);
CREATE TABLE IF NOT EXISTS category_hypotheses (
    token TEXT NOT NULL,
    category TEXT NOT NULL,
    evidence_count INTEGER NOT NULL,
    confidence REAL NOT NULL,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY(token, category)
);
CREATE TABLE IF NOT EXISTS category_evidence (
    evidence_id INTEGER PRIMARY KEY AUTOINCREMENT,
    sentence_id INTEGER NOT NULL REFERENCES learned_sentences(sentence_id),
    token_index INTEGER NOT NULL,
    token TEXT NOT NULL,
    category TEXT NOT NULL,
    evidence_type TEXT NOT NULL,
    context_json TEXT NOT NULL,
    example TEXT NOT NULL,
    weight REAL NOT NULL,
    UNIQUE(sentence_id, token_index, category, evidence_type)
);
CREATE INDEX IF NOT EXISTS category_evidence_token_idx
    ON category_evidence(token, category);
CREATE TABLE IF NOT EXISTS grammar_candidates (
    candidate_id INTEGER PRIMARY KEY AUTOINCREMENT,
    pattern TEXT NOT NULL UNIQUE,
    construction TEXT NOT NULL,
    support_count INTEGER NOT NULL DEFAULT 0,
    exception_count INTEGER NOT NULL DEFAULT 0,
    variation_count INTEGER NOT NULL DEFAULT 0,
    confidence REAL NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS grammar_candidates_construction_idx
    ON grammar_candidates(construction);
CREATE TABLE IF NOT EXISTS grammar_evidence (
    evidence_id INTEGER PRIMARY KEY AUTOINCREMENT,
    candidate_id INTEGER NOT NULL REFERENCES grammar_candidates(candidate_id),
    sentence_id INTEGER NOT NULL REFERENCES learned_sentences(sentence_id),
    evidence_type TEXT NOT NULL CHECK(
        evidence_type IN ('support', 'exception', 'variation')
    ),
    example TEXT NOT NULL,
    roles_json TEXT NOT NULL,
    UNIQUE(candidate_id, sentence_id, evidence_type)
);
CREATE TABLE IF NOT EXISTS sentence_analysis_history (
    analysis_id INTEGER PRIMARY KEY AUTOINCREMENT,
    sentence TEXT NOT NULL,
    analysis_json TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS similarity_history (
    comparison_id INTEGER PRIMARY KEY AUTOINCREMENT,
    sentence_one TEXT NOT NULL,
    sentence_two TEXT NOT NULL,
    lexical_score REAL NOT NULL,
    structure_score REAL NOT NULL,
    contextual_score REAL NOT NULL,
    overall_score REAL NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS learning_events (
    event_id INTEGER PRIMARY KEY AUTOINCREMENT,
    document_id INTEGER REFERENCES documents(id),
    event_type TEXT NOT NULL,
    details_json TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
"""

GENERATION_SCHEMA = """
CREATE TABLE IF NOT EXISTS generation_counts (
    ngram_order INTEGER NOT NULL,
    context_json TEXT NOT NULL,
    next_token TEXT NOT NULL,
    count INTEGER NOT NULL,
    PRIMARY KEY(ngram_order, context_json, next_token)
);
CREATE INDEX IF NOT EXISTS generation_counts_context_idx
    ON generation_counts(ngram_order, context_json);
CREATE TABLE IF NOT EXISTS generation_history (
    generation_id INTEGER PRIMARY KEY AUTOINCREMENT,
    prompt_token_count INTEGER NOT NULL,
    output_count INTEGER NOT NULL,
    generated_token_count INTEGER NOT NULL,
    options_json TEXT NOT NULL,
    seed INTEGER,
    status TEXT NOT NULL,
    duration_ms REAL NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS generation_evaluation_history (
    evaluation_id INTEGER PRIMARY KEY AUTOINCREMENT,
    metrics_json TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
"""

CATEGORY_EVIDENCE_SCHEMA = """
CREATE TABLE IF NOT EXISTS category_evidence_summary (
    token TEXT NOT NULL,
    category TEXT NOT NULL,
    evidence_type TEXT NOT NULL,
    sentence_hash TEXT NOT NULL,
    token_index INTEGER NOT NULL,
    example TEXT NOT NULL,
    context_json TEXT NOT NULL,
    quality_weight REAL NOT NULL,
    occurrence_count INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY(token,category,evidence_type,sentence_hash,token_index)
);
CREATE INDEX IF NOT EXISTS category_evidence_summary_token_idx
    ON category_evidence_summary(token,category);
"""

def connect(path=DB_PATH, *, check_same_thread=True):
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    con = sqlite3.connect(path, check_same_thread=check_same_thread)
    con.row_factory = sqlite3.Row
    con.executescript(SCHEMA)
    _migrate_documents_source_unique(con)
    con.executescript(PHASE2_SCHEMA)
    con.executescript(GENERATION_SCHEMA)
    generation_version = con.execute(
        "SELECT value FROM metadata WHERE key='generation_model_version'"
    ).fetchone()
    if not generation_version or generation_version["value"] != "1":
        con.execute("BEGIN IMMEDIATE")
        try:
            generation_version = con.execute(
                "SELECT value FROM metadata WHERE key='generation_model_version'"
            ).fetchone()
            if not generation_version or generation_version["value"] != "1":
                has_model = con.execute(
                    "SELECT 1 FROM generation_counts LIMIT 1"
                ).fetchone()
                if not has_model:
                    _backfill_generation_counts(con)
                con.execute(
                    "INSERT INTO metadata(key,value) "
                    "VALUES('generation_model_version','1') "
                    "ON CONFLICT(key) DO UPDATE SET value='1'"
                )
            con.execute(
                "INSERT INTO metadata(key,value) VALUES('schema_version','4') "
                "ON CONFLICT(key) DO UPDATE SET value='4'"
            )
            con.execute(
                "INSERT OR IGNORE INTO metadata(key,value) "
                "VALUES('tokenizer_version','bpe-char-v1')"
            )
            con.commit()
        except Exception:
            con.rollback()
            raise
    else:
        with con:
            con.execute(
                "INSERT OR IGNORE INTO metadata(key,value) "
                "VALUES('tokenizer_version','bpe-char-v1')"
            )
            con.execute(
                "INSERT INTO metadata(key,value) VALUES('schema_version','4') "
                "ON CONFLICT(key) DO UPDATE SET value='4'"
            )
            con.execute(
                "INSERT OR IGNORE INTO metadata(key,value) "
                "VALUES('generation_model_version','1')"
            )
    con.executescript(CATEGORY_EVIDENCE_SCHEMA)
    _migrate_category_evidence_summary(con)
    return con


def _migrate_category_evidence_summary(con, batch_size: int = 512) -> None:
    from .analysis import evidence_quality, sentence_evidence_key, LanguageAnalysis

    version = con.execute(
        "SELECT value FROM metadata WHERE key='category_evidence_model_version'"
    ).fetchone()
    if version and version["value"] == "2":
        return

    con.execute("BEGIN IMMEDIATE")
    try:
        version = con.execute(
            "SELECT value FROM metadata WHERE key='category_evidence_model_version'"
        ).fetchone()
        if not version or version["value"] != "2":
            # Version 1 already summarized the raw evidence. Replaying it here
            # would double historical observation totals; only first-time
            # installs need that backfill.
            if not version:
                last_evidence_id = 0
                while True:
                    rows = con.execute(
                        "SELECT evidence_id,token,category,evidence_type,token_index,"
                        "example,context_json,weight FROM category_evidence "
                        "WHERE evidence_id>? ORDER BY evidence_id LIMIT ?",
                        (last_evidence_id, batch_size),
                    ).fetchall()
                    if not rows:
                        break
                    con.executemany(
                        "INSERT INTO category_evidence_summary"
                        "(token,category,evidence_type,sentence_hash,token_index,example,"
                        "context_json,quality_weight,occurrence_count) "
                        "VALUES(?,?,?,?,?,?,?,?,1) "
                        "ON CONFLICT(token,category,evidence_type,sentence_hash,token_index) "
                        "DO UPDATE SET occurrence_count=occurrence_count+1",
                        [
                            (
                                row["token"],
                                row["category"],
                                row["evidence_type"],
                                sentence_evidence_key(row["example"]),
                                row["token_index"],
                                row["example"],
                                row["context_json"],
                                evidence_quality(row["evidence_type"], row["weight"]),
                            )
                            for row in rows
                        ],
                    )
                    last_evidence_id = rows[-1]["evidence_id"]

            for row in con.execute(
                "SELECT DISTINCT evidence_type,quality_weight "
                "FROM category_evidence_summary"
            ).fetchall():
                con.execute(
                    "UPDATE category_evidence_summary SET quality_weight=? "
                    "WHERE evidence_type=? AND quality_weight=?",
                    (
                        evidence_quality(
                            row["evidence_type"], row["quality_weight"]
                        ),
                        row["evidence_type"],
                        row["quality_weight"],
                    ),
                )
            tokens = {
                row["token"]
                for row in con.execute(
                    "SELECT DISTINCT token FROM category_evidence_summary"
                ).fetchall()
            }
            if tokens:
                LanguageAnalysis(con)._refresh_hypotheses(tokens)
            con.execute(
                "INSERT INTO metadata(key,value) "
                "VALUES('category_evidence_model_version','2') "
                "ON CONFLICT(key) DO UPDATE SET value='2'"
            )
        con.execute(
            "INSERT INTO metadata(key,value) VALUES('schema_version','4') "
            "ON CONFLICT(key) DO UPDATE SET value='4'"
        )
        con.commit()
    except Exception:
        con.rollback()
        raise


def _backfill_generation_counts(con, batch_size: int = 512) -> None:
    from .generation import GenerationEngine

    engine = GenerationEngine(con)
    last_sentence_id = 0
    found_sentences = False
    while True:
        rows = con.execute(
            "SELECT sentence_id,text FROM learned_sentences "
            "WHERE sentence_id>? ORDER BY sentence_id LIMIT ?",
            (last_sentence_id, batch_size),
        ).fetchall()
        if not rows:
            break
        found_sentences = True
        engine.learn_document([row["text"] for row in rows])
        last_sentence_id = rows[-1]["sentence_id"]
    if found_sentences:
        return

    last_pattern = ""
    while True:
        rows = con.execute(
            "SELECT pattern,example FROM patterns "
            "WHERE pattern>? ORDER BY pattern LIMIT ?",
            (last_pattern, batch_size),
        ).fetchall()
        if not rows:
            break
        engine.learn_document([row["example"] for row in rows])
        last_pattern = rows[-1]["pattern"]


def _migrate_documents_source_unique(con):
    for index in con.execute("PRAGMA index_list('documents')").fetchall():
        if not index["unique"]:
            continue
        index_name = index["name"].replace('"', '""')
        columns = con.execute(
            f'PRAGMA index_info("{index_name}")'
        ).fetchall()
        if [column["name"] for column in columns] != ["source"]:
            continue

        con.execute("BEGIN")
        con.execute("ALTER TABLE documents RENAME TO documents_legacy")
        con.execute("""
            CREATE TABLE documents (
                id INTEGER PRIMARY KEY,
                source TEXT NOT NULL,
                content_hash TEXT NOT NULL,
                char_count INTEGER NOT NULL,
                learned_at TEXT DEFAULT CURRENT_TIMESTAMP
            )
        """)
        con.execute("""
            INSERT INTO documents(id,source,content_hash,char_count,learned_at)
            SELECT id,source,content_hash,char_count,learned_at
            FROM documents_legacy
        """)
        con.execute("DROP TABLE documents_legacy")
        con.commit()
        break
