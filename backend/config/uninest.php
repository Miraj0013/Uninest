<?php

return [

        /*
    | Disable AI features during deployment while keeping the AI code intact.
    */
    'ai_enabled' => (bool) env('UNINEST_AI_ENABLED', true),
// The React app (password reset links in emails point here).
    'frontend_url' => env('FRONTEND_URL', 'http://localhost:5173'),

    /*
    | Largest PDF accepted by POST /api/documents, in kilobytes (20480 KB = 20 MiB).
    | It matches the AI service's limit. PHP must allow it too: start the dev
    | server with ./serve.sh, which loads php/uploads.ini
    | (upload_max_filesize=20M, post_max_size=25M).
    */
    'max_upload_kb' => (int) env('UNINEST_MAX_UPLOAD_KB', 20480),

    'documents_per_page' => 20,

    /*
    | A queued/indexing state that hasn't changed for this many seconds is treated
    | as stuck (e.g. the worker died), and POST /reindex may start over. Must be
    | longer than the job timeout (330 s) and its unique lock (400 s).
    */
    'stale_indexing_seconds' => 600,

    /*
    | Questions (Milestone 8f). The limits match the AI service
    | (AI_RAG_MAX_DOCUMENTS, AI_RAG_MAX_QUESTION_CHARS, AI_RAG_MAX_TOP_K).
    */
    'max_documents_per_question' => 20,
    'max_question_chars' => 1000,
    'max_top_k' => 10,
    'questions_per_page' => 20,
    'questions_per_minute' => 10,         // per user (rate limit)
    'max_pending_questions' => 2,         // queued or answering, per user
    'pending_lock_wait_seconds' => 3,     // how long POST /api/questions waits for the per-user lock

];
