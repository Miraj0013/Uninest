<?php

namespace Tests\Feature;

use App\Models\Document;
use App\Models\User;
use App\Services\DocumentStorage;
use Illuminate\Contracts\Filesystem\Filesystem;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Event;
use Illuminate\Support\Facades\Queue;
use Illuminate\Support\Facades\Storage;
use Laravel\Sanctum\Sanctum;
use RuntimeException;
use Tests\TestCase;

/**
 * File/database consistency when something goes wrong halfway.
 */
class DocumentFailureTest extends TestCase
{
    use RefreshDatabase;

    private User $user;

    protected function setUp(): void
    {
        parent::setUp();
        Storage::fake(DocumentStorage::DISK);
        Queue::fake();
        $this->user = User::factory()->create();
        Sanctum::actingAs($this->user);
    }

    private function disk(): Filesystem
    {
        return Storage::disk(DocumentStorage::DISK);
    }

    /** A private upload: since 10a, account deletion only removes private documents (and their files). */
    private function uploadOne(): Document
    {
        $this->post('/api/documents', ['file' => DocumentTest::pdf(), 'visibility' => 'private'], ['Accept' => 'application/json'])->assertCreated();

        return Document::sole();
    }

    public function test_database_failure_after_storing_removes_the_file(): void
    {
        Event::listen('eloquent.creating: '.Document::class, fn () => throw new RuntimeException('database is down'));

        $response = $this->post('/api/documents', ['file' => DocumentTest::pdf()], ['Accept' => 'application/json']);

        $response->assertStatus(500)->assertExactJson(['message' => 'The document could not be saved. Please try again.']);
        $this->assertSame(0, Document::count());
        $this->assertSame([], $this->disk()->allFiles());  // no orphaned PDF
        $this->assertStringNotContainsString('database is down', $response->getContent());
    }

    public function test_file_write_failure_creates_no_row(): void
    {
        $this->app->instance(DocumentStorage::class, new class extends DocumentStorage
        {
            public function disk(): Filesystem
            {
                $disk = \Mockery::mock(parent::disk())->makePartial();
                $disk->shouldReceive('putFileAs')->andReturn(false);

                return $disk;
            }
        });

        $this->post('/api/documents', ['file' => DocumentTest::pdf()], ['Accept' => 'application/json'])->assertStatus(500);

        $this->assertSame(0, Document::count());
    }

    public function test_database_failure_while_deleting_keeps_row_and_file(): void
    {
        $document = $this->uploadOne();
        Event::listen('eloquent.deleting: '.Document::class, fn () => throw new RuntimeException('database is down'));

        $response = $this->deleteJson("/api/documents/{$document->id}");

        $response->assertStatus(500)->assertExactJson(['message' => 'The document could not be deleted. Nothing was removed.']);
        $this->assertDatabaseHas('documents', ['id' => $document->id]);
        $this->disk()->assertExists($document->stored_path);  // moved back from trash
        $this->assertSame([$document->stored_path], $this->disk()->allFiles());
        $this->assertSame($document->sha256, hash('sha256', $this->disk()->get($document->stored_path)));
    }

    public function test_file_that_cannot_be_moved_keeps_row_and_file(): void
    {
        $document = $this->uploadOne();
        $this->app->instance(DocumentStorage::class, new class extends DocumentStorage
        {
            public function disk(): Filesystem
            {
                $disk = \Mockery::mock(parent::disk())->makePartial();
                $disk->shouldReceive('move')->andReturn(false);  // e.g. a permission problem

                return $disk;
            }
        });

        $this->deleteJson("/api/documents/{$document->id}")->assertStatus(500);

        $this->assertDatabaseHas('documents', ['id' => $document->id]);
        $this->disk()->assertExists($document->stored_path);
    }

    public function test_failed_user_deletion_keeps_their_files(): void
    {
        $document = $this->uploadOne();
        Event::listen('eloquent.deleting: '.User::class, fn () => throw new RuntimeException('database is down'));

        try {
            $this->user->delete();
            $this->fail('User deletion should have failed');
        } catch (RuntimeException) {
            // expected
        }

        $this->assertDatabaseHas('users', ['id' => $this->user->id]);
        $this->assertDatabaseHas('documents', ['id' => $document->id]);
        $this->disk()->assertExists($document->stored_path);
    }

    public function test_user_deletion_cancelled_by_a_listener_keeps_their_files(): void
    {
        $document = $this->uploadOne();
        Event::listen('eloquent.deleting: '.User::class, fn () => false);  // a listener vetoes the delete

        $this->assertFalse($this->user->delete());

        $this->assertDatabaseHas('documents', ['id' => $document->id]);
        $this->disk()->assertExists($document->stored_path);
    }

    public function test_user_deleted_in_a_rolled_back_transaction_keeps_their_files(): void
    {
        $document = $this->uploadOne();

        try {
            DB::transaction(function () {
                $this->user->delete();
                throw new RuntimeException('a later step in the same transaction failed');
            });
        } catch (RuntimeException) {
            // expected
        }

        $this->assertDatabaseHas('users', ['id' => $this->user->id]);
        $this->assertDatabaseHas('documents', ['id' => $document->id]);
        $this->disk()->assertExists($document->stored_path);  // files are only removed after COMMIT
    }

    public function test_user_deleted_in_a_committed_transaction_loses_their_files(): void
    {
        $document = $this->uploadOne();

        DB::transaction(fn () => $this->user->delete());

        $this->assertDatabaseMissing('documents', ['id' => $document->id]);
        $this->disk()->assertMissing($document->stored_path);
    }
}
