<?php

namespace App\Http\Controllers;

use App\Models\User;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Http\Response;
use Illuminate\Support\Facades\Auth;
use Illuminate\Support\Facades\RateLimiter;
use Illuminate\Support\Str;
use Illuminate\Validation\Rules\Password;
use Illuminate\Validation\ValidationException;

/**
 * Cookie-based login for the React SPA (Laravel Sanctum "SPA authentication").
 *
 * The SPA first calls GET /sanctum/csrf-cookie, then these endpoints with the
 * X-XSRF-TOKEN header. Sanctum only starts a session for requests from a
 * domain in SANCTUM_STATEFUL_DOMAINS, so other callers get a clear 400.
 */
class AuthController extends Controller
{
    public const MAX_LOGIN_ATTEMPTS = 5;  // per email + IP, per minute

    public function register(Request $request): JsonResponse
    {
        $this->ensureSession($request);

        $data = $request->validate([
            'name' => ['required', 'string', 'max:255'],
            'email' => ['required', 'string', 'lowercase', 'email', 'max:255', 'unique:users,email'],
            'password' => ['required', 'string', 'confirmed', Password::min(8)],
        ]);

        $user = User::create($data);  // password is hashed by the model's cast

        Auth::guard('web')->login($user);
        $request->session()->regenerate();

        return response()->json($user, 201);
    }

    public function login(Request $request): JsonResponse
    {
        $this->ensureSession($request);

        $credentials = $request->validate([
            'email' => ['required', 'string', 'email'],
            'password' => ['required', 'string'],
        ]);

        // Emails are stored lowercase (registration requires it), so match "Ada@Example.test" too.
        $credentials['email'] = Str::lower($credentials['email']);
        $key = $credentials['email'].'|'.$request->ip();
        if (RateLimiter::tooManyAttempts($key, self::MAX_LOGIN_ATTEMPTS)) {
            throw ValidationException::withMessages([
                'email' => 'Too many login attempts. Try again in '.RateLimiter::availableIn($key).' seconds.',
            ])->status(429);
        }

        if (! Auth::guard('web')->attempt($credentials, $request->boolean('remember'))) {
            RateLimiter::hit($key, 60);
            // Same message for "unknown email" and "wrong password".
            throw ValidationException::withMessages(['email' => 'The provided credentials are incorrect.']);
        }

        RateLimiter::clear($key);
        $request->session()->regenerate();

        return response()->json(Auth::guard('web')->user());
    }

    public function logout(Request $request): Response
    {
        $this->ensureSession($request);

        Auth::guard('web')->logout();
        $request->session()->invalidate();
        $request->session()->regenerateToken();

        return response()->noContent();
    }

    private function ensureSession(Request $request): void
    {
        if (! $request->hasSession()) {
            abort(response()->json([
                'message' => 'Cookie login is only available to the UniNest frontend (send the request from FRONTEND_URL).',
            ], 400));
        }
    }
}
