<?php

namespace App\Enums;

/** Which question types an exam may contain. */
enum ExamFormat: string
{
    case Mcq = 'mcq';      // multiple choice only
    case Cq = 'cq';        // creative/written questions only
    case Mixed = 'mixed';  // both

    public function allows(string $questionType): bool
    {
        return $this === self::Mixed || $this->value === $questionType;
    }
}
