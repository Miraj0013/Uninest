#!/usr/bin/env bash
# Start the UniNest API development server with 20 MiB PDF uploads enabled.
#
# `php artisan serve` runs uploads through a separate `php -S` process, which
# doesn't receive `php -d ...` flags but does inherit environment variables.
# PHP_INI_SCAN_DIR makes that process also read php/uploads.ini. The leading
# ":" keeps the system's normal configuration, and the path must be absolute
# because the server process runs from public/.
#
# Usage (from anywhere):  backend/serve.sh [artisan serve options, e.g. --port=8000]
set -euo pipefail

backend_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$backend_dir"

export PHP_INI_SCAN_DIR="${PHP_INI_SCAN_DIR:-}:${backend_dir}/php"

exec php artisan serve "$@"
