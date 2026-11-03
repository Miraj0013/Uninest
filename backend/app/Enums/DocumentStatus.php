<?php

namespace App\Enums;

/**
 * Where a document is in the AI indexing pipeline.
 *
 * Milestone 8d only sets "uploaded". The other states are used once
 * indexing through the AI service is added (Milestones 8e/8f).
 */
enum DocumentStatus: string
{
    case Uploaded = 'uploaded';  // stored, not sent to the AI service yet
    case Queued = 'queued';      // waiting for the indexing job
    case Indexing = 'indexing';  // the AI service is processing it
    case Ready = 'ready';        // indexed; questions can be asked
    case Failed = 'failed';      // indexing failed; see index_error_code / index_error_message
}
