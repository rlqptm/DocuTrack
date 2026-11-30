import os
import sys

# Add backend/ to Python path so config, security, schemas, and routes resolve cleanly
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "backend"))

from main import app  # noqa: E402
