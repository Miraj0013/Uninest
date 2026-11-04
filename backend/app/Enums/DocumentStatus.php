<?php

namespace App\Enums;

/**
 * Where a document is in the AI indexing pipeline (Milestone 8e).
 *
 * New uploads start "queued". A re-index of a "ready" document keeps "ready"
 * and uses Document::reindex_state instead, because the old index keeps working.
 */
enum DocumentStatus: string
{
    case Uploaded = 'uploaded';  // stored, but indexing could not be queued; use /reindex
    case Queued = 'queued';      // waiting for the indexing job
    case Indexing = 'indexing';  // the AI service is processing it
    case Ready = 'ready';        // indexed; questions can be asked
    case Failed = 'failed';      // indexing failed; see index_error_code / index_error_message
}
