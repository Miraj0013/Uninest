<?php

namespace App\Providers;

use Illuminate\Cache\RateLimiting\Limit;
use Illuminate\Http\Request;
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
    }
}
