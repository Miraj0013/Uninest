<?php

namespace Tests\Feature;

use Tests\TestCase;

class HealthTest extends TestCase
{
    public function test_health_reports_ok_when_database_works(): void
    {
        $this->getJson('/api/health')
            ->assertOk()
            ->assertExactJson([
                'status' => 'ok',
                'service' => 'uninest-backend',
                'database' => 'ok',
            ]);
    }

    public function test_health_returns_503_when_database_is_unavailable(): void
    {
        config([
            'database.connections.broken' => [
                'driver' => 'sqlite',
                'database' => '/nonexistent/folder/uninest.sqlite',
            ],
            'database.default' => 'broken',
        ]);

        $response = $this->getJson('/api/health');

        $response->assertStatus(503)->assertExactJson([
            'status' => 'error',
            'service' => 'uninest-backend',
            'database' => 'unavailable',
        ]);
        $this->assertStringNotContainsString('/nonexistent', $response->getContent());  // no internal details
    }

    public function test_health_needs_no_login(): void
    {
        $this->getJson('/api/health')->assertOk();
    }
}
