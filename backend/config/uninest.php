<?php

return [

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

];
