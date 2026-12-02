<?php

namespace App\Jobs;

use App\Enums\DocumentStatus;
use App\Exceptions\AiServiceException;
use App\Models\Document;
use App\Services\AiServiceClient;
use App\Services\DocumentStorage;
use Illuminate\Contracts\Queue\ShouldBeUnique;
use Illuminate\Contracts\Queue\ShouldQueue;
use Illuminate\Foundation\Queue\Queueable;
use Illuminate\Support\Facades\Log;
use Throwable;

/**
 * Send one stored PDF to the AI service for indexing and record the result.
 *
 * Status rules:
 * - A document that was never indexed goes queued → indexing → ready, or → failed.
 * - A "ready" document stays "ready" during a re-index (its previous index keeps
 *   answering questions); only reindex_state changes (queued → indexing → null).
 *   If the re-index fails, it stays "ready" and the error is shown in index_error_*.
 *
 * The job only carries IDs (never a model), and every database write is a
 * conditional update on (id, ai_document_id): if the document was deleted in the
 * meantime, nothing is written, so a deleted document never becomes ready again.
 *
 * Deletion safety does not depend on queue order. The AI service refuses to index
 * an ID once it has been deleted (410 document_deleted). In addition, whenever
 * this job finds the row gone after a request may have reached the AI service
 * (any outcome, a retry, or failed()), it queues DeleteDocumentIndex again, in
 * case the first delete ran before the AI service created the index.
 *
 * Timeouts: HTTP 300 s (UNINEST_AI_INDEX_TIMEOUT) < job 330 s < queue retry_after 400 s.
 * Run the worker with: php artisan queue:work --queue=default,questions --timeout=330
 */
class IndexDocument implements ShouldQueue, ShouldBeUnique
{
    use Queueable;

    public int $tries = 3;

    public int $timeout = 330;

    /** Seconds the "only one indexing job per document" lock lives at most. */
    public int $uniqueFor = 400;

    /** Seconds to wait before attempt 2 and 3 after a temporary AI-service problem. */
    public const BACKOFF = [30, 120];

    public function __construct(public int $documentId, public string $aiDocumentId)
    {
    }

    public function uniqueId(): string
    {
        return (string) $this->documentId;
    }

    public function backoff(): array
    {
        return self::BACKOFF;
    }

    public function handle(DocumentStorage $storage): void
    {
        $document = $this->document()->first();
        if ($document === null) {
            if ($this->attempts() > 1) {
                // An earlier attempt may have reached the AI service (then timed out or was killed).
                $this->removeIndexOfDeletedDocument('retry');
            }

            return;  // deleted before this attempt: nothing to index
        }

        $wasReady = $document->status === DocumentStatus::Ready;
        $marked = $wasReady
            ? $this->document()->where('status', DocumentStatus::Ready->value)->update(['reindex_state' => 'indexing'])
            : $this->document()->update(['status' => DocumentStatus::Indexing->value]);
        if ($marked === 0) {
            return;  // deleted a moment ago
        }


        try {
            $stream = $storage->disk()->readStream($document->stored_path);

            if (! is_resource($stream)) {
                throw new AiServiceException(
                    'file_missing',
                    'The stored PDF could not be read.',
                    false
                );
            }

            try {
                $result = app(AiServiceClient::class)->indexDocument(
                    $this->aiDocumentId,
                    $stream,
                    $document->original_name,
                );
            } finally {
                if (is_resource($stream)) {
                    fclose($stream);
                }
            }
        } catch (AiServiceException $exception) {
            if ($this->documentIsGone()) {
                $this->removeIndexOfDeletedDocument('error: '.$exception->errorCode);

                return;
            }

            $this->handleAiError($exception, $wasReady);

            return;
        }

        $saved = $this->document()->update([
            'status' => DocumentStatus::Ready->value,
            'reindex_state' => null,
            'page_count' => $result['total_pages'],
            'chunk_count' => $result['chunk_count'],
            'pages_without_text' => json_encode($result['pages_without_text']),
            'indexed_at' => now(),
            'index_error_code' => null,
            'index_error_message' => null,
            'index_error_at' => null,
        ]);

        if ($saved === 0) {
            // Deleted while the AI service was indexing it. The delete job may have run
            // before this index existed, so remove it (again) to leave nothing behind.
            $this->removeIndexOfDeletedDocument('indexed after delete');
        }
    }

    /** Called by Laravel when the job gives up for an unexpected reason (exception, worker timeout). */
    public function failed(?Throwable $exception): void
    {
        Log::error('Indexing job failed', ['document_id' => $this->documentId, 'exception' => $exception?->getMessage()]);
        if ($this->documentIsGone()) {
            $this->removeIndexOfDeletedDocument('failed');  // e.g. the worker was killed mid-request

            return;
        }
        $this->markFailed('indexing_failed', 'Indexing did not finish. Please try re-indexing the document.');
    }

    private function documentIsGone(): bool
    {
        return ! $this->document()->exists();
    }

    /** Safe to repeat: "not indexed" counts as success, and the AI service retires the ID. */
    private function removeIndexOfDeletedDocument(string $reason): void
    {
        Log::info('Document deleted around indexing; queueing removal of its index', [
            'document_id' => $this->documentId, 'reason' => $reason,
        ]);
        DeleteDocumentIndex::dispatch($this->aiDocumentId);
    }

    private function handleAiError(AiServiceException $exception, bool $wasReady): void
    {
        Log::warning('AI indexing attempt failed', [
            'document_id' => $this->documentId, 'attempt' => $this->attempts(),
            'error' => $exception->errorCode, 'status' => $exception->status, 'reason' => $exception->reason,
        ]);

        if (! $exception->retryable || $this->attempts() >= $this->tries) {
            $this->markFailed($exception->errorCode, $exception->getMessage());

            return;
        }

        // Temporary problem (service down, busy, timeout): show it, then try again later.
        $this->document()->update([
            ...($wasReady ? ['reindex_state' => 'queued'] : ['status' => DocumentStatus::Queued->value]),
            ...$this->errorFields($exception->errorCode, $exception->getMessage()),
        ]);
        $this->release(self::BACKOFF[min($this->attempts(), count(self::BACKOFF)) - 1]);
    }

    /** A ready document keeps its working index; any other document becomes "failed". */
    private function markFailed(string $code, string $message): void
    {
        $this->document()->where('status', DocumentStatus::Ready->value)
            ->update(['reindex_state' => null, ...$this->errorFields($code, $message)]);
        $this->document()->where('status', '!=', DocumentStatus::Ready->value)
            ->update(['status' => DocumentStatus::Failed->value, 'reindex_state' => null, ...$this->errorFields($code, $message)]);
    }

    private function errorFields(string $code, string $message): array
    {
        return ['index_error_code' => $code, 'index_error_message' => $message, 'index_error_at' => now()];
    }

    /** Query for exactly this document; matches nothing once it is deleted. */
    private function document()
    {
        return Document::query()->whereKey($this->documentId)->where('ai_document_id', $this->aiDocumentId);
    }
}
