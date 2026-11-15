<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Exam Studio: practice exams (MCQ, CQ or both) that students create and take with a timer.
 *
 * - exams.source: "user" now; "bot" is reserved for AI-generated exams (added later).
 * - MCQ answers are marked automatically on submit. CQ (written) answers wait for AI marking
 *   (added later): exam_answers.awarded_marks stays null and the attempt stays "submitted".
 * - One counted attempt per user and exam (UNIQUE), like a contest; it is the leaderboard entry.
 * - Deleting a user keeps their public exams (user_id set null) so other students' results survive.
 */
return new class extends Migration
{
    public function up(): void
    {
        Schema::create('exams', function (Blueprint $table) {
            $table->id();
            $table->foreignId('user_id')->nullable()->constrained()->nullOnDelete();
            $table->string('title');
            $table->text('description')->nullable();
            $table->foreignId('course_id')->nullable()->constrained()->nullOnDelete();
            $table->string('format');                    // App\Enums\ExamFormat: mcq | cq | mixed
            $table->string('visibility');                // App\Enums\ExamVisibility: public | private
            $table->string('source')->default('user');   // user | bot
            $table->unsignedSmallInteger('duration_minutes');
            $table->boolean('published')->default(true);
            $table->timestamps();

            $table->index(['visibility', 'published', 'created_at']);
        });

        Schema::create('exam_questions', function (Blueprint $table) {
            $table->id();
            $table->foreignId('exam_id')->constrained()->cascadeOnDelete();
            $table->unsignedSmallInteger('position');
            $table->string('type');                      // mcq | cq
            $table->text('prompt');
            $table->json('options')->nullable();         // MCQ: list of strings
            $table->unsignedTinyInteger('correct_option')->nullable();  // MCQ: index into options (never sent to takers)
            $table->text('model_answer')->nullable();    // CQ: reference answer for marking and review
            $table->text('explanation')->nullable();     // shown in the review after submitting
            $table->unsignedSmallInteger('marks');
            $table->timestamps();

            $table->index(['exam_id', 'position']);
        });

        Schema::create('exam_attempts', function (Blueprint $table) {
            $table->id();
            $table->foreignId('exam_id')->constrained()->cascadeOnDelete();
            $table->foreignId('user_id')->constrained()->cascadeOnDelete();
            $table->string('status');                    // App\Enums\AttemptStatus
            $table->timestamp('started_at');
            $table->timestamp('deadline_at');
            $table->timestamp('submitted_at')->nullable();
            $table->unsignedInteger('score')->default(0);
            $table->unsignedInteger('max_score');
            $table->timestamps();

            $table->unique(['exam_id', 'user_id']);
            $table->index(['exam_id', 'status', 'score']);
        });

        Schema::create('exam_answers', function (Blueprint $table) {
            $table->id();
            $table->foreignId('exam_attempt_id')->constrained()->cascadeOnDelete();
            $table->foreignId('exam_question_id')->constrained()->cascadeOnDelete();
            $table->unsignedTinyInteger('selected_option')->nullable();
            $table->text('text_answer')->nullable();
            $table->unsignedSmallInteger('awarded_marks')->nullable();  // null = not marked yet
            $table->text('feedback')->nullable();
            $table->timestamps();

            $table->unique(['exam_attempt_id', 'exam_question_id']);
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('exam_answers');
        Schema::dropIfExists('exam_attempts');
        Schema::dropIfExists('exam_questions');
        Schema::dropIfExists('exams');
    }
};
