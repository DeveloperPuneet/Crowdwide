from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = PROJECT_ROOT / "data"
DB_PATH = DATA_DIR / "lingua.sqlite3"
DEFAULT_MERGE_LIMIT = 100
MIN_PATTERN_COUNT = 2
