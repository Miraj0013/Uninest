<?php

namespace Tests\Feature;

use App\Jobs\DeleteDocumentIndex;
use App\Jobs\IndexDocument;
use App\Models\Document;
use App\Services\DocumentStorage;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\Client\Request;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Queue;
use Illuminate\Support\Facades\Storage;
use RuntimeException;
use Tests\TestCase;

/**
 * The IndexDocument job on its own: every AI-service answer is faked (Http::fake),
 * and the job's handle() is called directly with a fake queue job, so retries and
 * failures can be checked without a worker.
 */
class IndexDocumentJobTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        Storage::fake(DocumentStorage::DISK);
        Queue::fake();  // catches DeleteDocumentIndex dispatched by the job
    }

    /** A document row with its PDF on the fake disk. */
    private function document(bool $ready = false): Document
    {
        $factory = Document::factory();
        $document = ($ready ? $factory->ready() : $factory)->create(['status' => $ready ? 'ready' : 'queued']);
        Storage::disk(DocumentStorage::DISK)->put($document->stored_path, DocumentTest::pdfBytes('Hello'));

        return $document;
    }

    private function aiReplies(Document $document, array $overrides = []): array
    {
        return array_merge([
            'document_id' => $document->ai_document_id,
            'filename' => $document->original_name,
            'total_pages' => 12,
            'pages_without_text' => [4],
            'chunk_count' => 30,
            'replaced_previous' => false,
            'warnings' => [],
        ], $overrides);
    }

    private function runJob(Document $document, int $attempt = 1): IndexDocument
    {
        $job = (new IndexDocument($document->id, $document->ai_document_id))->withFakeQueueInteractions();
        $job->job->attempts = $attempt;
        app()->call([$job, 'handle']);

        return $job;
    }

    public function test_success_marks_the_document_ready_with_the_ai_numbers(): void
    {
        $document = $this->document();
        $document->forceFill(['index_error_code' => 'ai_unavailable', 'index_error_message' => 'old', 'index_error_at' => now()])->save();
        Http::fake(['127.0.0.1:8011/rag/documents/*' => Http::response($this->aiReplies($document))]);

        $this->runJob($document)->assertNotReleased();

        $document->refresh();
        $this->assertSame('ready', $document->status->value);
        $this->assertSame([12, 30, [4]], [$document->page_count, $document->chunk_count, $document->pages_without_text]);
        $this->assertNotNull($document->indexed_at);
        $this->assertNull($document->reindex_state);
        $this->assertNull($document->index_error_code);
        $this->assertNull($document->index_error_at);
        Http::assertSent(fn (Request $request) => $request->method() === 'POST'
            && $request->url() === "http://127.0.0.1:8011/rag/documents/{$document->ai_document_id}"
            && $request->isMultipart());
    }

    public function test_the_ai_service_gets_the_uuid_never_the_database_id(): void
    {
        $document = $this->document();
        Http::fake(['*' => Http::response($this->aiReplies($document))]);

        $this->runJob($document);

        Http::assertSent(fn (Request $request) => str_ends_with($request->url(), '/rag/documents/'.$document->ai_document_id));
        Http::assertNotSent(fn (Request $request) => str_ends_with($request->url(), '/rag/documents/'.$document->id));
    }

    public function test_reindex_of_a_ready_document_replaces_the_numbers_and_stays_ready(): void
    {
        $document = $this->document(ready: true);
        $document->forceFill(['reindex_state' => 'queued'])->save();
        Http::fake(['*' => Http::response($this->aiReplies($document, ['replaced_previous' => true, 'chunk_count' => 31]))]);

        $this->runJob($document);

        $document->refresh();
        $this->assertSame(['ready', null, 31], [$document->status->value, $document->reindex_state, $document->chunk_count]);
    }

    public function test_temporary_error_records_it_requeues_and_retries_after_30_s(): void
    {
        $document = $this->document();
        Http::fake(['*' => Http::response(['detail' => ['error' => 'llm_unavailable', 'message' => 'busy']], 503)]);

        $this->runJob($document, attempt: 1)->assertReleased(delay: 30);

        $document->refresh();
        $this->assertSame(['queued', 'ai_unavailable'], [$document->status->value, $document->index_error_code]);
        $this->assertNotNull($document->index_error_at);
    }

    public function test_second_temporary_error_waits_120_s(): void
    {
        $document = $this->document();
        Http::fake(['*' => Http::failedConnection()]);

        $this->runJob($document, attempt: 2)->assertReleased(delay: 120);
        $this->assertSame('queued', $document->refresh()->status->value);
    }

    public function test_temporary_error_on_the_last_attempt_fails_the_document(): void
    {
        $document = $this->document();
        Http::fake(['*' => Http::failedConnection()]);

        $this->runJob($document, attempt: 3)->assertNotReleased();

        $document->refresh();
        $this->assertSame(['failed', 'ai_unavailable'], [$document->status->value, $document->index_error_code]);
    }

    public function test_permanent_ai_error_fails_at_once_with_the_ai_message(): void
    {
        $document = $this->document();
        Http::fake(['*' => Http::response(['detail' => [
            'error' => 'no_extractable_text', 'message' => 'The PDF has no extractable text (it may be scanned).',
        ]], 422)]);

        $this->runJob($document, attempt: 1)->assertNotReleased();

        $document->refresh();
        $this->assertSame('failed', $document->status->value);
        $this->assertSame('no_extractable_text', $document->index_error_code);
        $this->assertSame('The PDF has no extractable text (it may be scanned).', $document->index_error_message);
    }

    public function test_failed_reindex_keeps_a_ready_document_ready_with_the_latest_error(): void
    {
        $document = $this->document(ready: true);
        $before = $document->only(['page_count', 'chunk_count']);
        $indexedAt = $document->indexed_at->toIso8601String();
        Http::fake(['*' => Http::response(['detail' => ['error' => 'pdf_encrypted', 'message' => 'Encrypted.']], 422)]);

        $this->runJob($document);

        $document->refresh();
        $this->assertSame(['ready', null], [$document->status->value, $document->reindex_state]);
        $this->assertSame(['pdf_encrypted', 'Encrypted.'], [$document->index_error_code, $document->index_error_message]);
        $this->assertNotNull($document->index_error_at);
        $this->assertSame($before, $document->only(['page_count', 'chunk_count']));  // old index still described
        $this->assertSame($indexedAt, $document->indexed_at->toIso8601String());
    }

    public function test_temporary_error_during_reindex_keeps_ready_and_requeues_the_reindex(): void
    {
        $document = $this->document(ready: true);
        Http::fake(['*' => Http::failedConnection()]);

        $this->runJob($document)->assertReleased(delay: 30);

        $document->refresh();
        $this->assertSame(['ready', 'queued', 'ai_unavailable'], [$document->status->value, $document->reindex_state, $document->index_error_code]);
    }

    public function test_status_is_indexing_while_the_ai_service_works(): void
    {
        $document = $this->document();
        $seen = null;
        Http::fake(function () use ($document, &$seen) {
            $seen = Document::find($document->id)->status->value;

            return Http::response($this->aiReplies($document));
        });

        $this->runJob($document);
        $this->assertSame('indexing', $seen);
    }

    public function test_ready_document_shows_reindex_state_indexing_while_the_ai_service_works(): void
    {
        $document = $this->document(ready: true);
        $seen = null;
        Http::fake(function () use ($document, &$seen) {
            $seen = Document::find($document->id)->only(['status', 'reindex_state']);

            return Http::response($this->aiReplies($document));
        });

        $this->runJob($document);
        $this->assertSame('ready', $seen['status']->value);
        $this->assertSame('indexing', $seen['reindex_state']);
    }

    // --- deleted documents and job order ------------------------------------------------

    public function test_document_deleted_before_the_job_runs_sends_nothing(): void
    {
        $document = $this->document();
        $document->delete();
        Http::fake();

        $this->runJob($document);

        Http::assertNothingSent();
        Queue::assertNothingPushed();
    }

    public function test_job_for_a_different_ai_id_does_nothing(): void
    {
        $document = $this->document();
        Http::fake();

        $job = (new IndexDocument($document->id, '00000000-0000-4000-8000-000000000000'))->withFakeQueueInteractions();
        app()->call([$job, 'handle']);

        Http::assertNothingSent();
        $this->assertSame('queued', $document->refresh()->status->value);
    }

    public function test_document_deleted_while_indexing_gets_its_new_index_removed(): void
    {
        $document = $this->document();
        Http::fake(function () use ($document) {
            Document::whereKey($document->id)->delete();  // the user deletes it meanwhile

            return Http::response($this->aiReplies($document));
        });

        $this->runJob($document);

        $this->assertDatabaseMissing('documents', ['id' => $document->id]);
        Queue::assertPushed(DeleteDocumentIndex::class, fn ($job) => $job->aiDocumentId === $document->ai_document_id);
    }

    public function test_document_deleted_while_indexing_fails_quietly_on_ai_error(): void
    {
        $document = $this->document();
        Http::fake(function () use ($document) {
            Document::whereKey($document->id)->delete();

            return Http::response(['detail' => ['error' => 'pdf_encrypted', 'message' => 'x']], 422);
        });

        $this->runJob($document)->assertNotFailed();
        $this->assertDatabaseCount('documents', 0);  // nothing re-created by the error update
    }

    // 8e race review: any attempt whose request may have reached the AI service must clean up
    // after a deleted document, whatever the outcome, because DeleteDocumentIndex may have run
    // before the AI service created the index.

    public function test_deleted_while_the_request_times_out_queues_index_removal(): void
    {
        $document = $this->document();
        Http::fake(function () use ($document) {
            Document::whereKey($document->id)->delete();  // the user deletes it meanwhile

            return Http::failedConnection('cURL error 28: Operation timed out');  // AI may still finish
        });

        $this->runJob($document)->assertNotReleased();  // nothing left to retry

        $this->assertDatabaseCount('documents', 0);
        Queue::assertPushed(DeleteDocumentIndex::class, fn ($job) => $job->aiDocumentId === $document->ai_document_id);
    }

    public function test_deleted_while_the_ai_refuses_a_retired_id_queues_index_removal(): void
    {
        $document = $this->document();
        Http::fake(function () use ($document) {
            Document::whereKey($document->id)->delete();

            return Http::response(['detail' => ['error' => 'document_deleted', 'message' => 'Deleted.']], 410);
        });

        $this->runJob($document)->assertNotFailed();

        $this->assertDatabaseCount('documents', 0);
        Queue::assertPushed(DeleteDocumentIndex::class, 1);
    }

    public function test_retry_after_the_document_was_deleted_queues_index_removal_without_a_request(): void
    {
        $document = $this->document();
        $document->delete();
        Http::fake();

        $this->runJob($document, attempt: 2);  // attempt 1 may have created an index before timing out

        Http::assertNothingSent();
        Queue::assertPushed(DeleteDocumentIndex::class, fn ($job) => $job->aiDocumentId === $document->ai_document_id);
    }

    public function test_failed_hook_after_the_document_was_deleted_queues_index_removal(): void
    {
        $document = $this->document();
        $document->delete();

        (new IndexDocument($document->id, $document->ai_document_id))->failed(new RuntimeException('worker killed'));

        $this->assertDatabaseCount('documents', 0);
        Queue::assertPushed(DeleteDocumentIndex::class, 1);
    }

    public function test_a_deleted_document_never_becomes_ready_again(): void
    {
        $document = $this->document();
        Http::fake(function () use ($document) {
            Document::whereKey($document->id)->delete();

            return Http::response($this->aiReplies($document));
        });

        foreach ([1, 2, 3] as $attempt) {
            $this->runJob($document, attempt: $attempt);
        }

        $this->assertDatabaseCount('documents', 0);
        $this->assertNull(Document::withoutGlobalScopes()->find($document->id));
    }

    public function test_missing_pdf_file_fails_without_a_request(): void
    {
        $document = $this->document();
        Storage::disk(DocumentStorage::DISK)->delete($document->stored_path);
        Http::fake();

        $this->runJob($document)->assertNotReleased();

        Http::assertNothingSent();
        $this->assertSame(['failed', 'file_missing'], [$document->refresh()->status->value, $document->index_error_code]);
    }

    public function test_external_ai_url_fails_permanently_without_a_request(): void
    {
        config(['services.uninest_ai.url' => 'http://10.0.0.5:8011']);
        $document = $this->document();
        Http::fake();

        $this->runJob($document)->assertNotReleased();

        Http::assertNothingSent();
        $this->assertSame(['failed', 'ai_config_error'], [$document->refresh()->status->value, $document->index_error_code]);
    }

    public function test_failed_hook_marks_a_new_document_failed_and_keeps_a_ready_one_ready(): void
    {
        $new = $this->document();
        $ready = $this->document(ready: true);
        $ready->forceFill(['reindex_state' => 'indexing'])->save();

        (new IndexDocument($new->id, $new->ai_document_id))->failed(new RuntimeException('worker timeout'));
        (new IndexDocument($ready->id, $ready->ai_document_id))->failed(new RuntimeException('worker timeout'));

        $this->assertSame(['failed', 'indexing_failed'], [$new->refresh()->status->value, $new->index_error_code]);
        $this->assertSame(['ready', null, 'indexing_failed'], [$ready->refresh()->status->value, $ready->reindex_state, $ready->index_error_code]);
    }

    // --- configuration ------------------------------------------------------------------

    public function test_timeouts_are_ordered_http_then_job_then_queue_retry(): void
    {
        $job = new IndexDocument(1, 'a');

        $this->assertSame([3, 330, 400, [30, 120]], [$job->tries, $job->timeout, $job->uniqueFor, $job->backoff()]);
        $this->assertLessThan($job->timeout, config('services.uninest_ai.index_timeout'));
        $this->assertLessThan(config('queue.connections.database.retry_after'), $job->timeout);
        $this->assertSame('1', $job->uniqueId());
    }

    public function test_the_queued_payload_holds_ids_only(): void
    {
        $payload = serialize(new IndexDocument(5, 'f3c8e1d2-aaaa-4bbb-8ccc-123456789abc'));

        $this->assertStringNotContainsString('App\\Models', $payload);
        $this->assertStringContainsString('f3c8e1d2-aaaa-4bbb-8ccc-123456789abc', $payload);
    }
}
