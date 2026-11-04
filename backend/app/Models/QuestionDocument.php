<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Attributes\Fillable;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

/** A document selected for a question. document_id becomes null when the document is deleted. */
#[Fillable(['document_id', 'position'])]
class QuestionDocument extends Model
{
    public $timestamps = false;

    /** @return BelongsTo<Document, $this> */
    public function document(): BelongsTo
    {
        return $this->belongsTo(Document::class);
    }
}
