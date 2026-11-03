<?php

use App\Http\Controllers\HealthController;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Route;

// All routes here are prefixed with /api.

Route::get('/health', HealthController::class);

// Current user for the React SPA (Sanctum session cookie or API token).
Route::get('/user', function (Request $request) {
    return $request->user();
})->middleware('auth:sanctum');
