<?php

namespace App\Models;

use App\Enums\DocumentStatus;
use App\Enums\DocumentVisibility;
use App\Enums\MaterialType;
use Database\Factories\DocumentFactory;
use Illuminate\Database\Eloquent\Attributes\Fillable;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Attributes\Hidden;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

/**
 * An uploaded PDF. The file lives on the private "local" disk at stored_path.
 * Milestone 10a: optional catalog metadata (course, section, teacher, topic, material type)
 * and a visibility (shared or private). user_id is null once the uploader's account was
 * deleted (only shared documents are kept then).
 * Create and delete documents through App\Services\DocumentStorage so the
 * file and the database row stay consistent.
 */
#[Fillable([
    'ai_document_id', 'course_id', 'section_id', 'teacher_id', 'original_name', 'title', 'topic', 'material_type',
    'visibility', 'stored_path', 'mime_type', 'size_bytes', 'sha256', 'status',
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
            'visibility' => DocumentVisibility::class,
            'material_type' => MaterialType::class,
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

    /** Can $user use this document? Its uploader always; everyone logged in if it is shared. */
    public function isVisibleTo(User $user): bool
    {
        return $this->isOwnedBy($user) || $this->visibility === DocumentVisibility::Shared;
    }

    /**
     * Only documents user $userId may use: their own, and every shared one. The single SQL
     * version of isVisibleTo(), used by questions (controller, AskQuestion job).
     */
    public function scopeVisibleTo(Builder $query, int $userId): Builder
    {
        return $query->where(fn (Builder $q) => $q->where('user_id', $userId)
            ->orWhere('visibility', DocumentVisibility::Shared->value));
    }

    public function isOwnedBy(User $user): bool
    {
        return $this->user_id !== null && $this->user_id === $user->id;
    }

    /**
     * The uploader; null once their account was deleted.
     *
     * @return BelongsTo<User, $this>
     */
    public function user(): BelongsTo
    {
        return $this->belongsTo(User::class);
    }

    /** @return BelongsTo<Course, $this> */
    public function course(): BelongsTo
    {
        return $this->belongsTo(Course::class);
    }

    /** @return BelongsTo<Section, $this> */
    public function section(): BelongsTo
    {
        return $this->belongsTo(Section::class);
    }

    /** @return BelongsTo<Teacher, $this> */
    public function teacher(): BelongsTo
    {
        return $this->belongsTo(Teacher::class);
    }
}
