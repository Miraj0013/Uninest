<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Str;

/**
 * Milestone 8e: link documents to their AI-service index and make duplicates impossible.
 *
 * - ai_document_id: random UUID used as the AI service's document_id. Never the plain
 *   database id (ids can be reused after a database reset) and never shown by the API.
 * - reindex_state: "queued" / "indexing" while a ready document is being re-indexed;
 *   status stays "ready" because the previous index keeps working.
 * - index_error_at: when index_error_code/message (the latest attempt's error) was set.
 * - UNIQUE (user_id, sha256): the database itself refuses a second copy of the same
 *   file for the same user, even for two uploads at the same moment.
 */
return new class extends Migration
{
    public function up(): void
    {
        $duplicates = DB::table('documents')->select('user_id', 'sha256')
            ->groupBy('user_id', 'sha256')->havingRaw('count(*) > 1')->count();
        if ($duplicates > 0) {
            throw new RuntimeException("Cannot add UNIQUE(user_id, sha256): {$duplicates} duplicate group(s) exist. Remove the duplicates first.");
        }

        Schema::table('documents', function (Blueprint $table) {
            $table->uuid('ai_document_id')->nullable()->after('user_id');
            $table->string('reindex_state')->nullable()->after('status');
            $table->timestamp('index_error_at')->nullable()->after('index_error_message');
        });

        DB::table('documents')->whereNull('ai_document_id')->orderBy('id')->each(function ($row) {
            DB::table('documents')->where('id', $row->id)->update(['ai_document_id' => (string) Str::uuid()]);
        });

        Schema::table('documents', function (Blueprint $table) {
            $table->unique('ai_document_id');
            $table->dropIndex(['sha256']);
            $table->unique(['user_id', 'sha256']);
        });
    }

    public function down(): void
    {
        Schema::table('documents', function (Blueprint $table) {
            $table->dropUnique(['user_id', 'sha256']);
            $table->index('sha256');
            $table->dropUnique(['ai_document_id']);
        });

        Schema::table('documents', function (Blueprint $table) {
            $table->dropColumn(['ai_document_id', 'reindex_state', 'index_error_at']);
        });
    }
};
