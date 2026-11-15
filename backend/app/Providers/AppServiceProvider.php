<?php

namespace App\Providers;

use Illuminate\Cache\RateLimiting\Limit;
use Illuminate\Http\Request;
use Illuminate\Auth\Notifications\ResetPassword;
use Illuminate\Support\Facades\RateLimiter;
use Illuminate\Support\ServiceProvider;

class AppServiceProvider extends ServiceProvider
{
    /**
     * Register any application services.
     */
    public function register(): void
    {
        //
    }

    /**
     * Bootstrap any application services.
     */
    public function boot(): void
    {
        // POST /api/questions: each question costs real CPU time on the local LLM.
        RateLimiter::for('questions', fn (Request $request) => Limit::perMinute((int) config('uninest.questions_per_minute'))
            ->by('user:'.($request->user()?->id ?? $request->ip())));

        // New posts, comments and exams: limits spam without getting in a normal student's way.
        RateLimiter::for('posting', fn (Request $request) => Limit::perMinute(10)->by('posting:'.($request->user()?->id ?? $request->ip())));

        // Forgot/reset password: few requests per IP, so the routes can't be used to spam inboxes.
        RateLimiter::for('password-reset', fn (Request $request) => Limit::perMinute(5)->by('password-reset:'.$request->ip()));

        // Reset links point to the React app, which posts the token to /api/auth/reset-password.
        ResetPassword::createUrlUsing(fn ($user, string $token) => rtrim((string) config('uninest.frontend_url'), '/')
            .'/reset-password?token='.urlencode($token).'&email='.urlencode($user->getEmailForPasswordReset()));
    }
}
