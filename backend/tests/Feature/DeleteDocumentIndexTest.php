<?php

namespace Tests\Feature;

use App\Exceptions\AiServiceException;
use App\Jobs\DeleteDocumentIndex;
use App\Models\Document;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\Client\Request;
use Illuminate\Support\Facades\Http;
use Tests\TestCase;

class DeleteDocumentIndexTest extends TestCase
{
    use RefreshDatabase;

    private const AI_ID = '7d0c9a52-3b1e-4f6a-8c2d-9e8f7a6b5c4d';

    private function runJob(string $aiId = self::AI_ID): DeleteDocumentIndex
    {
        $job = (new DeleteDocumentIndex($aiId))->withFakeQueueInteractions();
        app()->call([$job, 'handle']);

        return $job;
    }

    public function test_sends_delete_for_the_uuid(): void
    {
        Http::fake(['*' => Http::response(null, 204)]);

        $this->runJob()->assertNotFailed();

        Http::assertSent(fn (Request $request) => $request->method() === 'DELETE'
            && $request->url() === 'http://127.0.0.1:8011/rag/documents/'.self::AI_ID);
    }

    public function test_an_index_that_does_not_exist_counts_as_deleted(): void
    {
        Http::fake(['*' => Http::response(['detail' => ['error' => 'document_not_indexed', 'message' => 'x']], 404)]);

        $this->runJob()->assertNotFailed();
    }

    public function test_temporary_error_is_thrown_so_the_queue_retries(): void
    {
        Http::fake(['*' => Http::failedConnection()]);

        $this->expectException(AiServiceException::class);
        $this->runJob();
    }

    public function test_permanent_error_fails_the_job_without_retrying(): void
    {
        config(['services.uninest_ai.url' => 'https://127.0.0.1:8011']);  // https isn't allowed
        Http::fake();

        $this->runJob()->assertFailed();
        Http::assertNothingSent();
    }

    public function test_never_deletes_an_index_that_still_belongs_to_a_document(): void
    {
        $document = Document::factory()->create();
        Http::fake();

        $this->runJob($document->ai_document_id)->assertNotFailed();

        Http::assertNothingSent();
    }

    public function test_retry_after_a_partial_failure_finishes_the_delete(): void
    {
        Http::fakeSequence()
            ->push(['detail' => ['error' => 'delete_failed', 'message' => 'Retry later.']], 500)
            ->push(['detail' => ['error' => 'document_not_indexed', 'message' => 'x']], 404);

        try {
            $this->runJob();
            $this->fail('A 500 must be retried');
        } catch (AiServiceException $exception) {
            $this->assertTrue($exception->retryable);
        }
        $this->runJob()->assertNotFailed();  // the retry: already gone counts as done

        Http::assertSentCount(2);
    }

    public function test_retry_settings(): void
    {
        $job = new DeleteDocumentIndex(self::AI_ID);

        $this->assertSame([5, 330, [60, 300, 900, 3600]], [$job->tries, $job->timeout, $job->backoff()]);
    }
}
