<?php

namespace App\Models;

use App\Enums\DocumentStatus;
use Database\Factories\DocumentFactory;
use Illuminate\Database\Eloquent\Attributes\Fillable;
use Illuminate\Database\Eloquent\Attributes\Hidden;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

/**
 * An uploaded PDF. The file lives on the private "local" disk at stored_path.
 * Create and delete documents through App\Services\DocumentStorage so the
 * file and the database row stay consistent.
 */
#[Fillable([
    'ai_document_id', 'original_name', 'title', 'stored_path', 'mime_type', 'size_bytes', 'sha256', 'status',
    'reindex_state', 'page_count', 'chunk_count', 'pages_without_text', 'index_error_code', 'index_error_message',
    'index_error_at', 'indexed_at',
])]
#[Hidden(['stored_path', 'ai_document_id'])]
class Document extends Model
{
    /** @use HasFactory<DocumentFactory> */
    use HasFactory;

    protected function casts(): array
    {
        return [
            'status' => DocumentStatus::class,
            'size_bytes' => 'integer',
            'page_count' => 'integer',
            'chunk_count' => 'integer',
            'pages_without_text' => 'array',
            'index_error_at' => 'datetime',
            'indexed_at' => 'datetime',
        ];
    }

    /** A usable AI index exists (status "ready"), even while a re-index is queued or running. */
    public function hasUsableIndex(): bool
    {
        return $this->status === DocumentStatus::Ready;
    }

    /** @return BelongsTo<User, $this> */
    public function user(): BelongsTo
    {
        return $this->belongsTo(User::class);
    }
}
