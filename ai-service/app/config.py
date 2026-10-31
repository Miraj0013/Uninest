"""Service settings, read from environment variables with safe defaults."""

import os

SERVICE_NAME = "uninest-ai"
VERSION = "0.1.0"

HOST = os.getenv("AI_SERVICE_HOST", "127.0.0.1")
PORT = int(os.getenv("AI_SERVICE_PORT", "8001"))
