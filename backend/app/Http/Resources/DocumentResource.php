<?php

namespace App\Http\Resources;

use Illuminate\Http\Request;
use Illuminate\Http\Resources\Json\JsonResource;

/**
 * What the API shows about a document. The private storage path, the file
 * hash, the AI service's document ID (ai_document_id) and the uploader's e-mail and
 * user ID are deliberately left out.
 *
 * reindex_state is "queued"/"indexing" while a ready document is re-indexed, else null.
 * index_error_* describe the latest failed attempt (also kept on a ready document
 * whose re-index failed: its previous index still works).
 *
 * @mixin \App\Models\Document
 */
class DocumentResource extends JsonResource
{
    /** Load these to avoid one query per document in lists. */
    public const RELATIONS = ['course', 'section', 'teacher', 'user'];

    public function toArray(Request $request): array
    {
        return [
            'id' => $this->id,
            'title' => $this->title,
            'original_name' => $this->original_name,
            'course' => $this->course ? ['id' => $this->course->id, 'code' => $this->course->code, 'title' => $this->course->title] : null,
            'section' => $this->section ? ['id' => $this->section->id, 'name' => $this->section->name] : null,
            'teacher' => $this->teacher ? ['id' => $this->teacher->id, 'name' => $this->teacher->name] : null,
            'topic' => $this->topic,
            'material_type' => $this->material_type?->value,
            'visibility' => $this->visibility?->value,
            // Only the uploader's name (never e-mail or ID); null once their account was deleted.
            'uploader' => $this->user ? ['name' => $this->user->name] : null,
            'is_owner' => $request->user() !== null && $this->resource->isOwnedBy($request->user()),
            'mime_type' => $this->mime_type,
            'size_bytes' => $this->size_bytes,
            'status' => $this->status->value,
            'reindex_state' => $this->reindex_state,
            'page_count' => $this->page_count,
            'chunk_count' => $this->chunk_count,
            'pages_without_text' => $this->pages_without_text,
            'index_error_code' => $this->index_error_code,
            'index_error_message' => $this->index_error_message,
            'index_error_at' => $this->index_error_at?->toIso8601String(),
            'indexed_at' => $this->indexed_at?->toIso8601String(),
            'created_at' => $this->created_at?->toIso8601String(),
            'updated_at' => $this->updated_at?->toIso8601String(),
        ];
    }
}
