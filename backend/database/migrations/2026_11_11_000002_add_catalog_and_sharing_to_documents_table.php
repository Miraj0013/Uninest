<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Milestone 10a: catalog metadata, visibility and anonymous uploaders on documents.
 *
 * - course_id, section_id, teacher_id, topic, material_type: all nullable, so documents
 *   uploaded before 10a stay valid. Deleting a catalog entry only clears the link.
 * - visibility: "shared" or "private". Existing rows become PRIVATE (they were uploaded
 *   when every document was private); new uploads default to "shared" in the application.
 * - user_id becomes nullable with ON DELETE SET NULL: a deleted account's shared materials
 *   stay, with an anonymous uploader. Its private materials are deleted by the User model.
 *
 * Changing user_id makes SQLite rebuild the documents table (copy, drop, rename). Laravel
 * switches foreign keys off for that, so dropping the old table does not cascade into
 * question_sources / question_documents. SQLite ignores that switch inside a transaction;
 * Laravel runs SQLite migrations without one, and $withinTransaction = false keeps it so.
 * Verified on a copy of a database with questions: every row and link survived migrate,
 * rollback and re-migrate. assertForeignKeysIntact() stops the migration if not.
 */
return new class extends Migration
{
    public $withinTransaction = false;

    public function up(): void
    {
        Schema::table('documents', function (Blueprint $table) {
            $table->foreignId('course_id')->nullable()->after('ai_document_id')->constrained()->nullOnDelete();
            $table->foreignId('section_id')->nullable()->after('course_id')->constrained()->nullOnDelete();
            $table->foreignId('teacher_id')->nullable()->after('section_id')->constrained()->nullOnDelete();
            $table->string('topic')->nullable()->after('title');
            $table->string('material_type')->nullable()->after('topic');
            $table->string('visibility')->default('private')->after('material_type');
        });

        Schema::table('documents', function (Blueprint $table) {
            $table->dropForeign(['user_id']);
        });
        Schema::table('documents', function (Blueprint $table) {
            $table->foreignId('user_id')->nullable()->change();
            $table->foreign('user_id')->references('id')->on('users')->nullOnDelete();
            $table->index(['visibility', 'created_at']);
            $table->index(['course_id', 'section_id']);
        });

        $this->assertForeignKeysIntact();
    }

    public function down(): void
    {
        if (DB::table('documents')->whereNull('user_id')->exists()) {
            throw new RuntimeException('Cannot roll back: some shared documents belong to deleted accounts (user_id is NULL).');
        }

        Schema::table('documents', function (Blueprint $table) {
            $table->dropIndex(['visibility', 'created_at']);
            $table->dropIndex(['course_id', 'section_id']);
            $table->dropForeign(['user_id']);
        });
        Schema::table('documents', function (Blueprint $table) {
            $table->foreignId('user_id')->nullable(false)->change();
            $table->foreign('user_id')->references('id')->on('users')->cascadeOnDelete();
            $table->dropConstrainedForeignId('teacher_id');
            $table->dropConstrainedForeignId('section_id');
            $table->dropConstrainedForeignId('course_id');
            $table->dropColumn(['topic', 'material_type', 'visibility']);
        });

        $this->assertForeignKeysIntact();
    }

    /** Stop if the rebuild left a row pointing at nothing (SQLite only reports this on request). */
    private function assertForeignKeysIntact(): void
    {
        if (DB::getDriverName() === 'sqlite' && DB::select('PRAGMA foreign_key_check') !== []) {
            throw new RuntimeException('Foreign key check failed after rebuilding the documents table.');
        }
    }
};
