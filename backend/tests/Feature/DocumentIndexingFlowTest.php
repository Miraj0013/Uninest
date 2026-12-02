<?php

namespace Tests\Feature;

use App\Jobs\DeleteDocumentIndex;
use App\Jobs\IndexDocument;
use App\Models\Document;
use App\Models\User;
use App\Services\DocumentStorage;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\Client\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Event;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Queue;
use Illuminate\Support\Facades\Storage;
use Laravel\Sanctum\Sanctum;
use RuntimeException;
use Tests\TestCase;

/**
 * Upload → queue → index through the API, duplicates, re-indexing and index deletion.
 * The AI service is always faked; nothing leaves this process.
 */
class DocumentIndexingFlowTest extends TestCase
{
    use RefreshDatabase;

    private User $user;

    protected function setUp(): void
    {
        parent::setUp();
        Storage::fake(DocumentStorage::DISK);
        $this->user = User::factory()->create();
        Sanctum::actingAs($this->user);
    }

    private function upload(?string $text = null)
    {
        return $this->post('/api/documents', ['file' => DocumentTest::pdf('notes.pdf', $text)], ['Accept' => 'application/json']);
    }

    private function fakeAi(): void
    {
        Http::fake(function (Request $request) {
            $aiId = basename($request->url());

            return $request->method() === 'DELETE'
                ? Http::response(null, 204)
                : Http::response([
                    'document_id' => $aiId, 'filename' => 'notes.pdf', 'total_pages' => 2,
                    'pages_without_text' => [], 'chunk_count' => 5, 'replaced_previous' => false, 'warnings' => [],
                ]);
        });
    }

    // --- upload --------------------------------------------------------------------------

    public function test_upload_queues_one_indexing_job_with_ids_only(): void
    {
        Queue::fake();

        $id = $this->upload()->assertCreated()->assertJsonPath('data.status', 'queued')->json('data.id');

        $document = Document::find($id);
        $this->assertMatchesRegularExpression('/^[0-9a-f-]{36}$/', $document->ai_document_id);
        Queue::assertPushed(IndexDocument::class, 1);
        Queue::assertPushed(IndexDocument::class, fn ($job) => $job->documentId === $id && $job->aiDocumentId === $document->ai_document_id);
    }

    public function test_upload_with_a_running_queue_ends_ready(): void
    {
        $this->fakeAi();  // QUEUE_CONNECTION=sync in tests: the job runs inside the request

        $id = $this->upload()->assertCreated()->assertJsonPath('data.status', 'ready')->json('data.id');

        $this->getJson("/api/documents/{$id}")->assertOk()->assertJson(['data' => [
            'status' => 'ready', 'page_count' => 2, 'chunk_count' => 5, 'pages_without_text' => [], 'index_error_code' => null,
        ]]);
    }

    public function test_upload_when_the_queue_is_unavailable_stays_uploaded(): void
    {
        config(['queue.default' => 'does-not-exist']);

        $id = $this->upload()->assertCreated()->assertJsonPath('data.status', 'uploaded')->json('data.id');

        $this->assertSame('uploaded', Document::find($id)->status->value);
    }

    public function test_the_ai_document_id_is_never_in_any_response(): void
    {
        Queue::fake();
        $id = $this->upload()->assertCreated()->json('data.id');
        $aiId = Document::find($id)->ai_document_id;
        Document::whereKey($id)->update(['status' => 'ready']);

        $responses = [
            $this->getJson('/api/documents'),
            $this->getJson("/api/documents/{$id}"),
            $this->postJson("/api/documents/{$id}/reindex"),
            $this->upload(),  // a second, different file
        ];
        foreach ($responses as $response) {
            $this->assertStringNotContainsString($aiId, $response->getContent());
            $this->assertStringNotContainsString('ai_document_id', $response->getContent());
        }
    }

    // --- duplicates ---------------------------------------------------------------------

    public function test_same_file_twice_is_409_with_the_existing_id_and_no_second_file(): void
    {
        Queue::fake();
        $first = $this->upload('same')->assertCreated()->json('data.id');

        $this->upload('same')->assertStatus(409)->assertExactJson([
            'message' => 'You have already uploaded this file.',
            'existing_document_id' => $first,
        ]);

        $this->assertDatabaseCount('documents', 1);
        $this->assertCount(1, Storage::disk(DocumentStorage::DISK)->allFiles());
        Queue::assertPushed(IndexDocument::class, 1);
    }

    public function test_another_user_may_upload_the_same_file(): void
    {
        Queue::fake();
        $this->upload('same')->assertCreated();

        Sanctum::actingAs(User::factory()->create());
        $this->upload('same')->assertCreated();

        $this->assertDatabaseCount('documents', 2);
    }

