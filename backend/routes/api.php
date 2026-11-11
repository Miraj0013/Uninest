<?php

use App\Http\Controllers\AuthController;
use App\Http\Controllers\CatalogController;
use App\Http\Controllers\DocumentController;
use App\Http\Controllers\HealthController;
use App\Http\Controllers\QuestionController;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Route;

// All routes here are prefixed with /api.

Route::get('/health', HealthController::class);

// Cookie-based auth for the React SPA (call GET /sanctum/csrf-cookie first).
Route::post('/auth/register', [AuthController::class, 'register']);
Route::post('/auth/login', [AuthController::class, 'login']);
Route::post('/auth/logout', [AuthController::class, 'logout'])->middleware('auth:sanctum');

Route::middleware('auth:sanctum')->group(function () {
    // Current user (Sanctum session cookie or API token).
    Route::get('/user', function (Request $request) {
        return $request->user();
    });

    // Academic catalog (read-only; admin-managed through CatalogSeeder).
    Route::get('/courses', [CatalogController::class, 'courses']);
    Route::get('/teachers', [CatalogController::class, 'teachers']);

    // PDF study materials: your own, and shared ones (see DocumentPolicy).
    Route::get('/documents', [DocumentController::class, 'index']);
    Route::post('/documents', [DocumentController::class, 'store']);
    Route::get('/documents/{document}', [DocumentController::class, 'show']);
    Route::get('/documents/{document}/file', [DocumentController::class, 'download']);
    Route::delete('/documents/{document}', [DocumentController::class, 'destroy']);
    Route::post('/documents/{document}/reindex', [DocumentController::class, 'reindex']);

    // Questions about your own documents (answers arrive asynchronously; poll GET /questions/{id}).
    Route::get('/questions', [QuestionController::class, 'index']);
    Route::post('/questions', [QuestionController::class, 'store'])->middleware('throttle:questions');
    Route::get('/questions/{question}', [QuestionController::class, 'show']);
    Route::delete('/questions/{question}', [QuestionController::class, 'destroy']);
});
