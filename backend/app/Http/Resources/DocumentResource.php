<?php

namespace App\Http\Resources;

use Illuminate\Http\Request;
use Illuminate\Http\Resources\Json\JsonResource;

/**
 * What the API shows about a document. The private storage path, the file
 * hash and the AI service's document ID (ai_document_id) are deliberately left out.
 *
 * reindex_state is "queued"/"indexing" while a ready document is re-indexed, else null.
 * index_error_* describe the latest failed attempt (also kept on a ready document
 * whose re-index failed: its previous index still works).
 *
 * @mixin \App\Models\Document
 */
class DocumentResource extends JsonResource
{
    public function toArray(Request $request): array
    {
        return [
            'id' => $this->id,
            'title' => $this->title,
            'original_name' => $this->original_name,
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
