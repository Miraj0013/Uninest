<?php

namespace Tests\Feature;

use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

/**
 * Checks the Sanctum + CORS setup the React SPA (http://localhost:5173) will rely on.
 */
class SanctumSetupTest extends TestCase
{
    use RefreshDatabase;

    private const SPA = 'http://localhost:5173';

    public function test_user_endpoint_requires_authentication(): void
    {
        $this->getJson('/api/user')->assertUnauthorized()->assertJson(['message' => 'Unauthenticated.']);
    }

    public function test_authenticated_user_is_returned_without_secrets(): void
    {
        $user = User::factory()->create(['name' => 'Ada Student', 'email' => 'ada@example.test']);
        Sanctum::actingAs($user);

        $response = $this->getJson('/api/user');

        $response->assertOk()->assertJson(['id' => $user->id, 'name' => 'Ada Student', 'email' => 'ada@example.test']);
        $response->assertJsonMissingPath('password');
        $response->assertJsonMissingPath('remember_token');
    }

    public function test_api_tokens_are_supported(): void
    {
        $user = User::factory()->create();
        $token = $user->createToken('test')->plainTextToken;

        $this->withToken($token)->getJson('/api/user')->assertOk()->assertJson(['id' => $user->id]);
    }

    public function test_csrf_cookie_endpoint_sets_xsrf_token(): void
    {
        $response = $this->withHeader('Origin', self::SPA)->get('/sanctum/csrf-cookie');

        $response->assertNoContent();
        $response->assertCookie('XSRF-TOKEN');
    }

    public function test_cors_allows_the_spa_origin_with_credentials(): void
    {
        $response = $this->call('OPTIONS', '/api/health', [], [], [], [
            'HTTP_ORIGIN' => self::SPA,
            'HTTP_ACCESS_CONTROL_REQUEST_METHOD' => 'GET',
        ]);

        $response->assertHeader('Access-Control-Allow-Origin', self::SPA);
        $response->assertHeader('Access-Control-Allow-Credentials', 'true');
    }

    public function test_cors_rejects_other_origins(): void
    {
        $response = $this->call('OPTIONS', '/api/health', [], [], [], [
            'HTTP_ORIGIN' => 'http://evil.example',
            'HTTP_ACCESS_CONTROL_REQUEST_METHOD' => 'GET',
        ]);

        $this->assertNotSame('http://evil.example', $response->headers->get('Access-Control-Allow-Origin'));
        $this->assertNotSame('*', $response->headers->get('Access-Control-Allow-Origin'));
    }
}
