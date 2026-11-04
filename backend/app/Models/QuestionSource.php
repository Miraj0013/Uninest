<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Attributes\Fillable;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

/** One retrieved passage of a question. Removed automatically when its document is deleted. */
#[Fillable(['document_id', 'label', 'rank', 'score', 'page_number', 'chunk_index', 'text', 'above_min_score'])]
class QuestionSource extends Model
{
    public $timestamps = false;

    protected function casts(): array
    {
        return ['score' => 'float', 'rank' => 'integer', 'page_number' => 'integer', 'chunk_index' => 'integer',
            'above_min_score' => 'boolean'];
    }

    /** @return BelongsTo<Document, $this> */
    public function document(): BelongsTo
    {
        return $this->belongsTo(Document::class);
    }
}
