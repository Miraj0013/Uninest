<?php

namespace App\Jobs;

use App\Exceptions\AiServiceException;
use App\Models\Document;
use App\Services\AiServiceClient;
use Illuminate\Contracts\Queue\ShouldQueue;
use Illuminate\Foundation\Queue\Queueable;
use Illuminate\Support\Facades\Log;
use Throwable;

/**
 * Remove a deleted document's index from the AI service, by its immutable
 * ai_document_id (the database row is already gone when this runs).
 *
 * "Not indexed" counts as success, so the job is safe to run in any order with
 * IndexDocument and safe to repeat. The AI service waits for a running index of
 * the same document before deleting, so a delete never races an index.
 */
class DeleteDocumentIndex implements ShouldQueue
{
    use Queueable;

    public int $tries = 5;

    public int $timeout = 330;

    public function __construct(public string $aiDocumentId)
    {
    }

    public function backoff(): array
    {
        return [60, 300, 900, 3600];
    }

    public function handle(): void
    {
        if (Document::query()->where('ai_document_id', $this->aiDocumentId)->exists()) {
            Log::warning('Skipped deleting an index that still belongs to a document', ['ai_document_id' => $this->aiDocumentId]);

            return;
        }

        try {
            app(AiServiceClient::class)->deleteIndex($this->aiDocumentId);
        } catch (AiServiceException $exception) {
            if ($exception->retryable) {
                throw $exception;  // service down or busy: the queue retries with the backoff above
            }
            $this->fail($exception);  // retrying can't help (bad config, rejected request)
        }
    }

    public function failed(?Throwable $exception): void
    {
        Log::error('AI index could not be deleted; remove it manually from the index folder', [
            'ai_document_id' => $this->aiDocumentId, 'exception' => $exception?->getMessage(),
        ]);
    }
}
