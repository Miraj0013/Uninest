<?php

use App\Http\Controllers\AuthController;
use App\Http\Controllers\CatalogController;
use App\Http\Controllers\DocumentController;
use App\Http\Controllers\HealthController;
use App\Http\Controllers\PostController;
use App\Http\Controllers\ProfileController;
use App\Http\Controllers\NotificationController;
use App\Http\Controllers\ExamController;
use App\Http\Controllers\ExamAttemptController;
use App\Http\Controllers\PasswordResetController;
use App\Http\Controllers\QuestionController;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Route;

// All routes here are prefixed with /api.

Route::get('/health', HealthController::class);

// Cookie-based auth for the React SPA (call GET /sanctum/csrf-cookie first).
Route::post('/auth/register', [AuthController::class, 'register']);
Route::post('/auth/login', [AuthController::class, 'login']);
Route::post('/auth/logout', [AuthController::class, 'logout'])->middleware('auth:sanctum');
Route::post('/auth/forgot-password', [PasswordResetController::class, 'sendLink'])->middleware('throttle:password-reset');
Route::post('/auth/reset-password', [PasswordResetController::class, 'reset'])->middleware('throttle:password-reset');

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

    // News feed: posts, votes, threaded comments.
    Route::get('/posts', [PostController::class, 'index']);
    Route::post('/posts', [PostController::class, 'store'])->middleware('throttle:posting');
    Route::get('/posts/{post}', [PostController::class, 'show']);
    Route::put('/posts/{post}', [PostController::class, 'update']);
    Route::delete('/posts/{post}', [PostController::class, 'destroy']);
    Route::post('/posts/{post}/vote', [PostController::class, 'vote']);
    Route::post('/posts/{post}/comments', [PostController::class, 'comment'])->middleware('throttle:posting');
    Route::delete('/comments/{comment}', [PostController::class, 'destroyComment']);

    // Exam Studio: practice exams, attempts with a timer, leaderboards.
    Route::get('/exams', [ExamController::class, 'index']);
    Route::post('/exams', [ExamController::class, 'store'])->middleware('throttle:posting');
    Route::get('/exams/{exam}', [ExamController::class, 'show']);
    Route::put('/exams/{exam}', [ExamController::class, 'update']);
    Route::delete('/exams/{exam}', [ExamController::class, 'destroy']);
    Route::get('/exams/{exam}/leaderboard', [ExamController::class, 'leaderboard']);
    Route::post('/exams/{exam}/attempts', [ExamAttemptController::class, 'start']);
    Route::get('/attempts', [ExamAttemptController::class, 'index']);
    Route::get('/attempts/{attempt}', [ExamAttemptController::class, 'show']);
    Route::put('/attempts/{attempt}/answers', [ExamAttemptController::class, 'save']);
    Route::post('/attempts/{attempt}/submit', [ExamAttemptController::class, 'submit']);

    // Dashboard / profile numbers and activity calendar.
    Route::get('/me/summary', [ProfileController::class, 'summary']);

    // Notification bell.
    Route::get('/notifications', [NotificationController::class, 'index']);
    Route::post('/notifications/read-all', [NotificationController::class, 'readAll']);
    Route::post('/notifications/{id}/read', [NotificationController::class, 'read']);

    // Questions about your own documents (answers arrive asynchronously; poll GET /questions/{id}).
    Route::get('/questions', [QuestionController::class, 'index']);
    Route::post('/questions', [QuestionController::class, 'store'])->middleware('throttle:questions');
    Route::get('/questions/{question}', [QuestionController::class, 'show']);
    Route::delete('/questions/{question}', [QuestionController::class, 'destroy']);
});
