<?php

namespace Tests\Feature;

use App\Http\Controllers\AuthController;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Hash;
use Tests\TestCase;

class AuthTest extends TestCase
{
    use RefreshDatabase;

    private const SPA = 'http://localhost:5173';

    protected function setUp(): void
    {
        parent::setUp();
        $this->withHeader('Origin', self::SPA);  // Sanctum treats the request as coming from the SPA
    }

    private function register(array $overrides = [])
    {
        return $this->postJson('/api/auth/register', array_merge([
            'name' => 'Ada Student',
            'email' => 'ada@example.test',
            'password' => 'correct-horse',
            'password_confirmation' => 'correct-horse',
        ], $overrides));
    }

    public function test_register_creates_user_and_logs_in(): void
    {
        $response = $this->register();

        $response->assertCreated()->assertJson(['name' => 'Ada Student', 'email' => 'ada@example.test']);
        $response->assertJsonMissingPath('password');
        $this->assertAuthenticatedAs(User::where('email', 'ada@example.test')->first(), 'web');
        $this->assertTrue(Hash::check('correct-horse', User::first()->password));  // stored hashed

        // Next request: the session cookie keeps the user logged in. (Forget the in-memory
        // guard, as a real new request would; otherwise Laravel returns the freshly created
        // model with 201.)
        $this->app['auth']->forgetGuards();
        $this->getJson('/api/user')->assertOk()->assertJson(['email' => 'ada@example.test']);
    }

    public function test_register_validation_errors(): void
    {
        User::factory()->create(['email' => 'taken@example.test']);

        $this->register(['email' => 'taken@example.test'])->assertUnprocessable()->assertJsonValidationErrors('email');
        $this->register(['email' => 'not-an-email'])->assertUnprocessable()->assertJsonValidationErrors('email');
        $this->register(['email' => 'Ada@Example.test'])->assertUnprocessable()->assertJsonValidationErrors('email');
        $this->register(['password' => 'short', 'password_confirmation' => 'short'])
            ->assertUnprocessable()->assertJsonValidationErrors('password');
        $this->register(['password_confirmation' => 'different'])->assertUnprocessable()->assertJsonValidationErrors('password');
        $this->register(['name' => ''])->assertUnprocessable()->assertJsonValidationErrors('name');
        $this->assertSame(1, User::count());
    }

    public function test_login_with_correct_credentials(): void
    {
        $user = User::factory()->create(['email' => 'ada@example.test', 'password' => 'correct-horse']);

        $response = $this->postJson('/api/auth/login', ['email' => 'ada@example.test', 'password' => 'correct-horse']);

        $response->assertOk()->assertJson(['id' => $user->id])->assertJsonMissingPath('password');
        $this->assertAuthenticatedAs($user, 'web');
    }

    public function test_wrong_password_and_unknown_email_get_the_same_generic_error(): void
    {
        User::factory()->create(['email' => 'ada@example.test', 'password' => 'correct-horse']);

        $wrong = $this->postJson('/api/auth/login', ['email' => 'ada@example.test', 'password' => 'nope-nope']);
        $unknown = $this->postJson('/api/auth/login', ['email' => 'nobody@example.test', 'password' => 'nope-nope']);

        $wrong->assertUnprocessable()->assertJsonPath('errors.email.0', 'The provided credentials are incorrect.');
        $unknown->assertUnprocessable()->assertJsonPath('errors.email.0', 'The provided credentials are incorrect.');
        $this->assertGuest('web');
    }

    public function test_login_is_rate_limited(): void
    {
        User::factory()->create(['email' => 'ada@example.test', 'password' => 'correct-horse']);

        for ($i = 0; $i < AuthController::MAX_LOGIN_ATTEMPTS; $i++) {
            $this->postJson('/api/auth/login', ['email' => 'ada@example.test', 'password' => 'wrong'])->assertUnprocessable();
        }

        // Even the correct password is refused while locked out.
        $this->postJson('/api/auth/login', ['email' => 'ada@example.test', 'password' => 'correct-horse'])
            ->assertStatus(429)->assertJsonValidationErrors('email');
        $this->assertGuest('web');
    }

    public function test_logout_ends_the_session(): void
    {
        $this->register()->assertCreated();

        $this->postJson('/api/auth/logout')->assertNoContent();

        $this->app['auth']->forgetGuards();
        $this->assertGuest('web');
        $this->getJson('/api/user')->assertUnauthorized();
    }

    public function test_logout_requires_login(): void
    {
        $this->postJson('/api/auth/logout')->assertUnauthorized();
    }

    public function test_cookie_login_from_outside_the_spa_gets_a_clear_400(): void
    {
        User::factory()->create(['email' => 'ada@example.test', 'password' => 'correct-horse']);

        $response = $this->withHeaders(['Origin' => 'http://evil.example', 'Referer' => 'http://evil.example/'])
            ->postJson('/api/auth/login', ['email' => 'ada@example.test', 'password' => 'correct-horse']);

        $response->assertStatus(400)->assertJsonPath('message', fn ($m) => str_contains($m, 'only available to the UniNest frontend'));
        $this->assertGuest('web');
    }

    // --- review regressions -------------------------------------------------------------------

    public function test_session_id_is_regenerated_on_login(): void
    {
        User::factory()->create(['email' => 'ada@example.test', 'password' => 'correct-horse']);
        $this->get('/sanctum/csrf-cookie');
        $before = $this->app['session.store']->getId();

        $this->postJson('/api/auth/login', ['email' => 'ada@example.test', 'password' => 'correct-horse'])->assertOk();

        $this->assertNotSame($before, $this->app['session.store']->getId());  // no session fixation
    }

    public function test_session_id_is_regenerated_on_register(): void
    {
        $this->get('/sanctum/csrf-cookie');
        $before = $this->app['session.store']->getId();

        $this->register()->assertCreated();

        $this->assertNotSame($before, $this->app['session.store']->getId());
    }

    public function test_login_email_is_case_insensitive(): void
    {
        $user = User::factory()->create(['email' => 'ada@example.test', 'password' => 'correct-horse']);

        $this->postJson('/api/auth/login', ['email' => 'Ada@Example.TEST', 'password' => 'correct-horse'])
            ->assertOk()->assertJson(['id' => $user->id]);
    }
}
