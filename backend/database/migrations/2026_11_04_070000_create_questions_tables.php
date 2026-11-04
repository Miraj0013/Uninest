<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Milestone 8f: questions asked about a user's documents, and their answers.
 *
 * Deleting a document redacts history through the foreign keys, in the same
 * statement as the delete:
 * - question_sources rows of that document (passage text, page, score) are DELETED (cascade);
 * - question_documents.document_id becomes NULL, which marks "source deleted".
 * The question and its answer text stay. Deleting a user deletes all their questions.
 * No AI document UUIDs or chunk IDs are stored here.
 */
return new class extends Migration
{
    public function up(): void
    {
        Schema::create('questions', function (Blueprint $table) {
            $table->id();
            $table->foreignId('user_id')->constrained()->cascadeOnDelete();
            $table->text('question');
            $table->unsignedTinyInteger('top_k')->nullable();
            $table->string('status');               // App\Enums\QuestionStatus
            $table->text('answer')->nullable();
            $table->string('refusal_reason')->nullable();
            $table->json('cited_labels')->nullable();       // ["S1", "S2"]: labels the answer cites
            $table->json('invalid_citations')->nullable();  // labels the model invented
            $table->boolean('truncated')->default(false);
            $table->float('llm_seconds')->nullable();
            $table->string('error_code')->nullable();
            $table->string('error_message')->nullable();
            $table->timestamp('answering_started_at')->nullable();
            $table->timestamp('answered_at')->nullable();
            $table->timestamps();

            $table->index(['user_id', 'status']);
            $table->index(['user_id', 'created_at']);
        });

        Schema::create('question_documents', function (Blueprint $table) {
            $table->id();
            $table->foreignId('question_id')->constrained()->cascadeOnDelete();
            // NULL = the document was deleted after the question was asked.
            $table->foreignId('document_id')->nullable()->constrained()->nullOnDelete();
            $table->unsignedTinyInteger('position');
            $table->unique(['question_id', 'position']);
            $table->index('document_id');
        });

        Schema::create('question_sources', function (Blueprint $table) {
            $table->id();
            $table->foreignId('question_id')->constrained()->cascadeOnDelete();
            // Cascade: a deleted document's passages disappear from every question.
            $table->foreignId('document_id')->constrained()->cascadeOnDelete();
            $table->string('label')->nullable();     // "S1".. if shown to the model, else null
            $table->unsignedSmallInteger('rank');
            $table->float('score');
            $table->unsignedInteger('page_number');
            $table->unsignedInteger('chunk_index');
            $table->text('text');
            $table->boolean('above_min_score');
            $table->index(['question_id', 'rank']);
            $table->index('document_id');
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('question_sources');
        Schema::dropIfExists('question_documents');
        Schema::dropIfExists('questions');
    }
};
