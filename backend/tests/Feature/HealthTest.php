<?php

namespace Tests\Feature;

use Illuminate\Support\Facades\Http;
use Tests\TestCase;

class HealthTest extends TestCase
{
    public function test_health_reports_ok_when_database_works(): void
    {
        Http::fake(['127.0.0.1:8011/health' => Http::response(['status' => 'ok'])]);

        $this->getJson('/api/health')
            ->assertOk()
            ->assertExactJson([
                'status' => 'ok',
                'service' => 'uninest-backend',
                'database' => 'ok',
                'ai_service' => 'ok',
            ]);
    }

    public function test_ai_service_down_is_reported_but_health_stays_200(): void
    {
        Http::fake(['*' => Http::failedConnection()]);

        $this->getJson('/api/health')->assertOk()
            ->assertJson(['status' => 'ok', 'database' => 'ok', 'ai_service' => 'unavailable']);
    }

    public function test_non_local_ai_url_is_reported_as_misconfigured_without_any_request(): void
    {
        config(['services.uninest_ai.url' => 'http://example.com:8011']);

        $this->getJson('/api/health')->assertOk()->assertJsonPath('ai_service', 'misconfigured');
        Http::assertNothingSent();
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

        Http::fake(['*' => Http::failedConnection()]);
        $response = $this->getJson('/api/health');

        $response->assertStatus(503)->assertExactJson([
            'status' => 'error',
            'service' => 'uninest-backend',
            'database' => 'unavailable',
            'ai_service' => 'unavailable',
        ]);
        $this->assertStringNotContainsString('/nonexistent', $response->getContent());  // no internal details
    }

    public function test_health_needs_no_login(): void
    {
        Http::fake(['*' => Http::failedConnection()]);
        $this->getJson('/api/health')->assertOk();
    }

    public function test_health_reports_ai_disabled_when_ai_is_disabled(): void
    {
    config(['uninest.ai_enabled' => false]);

    $this->getJson('/api/health')
        ->assertOk()
        ->assertJsonPath('status', 'ok')
        ->assertJsonPath('ai_service', 'disabled');

    Http::assertNothingSent();
    }
}
