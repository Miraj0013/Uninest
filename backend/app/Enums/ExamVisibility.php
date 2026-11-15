<?php

namespace App\Enums;

enum ExamVisibility: string
{
    case Public = 'public';    // listed in Exam Studio; anyone can take it and see the leaderboard
    case Private = 'private';  // only the author
}
