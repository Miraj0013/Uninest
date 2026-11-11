<?php

namespace App\Http\Resources;

use App\Enums\QuestionStatus;
use Illuminate\Http\Request;
use Illuminate\Http\Resources\Json\JsonResource;

/**
 * What the API shows about a question. Built field by field: AI document UUIDs,
 * chunk IDs and raw model output are never stored, so they can't appear here.
 *
 * Deleted documents: their passages are already gone (FK cascade). The same is shown
 * for a document that is no longer shared with the asker (10b). The document
 * entry shows deleted: true, and citations of their passages show
 * source_deleted: true instead of a page or name. The answer text is kept.
 *
 * @mixin \App\Models\Question
 */
class QuestionResource extends JsonResource
{
    public const RELATIONS = ['questionDocuments.document', 'sources.document'];

    /** Same text as the AI service's CITATION_NOTE (app/rag/schemas.py). */
    public const CITATION_NOTE = 'Citations are checked as source references only: each one refers to a passage that was retrieved '
        .'and shown to the model. They do not prove that the passage supports the statement.';

    public function toArray(Request $request): array
    {
        // A document someone else made private after the question was asked is shown exactly
        // like a deleted one: no ID, name, passages or pages (10b). The stored rows stay, so
        // it reappears if it is shared again.
        $user = $request->user();
        $usable = fn ($document) => $document !== null && $user !== null && $document->isVisibleTo($user);

        $documents = $this->questionDocuments->map(fn ($link) => $usable($link->document)
            ? ['document_id' => $link->document->id, 'title' => $link->document->title,
                'original_name' => $link->document->original_name, 'deleted' => false]
            : ['document_id' => null, 'title' => null, 'original_name' => null, 'deleted' => true]);

        $sources = $this->sources->filter(fn ($source) => $usable($source->document))->values();
        $sourcesByLabel = $sources->whereNotNull('label')->keyBy('label');
        $citations = collect($this->cited_labels ?? [])->map(function (string $label) use ($sourcesByLabel) {
            $source = $sourcesByLabel->get($label);

            return $source === null
                ? ['label' => $label, 'source_deleted' => true]
                : ['label' => $label, 'source_deleted' => false, ...$this->sourceFields($source)];
        });

        return [
            'id' => $this->id,
            'status' => $this->status->value,
            'question' => $this->question,
            'top_k' => $this->top_k,
            'documents' => $documents,
            'answer' => $this->answer,
            'refused' => $this->status === QuestionStatus::Refused,
            'refusal_reason' => $this->refusal_reason,
            'citations' => $citations,
            'invalid_citations' => $this->invalid_citations ?? [],
            'sources' => $sources->map(fn ($source) => [
                'label' => $source->label,
                'rank' => $source->rank,
                ...$this->sourceFields($source),
                'above_min_score' => $source->above_min_score,
                'text' => $source->text,
            ]),
            'sources_redacted' => $documents->contains('deleted', true),
            'truncated' => $this->truncated,
            'support_verified' => false,
            'citation_note' => self::CITATION_NOTE,
            'llm_seconds' => $this->llm_seconds,
            'error_code' => $this->error_code,
            'error_message' => $this->error_message,
            'created_at' => $this->created_at?->toIso8601String(),
            'answered_at' => $this->answered_at?->toIso8601String(),
            'updated_at' => $this->updated_at?->toIso8601String(),
        ];
    }

    private function sourceFields($source): array
    {
        return [
            'document_id' => $source->document_id,
            'title' => $source->document?->title,
            'original_name' => $source->document?->original_name,
            'page_number' => $source->page_number,
            'chunk_index' => $source->chunk_index,
            'score' => $source->score,
        ];
    }
}
