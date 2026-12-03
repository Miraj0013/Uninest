#!/bin/sh
set -eu

PORT="${PORT:-10000}"

# Render supplies its listening port at runtime.
sed -i "s/^Listen 80$/Listen ${PORT}/" /etc/apache2/ports.conf
sed -i "s/<VirtualHost \*:80>/<VirtualHost *:${PORT}>/" \
    /etc/apache2/sites-available/000-default.conf

mkdir -p \
    storage/framework/cache/data \
    storage/framework/sessions \
    storage/framework/views \
    storage/logs \
    bootstrap/cache

chown -R www-data:www-data storage bootstrap/cache

echo "Preparing Laravel configuration..."
php artisan config:cache

echo "Running database migrations..."
php artisan migrate --force

echo "Starting Apache on port ${PORT}..."
exec apache2-foreground
