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

];
