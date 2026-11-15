<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Attributes\Fillable;
use Illuminate\Database\Eloquent\Model;

#[Fillable(['position', 'type', 'prompt', 'options', 'correct_option', 'model_answer', 'explanation', 'marks'])]
class ExamQuestion extends Model
{
    protected function casts(): array
    {
        return ['options' => 'array', 'correct_option' => 'integer', 'marks' => 'integer', 'position' => 'integer'];
    }
}
