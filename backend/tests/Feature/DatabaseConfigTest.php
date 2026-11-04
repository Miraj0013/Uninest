<?php

namespace Tests\Feature;

use Tests\TestCase;

/**
 * Settings that matter when web requests and queue workers write to SQLite at the same
 * time (Milestone 8f). In-memory test databases can't show the race; it was reproduced
 * with parallel HTTP requests: the database cache store's counters (rate limiting) failed
 * with "database is locked" (PHP 8.3 starts SQLite transactions DEFERRED).
 */
class DatabaseConfigTest extends TestCase
{
    public function test_sqlite_waits_for_other_writers(): void
    {
        $this->assertGreaterThanOrEqual(1000, config('database.connections.sqlite.busy_timeout'));
    }

    public function test_the_cache_store_is_not_the_sqlite_database(): void
    {
        $this->assertMatchesRegularExpression('/^CACHE_STORE=file$/m', file_get_contents(base_path('.env.example')));
        $this->assertStringContainsString("env('CACHE_STORE', 'file')", file_get_contents(config_path('cache.php')));
    }
}
