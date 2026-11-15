<?php

namespace Tests\Feature;

use App\Http\Controllers\PasswordResetController;
use App\Models\User;
use Illuminate\Auth\Notifications\ResetPassword;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Notification;
use Illuminate\Support\Facades\Password;
use Tests\TestCase;

class PasswordResetTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        $this->withHeader('Origin', 'http://localhost:5173');
        Notification::fake();
    }

    public function test_forgot_password_sends_a_link_to_the_react_app(): void
    {
        $user = User::factory()->create(['email' => 'ada@example.test']);

        $this->postJson('/api/auth/forgot-password', ['email' => 'Ada@Example.test'])
            ->assertOk()->assertJson(['message' => PasswordResetController::SENT_MESSAGE]);

        Notification::assertSentTo($user, ResetPassword::class, function (ResetPassword $notification) use ($user) {
            $url = $notification->toMail($user)->actionUrl;

            return str_starts_with($url, 'http://localhost:5173/reset-password?token=')
                && str_contains($url, '&email=ada%40example.test');
        });
    }

    public function test_unknown_email_gets_the_same_reply_and_no_email(): void
    {
        $this->postJson('/api/auth/forgot-password', ['email' => 'nobody@example.test'])
            ->assertOk()->assertJson(['message' => PasswordResetController::SENT_MESSAGE]);

        Notification::assertNothingSent();
    }

    public function test_reset_sets_the_new_password_and_signs_out_everywhere(): void
    {
        $user = User::factory()->create(['email' => 'ada@example.test']);
        $user->createToken('cli');
        DB::table('sessions')->insert(['id' => 'old', 'user_id' => $user->id, 'payload' => '', 'last_activity' => time()]);
        $token = Password::createToken($user);

        $this->postJson('/api/auth/reset-password', [
            'token' => $token, 'email' => 'ADA@example.test',
            'password' => 'new-password-1', 'password_confirmation' => 'new-password-1',
        ])->assertOk();

        $this->assertTrue(Hash::check('new-password-1', $user->fresh()->password));
        $this->assertSame(0, DB::table('sessions')->where('user_id', $user->id)->count());
        $this->assertSame(0, $user->tokens()->count());

        // The token is single-use.
        $this->postJson('/api/auth/reset-password', [
            'token' => $token, 'email' => 'ada@example.test',
            'password' => 'another-pass-2', 'password_confirmation' => 'another-pass-2',
        ])->assertStatus(422)->assertJsonValidationErrors('email');
    }

    public function test_invalid_token_and_weak_password_are_rejected(): void
    {
        $user = User::factory()->create(['email' => 'ada@example.test']);
        $old = $user->password;

        $this->postJson('/api/auth/reset-password', [
            'token' => 'wrong', 'email' => 'ada@example.test',
            'password' => 'new-password-1', 'password_confirmation' => 'new-password-1',
        ])->assertStatus(422)->assertJsonValidationErrors('email');

        $this->postJson('/api/auth/reset-password', [
            'token' => Password::createToken($user), 'email' => 'ada@example.test',
            'password' => 'short', 'password_confirmation' => 'short',
        ])->assertStatus(422)->assertJsonValidationErrors('password');

        $this->assertSame($old, $user->fresh()->password);
    }

    public function test_requests_are_throttled(): void
    {
        for ($i = 0; $i < 5; $i++) {
            $this->postJson('/api/auth/forgot-password', ['email' => "x$i@example.test"])->assertOk();
        }
        $this->postJson('/api/auth/forgot-password', ['email' => 'x9@example.test'])->assertStatus(429);
    }
}
