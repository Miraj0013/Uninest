<?php

namespace App\Enums;

/**
 * Where a question is. "queued" and "answering" count as pending
 * (at most uninest.max_pending_questions per user).
 */
enum QuestionStatus: string
{
    case Queued = 'queued';        // waiting for the AskQuestion job
    case Answering = 'answering';  // the AI service is working on it
    case Answered = 'answered';    // answer with at least one valid citation
    case Refused = 'refused';      // the documents don't support an answer (see refusal_reason); a normal outcome
    case Failed = 'failed';        // see error_code / error_message; ask again

    /** @return list<string> */
    public static function pendingValues(): array
    {
        return [self::Queued->value, self::Answering->value];
    }
}
