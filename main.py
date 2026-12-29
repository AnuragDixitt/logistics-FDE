from pathlib import Path

# Load .env (DATABASE_URL etc.) for the uvicorn entry point only. Tests import
# services.api.main directly and never run this file, so they stay on SQLite.
try:
    from dotenv import load_dotenv

    load_dotenv(Path(__file__).with_name(".env"))
except ImportError:  # pragma: no cover - python-dotenv ships with uvicorn[standard]
    pass

from services.api.main import app  # noqa: E402

