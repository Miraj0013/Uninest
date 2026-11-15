<?php

namespace App\Enums;

/**
 * An exam attempt: in_progress until submitted (or the timer runs out), then
 * "submitted" while written (CQ) answers wait for marking, "graded" when every answer is marked.
 */
enum AttemptStatus: string
{
    case InProgress = 'in_progress';
    case Submitted = 'submitted';
    case Graded = 'graded';

    /** @return list<string> */
    public static function finishedValues(): array
    {
        return [self::Submitted->value, self::Graded->value];
    }
}
