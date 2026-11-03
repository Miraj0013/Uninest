<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::create('documents', function (Blueprint $table) {
            $table->id();  // also used as the AI service document_id later
            $table->foreignId('user_id')->constrained()->cascadeOnDelete();

            // File (stored privately; stored_path is never returned by the API)
            $table->string('original_name');           // cleaned display name, never used as a path
            $table->string('title')->nullable();
            $table->string('stored_path')->unique();   // documents/{user_id}/{uuid}.pdf on the private disk
            $table->string('mime_type');
            $table->unsignedBigInteger('size_bytes');
            $table->char('sha256', 64)->index();

            // AI indexing (filled from Milestone 8e/8f)
            $table->string('status')->default('uploaded');
            $table->unsignedInteger('page_count')->nullable();
            $table->unsignedInteger('chunk_count')->nullable();
            $table->json('pages_without_text')->nullable();
            $table->string('index_error_code')->nullable();
            $table->text('index_error_message')->nullable();
            $table->timestamp('indexed_at')->nullable();

            $table->timestamps();
            $table->index(['user_id', 'created_at']);
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('documents');
    }
};
