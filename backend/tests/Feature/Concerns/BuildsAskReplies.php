<?php

namespace Tests\Feature\Concerns;

use App\Models\Document;

/** Builds POST /rag/ask replies in the AI service's exact shape (app/rag/schemas.py AskResponse). */
trait BuildsAskReplies
{
    /** One retrieved passage of $document, labelled $label ("S1"...) or null when not shown to the model. */
    protected function passage(Document $document, int $rank, ?string $label, int $page = 1, float $score = 0.8, string $text = 'Mitosis produces two identical cells.'): array
    {
        return [
            'rank' => $rank, 'score' => $score, 'document_id' => $document->ai_document_id,
            'chunk_id' => $document->ai_document_id.':'.$document->original_name.'#p'.$page.'-c0',
            'filename' => $document->original_name, 'page_number' => $page, 'chunk_index' => 0,
            'text' => $text, 'above_min_score' => $score >= 0.3, 'label' => $label,
        ];
    }

    protected function citationOf(array $passage): array
    {
        return [
            'label' => $passage['label'], 'document_id' => $passage['document_id'], 'chunk_id' => $passage['chunk_id'],
            'filename' => $passage['filename'], 'page_number' => $passage['page_number'],
            'chunk_index' => $passage['chunk_index'], 'score' => $passage['score'],
        ];
    }

    /** An answered reply citing $cited (passages) out of $retrieved. */
    protected function answerReply(array $retrieved, array $cited, string $answer = 'Mitosis produces two identical cells [S1].', array $invalid = []): array
    {
        return [
            'question' => 'What does mitosis produce?', 'answer' => $answer, 'refused' => false, 'refusal_reason' => null,
            'citations' => array_map(fn ($p) => $this->citationOf($p), $cited), 'invalid_citations' => $invalid,
            'retrieved' => $retrieved, 'llm_called' => true, 'truncated' => false, 'support_verified' => false,
            'citation_note' => 'Citations are checked as source references only.', 'raw_llm_text' => 'RAW-MODEL-TEXT '.$answer,
            'prompt_tokens' => 120, 'completion_tokens' => 12, 'llm_seconds' => 1.5,
        ];
    }

    protected function refusalReply(array $retrieved, string $reason = 'no_relevant_sources', array $invalid = []): array
    {
        return [
            'question' => 'What does mitosis produce?', 'answer' => "I don't know based on the provided documents.",
            'refused' => true, 'refusal_reason' => $reason, 'citations' => [], 'invalid_citations' => $invalid,
            'retrieved' => $retrieved, 'llm_called' => $reason !== 'no_relevant_sources', 'truncated' => false,
            'support_verified' => false, 'citation_note' => 'x', 'raw_llm_text' => $reason === 'no_relevant_sources' ? null : 'RAW-MODEL-TEXT',
            'prompt_tokens' => null, 'completion_tokens' => null, 'llm_seconds' => null,
        ];
    }

    protected function aiError(string $code, int $status, string $message = 'detail'): array
    {
        return ['detail' => ['error' => $code, 'message' => $message]];
    }
}
