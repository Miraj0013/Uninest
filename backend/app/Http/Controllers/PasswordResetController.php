<?php

namespace App\Http\Controllers;

use App\Models\User;
use Illuminate\Auth\Events\PasswordReset;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Password;
use Illuminate\Support\Str;
use Illuminate\Validation\Rules\Password as PasswordRule;
use Illuminate\Validation\ValidationException;

/**
 * "Forgot password" for the React SPA, using Laravel's password broker.
 *
 * 1. POST /api/auth/forgot-password {email}: emails a link to FRONTEND_URL/reset-password?token=…&email=…
 *    (see AppServiceProvider). The reply is the same whether or not the email exists, so it can't be
 *    used to find out who has an account.
 * 2. POST /api/auth/reset-password {token, email, password, password_confirmation}: sets the new
 *    password and signs the account out everywhere (database sessions + API tokens).
 * Tokens expire after 60 minutes (config/auth.php); both routes are throttled.
 */
class PasswordResetController extends Controller
{
    public const SENT_MESSAGE = 'If an account exists for that email, we have sent a link to reset the password.';

    public function sendLink(Request $request): JsonResponse
    {
        $data = $request->validate(['email' => ['required', 'string', 'email', 'max:255']]);

        // Unknown email, throttled broker ("wait before retrying") and success all get the same reply.
        Password::sendResetLink(['email' => Str::lower($data['email'])]);

        return response()->json(['message' => self::SENT_MESSAGE]);
    }

    public function reset(Request $request): JsonResponse
    {
        $data = $request->validate([
            'token' => ['required', 'string'],
            'email' => ['required', 'string', 'email'],
            'password' => ['required', 'string', 'confirmed', PasswordRule::min(8)],
        ]);
        $data['email'] = Str::lower($data['email']);

        $status = Password::reset($data, function (User $user, string $password) {
            $user->forceFill(['password' => $password, 'remember_token' => Str::random(60)])->save();
            DB::table('sessions')->where('user_id', $user->id)->delete();
            $user->tokens()->delete();
            event(new PasswordReset($user));
        });

        if ($status !== Password::PASSWORD_RESET) {
            // Invalid/expired token and unknown email look the same.
            throw ValidationException::withMessages(['email' => 'This password reset link is invalid or has expired. Ask for a new one.']);
        }

        return response()->json(['message' => 'Your password has been reset. You can log in now.']);
    }
}