    public function test_duplicate_that_wins_the_race_is_caught_by_the_unique_constraint(): void
    {
        Queue::fake();
        $sha = hash('sha256', DocumentTest::pdfBytes('race'));
        // Another request inserts the same file right after our duplicate pre-check passed.
        Event::listen('eloquent.creating: '.Document::class, function () use ($sha) {
            Event::forget('eloquent.creating: '.Document::class);
            Document::factory()->create(['user_id' => $this->user->id, 'sha256' => $sha]);
        });

        $response = $this->upload('race');

        $winner = Document::sole();
        $response->assertStatus(409)->assertJsonPath('existing_document_id', $winner->id);
        $this->assertSame([], Storage::disk(DocumentStorage::DISK)->allFiles());  // our file was removed
        Queue::assertNothingPushed();
    }

    // --- reindex ------------------------------------------------------------------------

    public function test_reindex_of_a_ready_document_keeps_it_ready_and_queues_a_job(): void
    {
        Queue::fake();
        $document = Document::factory()->ready()->create(['user_id' => $this->user->id]);

        $this->postJson("/api/documents/{$document->id}/reindex")
            ->assertStatus(202)->assertJson(['data' => ['status' => 'ready', 'reindex_state' => 'queued']]);

        Queue::assertPushed(IndexDocument::class, fn ($job) => $job->aiDocumentId === $document->ai_document_id);
    }

    public function test_a_second_reindex_while_one_is_pending_is_409(): void
    {
        Queue::fake();
        $document = Document::factory()->ready()->create(['user_id' => $this->user->id]);

        $this->postJson("/api/documents/{$document->id}/reindex")->assertStatus(202);
        $this->postJson("/api/documents/{$document->id}/reindex")
            ->assertStatus(409)->assertExactJson(['message' => 'Indexing is already in progress.']);

        Queue::assertPushed(IndexDocument::class, 1);
    }

    public function test_failed_and_uploaded_documents_can_be_reindexed(): void
    {
        Queue::fake();
        foreach (['failed', 'uploaded'] as $status) {
            $document = Document::factory()->create(['user_id' => $this->user->id, 'status' => $status]);

            $this->postJson("/api/documents/{$document->id}/reindex")
                ->assertStatus(202)->assertJsonPath('data.status', 'queued');
        }
        Queue::assertPushed(IndexDocument::class, 2);
    }

    public function test_queued_or_indexing_documents_cannot_be_reindexed(): void
    {
        Queue::fake();
        foreach (['queued', 'indexing'] as $status) {
            $document = Document::factory()->create(['user_id' => $this->user->id, 'status' => $status]);
            $this->postJson("/api/documents/{$document->id}/reindex")->assertStatus(409);
        }
        $ready = Document::factory()->ready()->create(['user_id' => $this->user->id, 'reindex_state' => 'indexing']);
        $this->postJson("/api/documents/{$ready->id}/reindex")->assertStatus(409);

        Queue::assertNothingPushed();
    }

    public function test_stuck_indexing_states_can_be_restarted_after_ten_minutes(): void
    {
        Queue::fake();
        $old = now()->subSeconds(601);
        $stuck = Document::factory()->create(['user_id' => $this->user->id, 'status' => 'indexing', 'updated_at' => $old]);
        $stuckReady = Document::factory()->ready()->create(['user_id' => $this->user->id, 'reindex_state' => 'queued', 'updated_at' => $old]);
        $recent = Document::factory()->create(['user_id' => $this->user->id, 'status' => 'queued', 'updated_at' => now()->subSeconds(599)]);

        $this->postJson("/api/documents/{$stuck->id}/reindex")->assertStatus(202)->assertJsonPath('data.status', 'queued');
        $this->postJson("/api/documents/{$stuckReady->id}/reindex")->assertStatus(202)
            ->assertJson(['data' => ['status' => 'ready', 'reindex_state' => 'queued']]);
        $this->postJson("/api/documents/{$recent->id}/reindex")->assertStatus(409);

        $this->postJson("/api/documents/{$stuck->id}/reindex")->assertStatus(409);  // fresh again now
        Queue::assertPushed(IndexDocument::class, 2);
    }

    public function test_stale_limit_is_longer_than_the_job_and_its_lock(): void
    {
        $job = new IndexDocument(1, 'a');
        $this->assertGreaterThan(max($job->timeout, $job->uniqueFor), config('uninest.stale_indexing_seconds'));
    }

    public function test_reindex_end_to_end_replaces_the_index(): void
    {
        $this->fakeAi();
        $document = Document::factory()->ready()->create(['user_id' => $this->user->id]);
        Storage::disk(DocumentStorage::DISK)->put($document->stored_path, DocumentTest::pdfBytes('x'));

        $this->postJson("/api/documents/{$document->id}/reindex")->assertStatus(202)
            ->assertJson(['data' => ['status' => 'ready', 'reindex_state' => null, 'chunk_count' => 5]]);
    }

