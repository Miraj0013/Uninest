<?php

namespace App\Models;

use App\Enums\QuestionStatus;
use Database\Factories\QuestionFactory;
use Illuminate\Database\Eloquent\Attributes\Fillable;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\HasMany;

/**
 * A question about one or more of a user's documents, and its answer.
 * Answers are written only by App\Jobs\AskQuestion.
 */
#[Fillable([
    'question', 'top_k', 'status', 'answer', 'refusal_reason', 'cited_labels', 'invalid_citations',
    'truncated', 'llm_seconds', 'error_code', 'error_message', 'answering_started_at', 'answered_at',
])]
class Question extends Model
{
    /** @use HasFactory<QuestionFactory> */
    use HasFactory;

    protected function casts(): array
    {
        return [
            'status' => QuestionStatus::class,
            'top_k' => 'integer',
            'cited_labels' => 'array',
            'invalid_citations' => 'array',
            'truncated' => 'boolean',
            'llm_seconds' => 'float',
            'answering_started_at' => 'datetime',
            'answered_at' => 'datetime',
        ];
    }

    /** @return BelongsTo<User, $this> */
    public function user(): BelongsTo
    {
        return $this->belongsTo(User::class);
    }

    /** The selected documents, in the order the user gave them. document_id is null once deleted. */
    public function questionDocuments(): HasMany
    {
        return $this->hasMany(QuestionDocument::class)->orderBy('position');
    }

    /** Retrieved passages, best first. Passages of deleted documents are already gone (FK cascade). */
    public function sources(): HasMany
    {
        return $this->hasMany(QuestionSource::class)->orderBy('rank');
    }
}
