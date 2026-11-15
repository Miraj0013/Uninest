<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Attributes\Fillable;
use Illuminate\Database\Eloquent\Model;

#[Fillable(['exam_question_id', 'selected_option', 'text_answer', 'awarded_marks', 'feedback'])]
class ExamAnswer extends Model
{
    protected function casts(): array
    {
        return ['selected_option' => 'integer', 'awarded_marks' => 'integer'];
    }
}
