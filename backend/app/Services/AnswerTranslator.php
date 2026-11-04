<?php

namespace App\Services;

use App\Exceptions\AiServiceException;

/**
 * Checks a POST /rag/ask answer from the AI service and turns it into what
 * Laravel stores: Laravel document IDs instead of AI UUIDs, no chunk IDs,
 * no raw model text.
 *
 * The answer is treated as untrusted. It is rejected (ai_bad_response) unless
 * it is internally consistent and every passage and citation belongs to one of
 * the documents this question was sent with ($documentIdsByUuid). A UUID that
 * isn't in that map (another user's document, a made-up one) is never translated.
 *
 * Citations are checked as source references only (each refers to a passage shown
 * to the model); like the AI service, we never claim they prove the statement.
 */
class AnswerTranslator
{
    public const REFUSAL_REASONS = ['no_relevant_sources', 'model_refused', 'no_citations', 'only_invalid_citations'];

    private const LABEL = '/^S[1-9][0-9]{0,2}$/';

    private const MAX_TEXT_CHARS = 20000;

    /**
     * @param  array<string, int>  $documentIdsByUuid  ai_document_id => documents.id, for this question only
     * @return array{answer: string, refused: bool, refusal_reason: ?string, cited_labels: list<string>,
     *               invalid_citations: list<string>, truncated: bool, llm_seconds: ?float,
     *               sources: list<array{document_id: int, label: ?string, rank: int, score: float, page_number: int,
     *                                   chunk_index: int, text: string, above_min_score: bool}>}
     */
    public function translate(array $data, array $documentIdsByUuid): array
    {
        $this->require(is_string($data['answer'] ?? null) && mb_strlen($data['answer']) <= self::MAX_TEXT_CHARS, 'answer');
        $this->require(is_bool($data['refused'] ?? null), 'refused');
        $this->require(($data['support_verified'] ?? null) === false, 'support_verified must be false');
        $this->require(is_bool($data['truncated'] ?? null), 'truncated');
        $this->require($this->isList($data['citations'] ?? null), 'citations');
        $this->require($this->isList($data['retrieved'] ?? null), 'retrieved');
        $this->require(count($data['retrieved']) <= (int) config('uninest.max_top_k'), 'too many retrieved');
        $this->require($this->isList($data['invalid_citations'] ?? null), 'invalid_citations');
        foreach ($data['invalid_citations'] as $label) {
            $this->require(is_string($label) && preg_match('/^S[0-9]{1,6}$/', $label) === 1, 'invalid_citations label');
        }
        $llmSeconds = $data['llm_seconds'] ?? null;
        $this->require($llmSeconds === null || ((is_int($llmSeconds) || is_float($llmSeconds)) && $llmSeconds >= 0), 'llm_seconds');

        $refused = $data['refused'];
        $reason = $data['refusal_reason'] ?? null;
        if ($refused) {
            $this->require(in_array($reason, self::REFUSAL_REASONS, true), 'refusal_reason');
            $this->require($data['citations'] === [], 'a refusal has no citations');
        } else {
            $this->require($reason === null, 'refusal_reason must be null');
            $this->require($data['citations'] !== [], 'an answer needs citations');
            $this->require(trim($data['answer']) !== '', 'empty answer');
        }

        $sources = [];
        $byLabel = [];
        foreach ($data['retrieved'] as $item) {
            $source = $this->source($item, $documentIdsByUuid);
            if ($source['label'] !== null) {
                $this->require(! isset($byLabel[$source['label']]), 'duplicate label');
                $byLabel[$source['label']] = ['chunk_id' => $item['chunk_id'], 'source' => $source];
            }
            $sources[] = $source;
        }
        $ranks = array_column($sources, 'rank');
        $this->require(count(array_unique($ranks)) === count($ranks), 'duplicate rank');

        $cited = [];
        foreach ($data['citations'] as $citation) {
            $this->require(is_array($citation), 'citation');
            $label = $citation['label'] ?? null;
            $this->require(is_string($label) && preg_match(self::LABEL, $label) === 1, 'citation label');
            $this->require(! in_array($label, $cited, true), 'duplicate citation');
            $uuid = $citation['document_id'] ?? null;
            $this->require(is_string($uuid) && isset($documentIdsByUuid[$uuid]), 'citation for an unknown document');
            $this->require(is_string($citation['chunk_id'] ?? null) && str_starts_with($citation['chunk_id'], $uuid.':'), 'citation chunk_id');
            // The cited passage must be one that was retrieved and shown under the same label.
            $match = $byLabel[$label] ?? null;
            $this->require($match !== null && $match['chunk_id'] === $citation['chunk_id']
                && $match['source']['document_id'] === $documentIdsByUuid[$uuid]
                && ($citation['page_number'] ?? null) === $match['source']['page_number'], 'citation does not match a shown passage');
            $cited[] = $label;
        }

        return [
            'answer' => $data['answer'],
            'refused' => $refused,
            'refusal_reason' => $reason,
            'cited_labels' => $cited,
            'invalid_citations' => array_values($data['invalid_citations']),
            'truncated' => $data['truncated'],
            'llm_seconds' => $llmSeconds === null ? null : (float) $llmSeconds,
            'sources' => $sources,
        ];
    }

    private function source(mixed $item, array $documentIdsByUuid): array
    {
        $this->require(is_array($item), 'retrieved item');
        $uuid = $item['document_id'] ?? null;
        $this->require(is_string($uuid) && isset($documentIdsByUuid[$uuid]), 'passage from an unknown document');
        $this->require(is_string($item['chunk_id'] ?? null) && str_starts_with($item['chunk_id'], $uuid.':'), 'passage chunk_id');
        $label = $item['label'] ?? null;
        $this->require($label === null || (is_string($label) && preg_match(self::LABEL, $label) === 1), 'passage label');
        $this->require(is_int($item['rank'] ?? null) && $item['rank'] >= 1, 'rank');
        $score = $item['score'] ?? null;
        $this->require((is_int($score) || is_float($score)) && is_finite((float) $score) && $score >= -1.001 && $score <= 1.001, 'score');
        $this->require(is_int($item['page_number'] ?? null) && $item['page_number'] >= 1, 'page_number');
        $this->require(is_int($item['chunk_index'] ?? null) && $item['chunk_index'] >= 0, 'chunk_index');
        $this->require(is_string($item['text'] ?? null) && mb_strlen($item['text']) <= self::MAX_TEXT_CHARS, 'text');
        $this->require(is_bool($item['above_min_score'] ?? null), 'above_min_score');

        return [
            'document_id' => $documentIdsByUuid[$uuid],
            'label' => $label,
            'rank' => $item['rank'],
            'score' => (float) $score,
            'page_number' => $item['page_number'],
            'chunk_index' => $item['chunk_index'],
            'text' => $item['text'],
            'above_min_score' => $item['above_min_score'],
        ];
    }

    private function isList(mixed $value): bool
    {
        return is_array($value) && array_is_list($value);
    }

    private function require(bool $condition, string $what): void
    {
        if (! $condition) {
            throw AiServiceException::badResponse('Ask response failed validation: '.$what, 200);
        }
    }
}