    public function test_reindex_of_another_users_document_is_404(): void
    {
        Queue::fake();
        $other = Document::factory()->ready()->create();

        $this->postJson("/api/documents/{$other->id}/reindex")->assertNotFound()->assertExactJson(['message' => 'Not found.']);
        $this->assertNull($other->refresh()->reindex_state);
        Queue::assertNothingPushed();
    }

    public function test_reindex_requires_login(): void
    {
        $this->app['auth']->forgetGuards();
        $document = Document::factory()->ready()->create();

        $this->postJson("/api/documents/{$document->id}/reindex")->assertUnauthorized();
    }

    public function test_reindex_when_the_queue_is_unavailable_is_503_and_undone(): void
    {
        config(['queue.default' => 'does-not-exist']);
        $ready = Document::factory()->ready()->create(['user_id' => $this->user->id]);
        $failed = Document::factory()->create(['user_id' => $this->user->id, 'status' => 'failed']);

        $this->postJson("/api/documents/{$ready->id}/reindex")->assertStatus(503);
        $this->postJson("/api/documents/{$failed->id}/reindex")->assertStatus(503);

        $this->assertSame(['ready', null], [$ready->refresh()->status->value, $ready->reindex_state]);
        $this->assertSame('uploaded', $failed->refresh()->status->value);  // can be retried
    }

    // --- deleting -----------------------------------------------------------------------

    public function test_deleting_a_document_queues_removal_of_its_index(): void
    {
        Queue::fake();
        $id = $this->upload()->json('data.id');
        $aiId = Document::find($id)->ai_document_id;

        $this->deleteJson("/api/documents/{$id}")->assertNoContent();

        Queue::assertPushed(DeleteDocumentIndex::class, fn ($job) => $job->aiDocumentId === $aiId);
    }

    public function test_failed_document_delete_queues_nothing(): void
    {
        Queue::fake();
        $id = $this->upload()->json('data.id');
        Event::listen('eloquent.deleting: '.Document::class, fn () => throw new RuntimeException('database is down'));

        $this->deleteJson("/api/documents/{$id}")->assertStatus(500);

        Queue::assertNotPushed(DeleteDocumentIndex::class);
    }

    public function test_deleting_a_user_queues_removal_of_all_their_indexes_after_commit(): void
    {
        Queue::fake();
        $mine = Document::factory()->count(2)->create(['user_id' => $this->user->id]);
        $other = Document::factory()->create();

        DB::transaction(function () {
            $this->user->delete();
            Queue::assertNotPushed(DeleteDocumentIndex::class);  // not before COMMIT
        });

        Queue::assertPushed(DeleteDocumentIndex::class, 2);
        foreach ($mine as $document) {
            Queue::assertPushed(DeleteDocumentIndex::class, fn ($job) => $job->aiDocumentId === $document->ai_document_id);
        }
        Queue::assertNotPushed(DeleteDocumentIndex::class, fn ($job) => $job->aiDocumentId === $other->ai_document_id);
    }

    public function test_user_deleted_in_a_rolled_back_transaction_keeps_their_indexes(): void
    {
        Queue::fake();
        Document::factory()->create(['user_id' => $this->user->id]);

        try {
            DB::transaction(function () {
                $this->user->delete();
                throw new RuntimeException('rollback');
            });
        } catch (RuntimeException) {
        }

        $this->assertDatabaseCount('documents', 1);
        Queue::assertNotPushed(DeleteDocumentIndex::class);
    }

    public function test_delete_with_a_running_queue_calls_the_ai_delete_endpoint(): void
    {
        $this->fakeAi();
        $id = $this->upload()->json('data.id');
        $aiId = Document::find($id)->ai_document_id;

        $this->deleteJson("/api/documents/{$id}")->assertNoContent();

        Http::assertSent(fn (Request $request) => $request->method() === 'DELETE'
            && $request->url() === "http://127.0.0.1:8011/rag/documents/{$aiId}");
    }
    public function test_upload_when_ai_is_disabled_stays_uploaded_without_queueing(): void
    {
        config(['uninest.ai_enabled' => false]);
        Queue::fake();
        Http::fake();

        $id = $this->upload()
            ->assertCreated()
            ->assertJsonPath('data.status', 'uploaded')
            ->json('data.id');

        $this->assertDatabaseHas('documents', [
            'id' => $id,
            'status' => 'uploaded',
        ]);

        Queue::assertNothingPushed();
        Http::assertNothingSent();
    }
}
