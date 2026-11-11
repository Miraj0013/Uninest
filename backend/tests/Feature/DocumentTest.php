<?php

namespace Tests\Feature;

use App\Models\Document;
use App\Models\User;
use App\Services\DocumentStorage;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Queue;
use Illuminate\Support\Facades\Storage;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

class DocumentTest extends TestCase
{
    use RefreshDatabase;

    /**
     * A tiny but real PDF, so content-based MIME detection reports application/pdf.
     * Without $text every call gives different bytes (16 random hex characters, so the
     * size is always the same): the same user can't upload the same content twice.
     */
    public static function pdfBytes(?string $text = null): string
    {
        $text ??= bin2hex(random_bytes(8));

        return "%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n"
            ."2 0 obj << /Type /Pages /Kids [] /Count 0 >> endobj\n% {$text}\ntrailer << /Root 1 0 R >>\n%%EOF\n";
    }

    public static function pdf(string $name = 'lecture.pdf', ?string $text = null): UploadedFile
    {
        return UploadedFile::fake()->createWithContent($name, self::pdfBytes($text));
    }

    protected function setUp(): void
    {
        parent::setUp();
        Storage::fake(DocumentStorage::DISK);
        Queue::fake();  // indexing itself is tested in DocumentIndexingFlowTest / IndexDocumentJobTest
    }

    private function actingAsUser(?User $user = null): User
    {
        $user ??= User::factory()->create();
        Sanctum::actingAs($user);

        return $user;
    }

    private function upload(UploadedFile $file, array $extra = [])
    {
        return $this->post('/api/documents', array_merge(['file' => $file], $extra), ['Accept' => 'application/json']);
    }

    private function disk()
    {
        return Storage::disk(DocumentStorage::DISK);
    }

    // --- upload ----------------------------------------------------------------------

    public function test_upload_stores_pdf_privately_with_generated_name(): void
    {
        $user = $this->actingAsUser();

        $response = $this->upload(self::pdf('Week 1 Lecture.pdf', 'Hello'), ['title' => 'Biology week 1']);

        $response->assertCreated()->assertJson(['data' => [
            'title' => 'Biology week 1',
            'original_name' => 'Week 1 Lecture.pdf',
            'mime_type' => 'application/pdf',
            'size_bytes' => strlen(self::pdfBytes('Hello')),
            'status' => 'queued',
            'reindex_state' => null,
            'page_count' => null,
            'chunk_count' => null,
            'indexed_at' => null,
        ]]);
        $document = Document::sole();
        $this->assertSame($user->id, $document->user_id);
        $this->assertMatchesRegularExpression("#^documents/{$user->id}/[0-9a-f-]{36}\\.pdf$#", $document->stored_path);
        $this->assertStringNotContainsString('Week', $document->stored_path);
        $this->disk()->assertExists($document->stored_path);
        $this->assertSame(self::pdfBytes('Hello'), $this->disk()->get($document->stored_path));
        $this->assertSame(hash('sha256', self::pdfBytes('Hello')), $document->sha256);
    }

    public function test_responses_never_expose_storage_path_or_hash(): void
    {
        $this->actingAsUser();
        $created = $this->upload(self::pdf())->assertCreated();
        $id = $created->json('data.id');

        foreach ([$created, $this->getJson("/api/documents/{$id}"), $this->getJson('/api/documents')] as $response) {
            $this->assertStringNotContainsString('stored_path', $response->getContent());
            $this->assertStringNotContainsString('documents/', $response->getContent());
            $this->assertStringNotContainsString('sha256', $response->getContent());
        }
    }

    public function test_original_filename_is_never_used_as_a_path(): void
    {
        $this->actingAsUser();

        $response = $this->upload(self::pdf("../../../etc/pass\x01wd.pdf"));

        $response->assertCreated()->assertJsonPath('data.original_name', 'passwd.pdf');
        $this->assertStringNotContainsString('..', Document::sole()->stored_path);
        $this->assertCount(1, $this->disk()->allFiles());
    }

    public function test_upload_requires_login(): void
    {
        $this->upload(self::pdf())->assertUnauthorized();
        $this->assertSame([], $this->disk()->allFiles());
    }

    public function test_upload_requires_a_file(): void
    {
        $this->actingAsUser();

        $this->upload(self::pdf(), ['file' => null])->assertUnprocessable()->assertJsonValidationErrors('file');
        $this->postJson('/api/documents', ['file' => 'not a file'])->assertUnprocessable()->assertJsonValidationErrors('file');
    }

    public function test_non_pdf_content_is_rejected_even_with_pdf_name(): void
    {
        $this->actingAsUser();

        $this->upload(UploadedFile::fake()->createWithContent('notes.pdf', 'just some text, not a pdf'))
            ->assertUnprocessable()->assertJsonValidationErrors('file');
        $this->upload(UploadedFile::fake()->createWithContent('page.pdf', '<html><body>hi</body></html>'))
            ->assertUnprocessable()->assertJsonValidationErrors('file');
        $this->assertSame([], $this->disk()->allFiles());
        $this->assertSame(0, Document::count());
    }

    public function test_pdf_without_signature_in_first_1024_bytes_is_rejected(): void
    {
        $this->actingAsUser();
        // libmagic may still call this a PDF (it finds "%PDF-" later), but the signature rule must not.
        $late = str_repeat(' ', 2000).self::pdfBytes();

        $this->upload(UploadedFile::fake()->createWithContent('late.pdf', $late))
            ->assertUnprocessable()->assertJsonValidationErrors('file');
    }

    public function test_empty_file_is_rejected(): void
    {
        $this->actingAsUser();

        $this->upload(UploadedFile::fake()->createWithContent('empty.pdf', ''))
            ->assertUnprocessable()->assertJsonValidationErrors('file');
    }

    public function test_file_over_20_mib_is_rejected(): void
    {
        $this->actingAsUser();
        $tooBig = self::pdfBytes().str_repeat('0', 20 * 1024 * 1024);  // just over 20 MiB

        $this->upload(UploadedFile::fake()->createWithContent('big.pdf', $tooBig))
            ->assertUnprocessable()->assertJsonValidationErrors('file');
        $this->assertSame([], $this->disk()->allFiles());
    }

    public function test_file_of_exactly_20_mib_is_accepted(): void
    {
        $this->actingAsUser();
        $head = self::pdfBytes();
        $exact = $head.str_repeat('0', 20 * 1024 * 1024 - strlen($head));

        $this->upload(UploadedFile::fake()->createWithContent('exact.pdf', $exact))->assertCreated()
            ->assertJsonPath('data.size_bytes', 20 * 1024 * 1024);
    }

    public function test_title_is_optional_and_limited(): void
    {
        $this->actingAsUser();

        $this->upload(self::pdf(), ['title' => str_repeat('x', 256)])->assertUnprocessable()->assertJsonValidationErrors('title');
        $this->upload(self::pdf())->assertCreated()->assertJsonPath('data.title', null);
    }

    // --- list / view / download -----------------------------------------------------------

    public function test_list_shows_only_own_documents_newest_first(): void
    {
        $other = User::factory()->create();
        Document::factory()->for($other)->create(['original_name' => 'other.pdf']);
        $this->actingAsUser();
        $this->upload(self::pdf('first.pdf'))->assertCreated();
        $this->travel(1)->seconds();
        $this->upload(self::pdf('second.pdf'))->assertCreated();

        $response = $this->getJson('/api/documents');

        $response->assertOk();
        $this->assertSame(['second.pdf', 'first.pdf'], array_column($response->json('data'), 'original_name'));
        $response->assertJsonPath('meta.total', 2);
    }

    public function test_list_is_paginated(): void
    {
        $user = $this->actingAsUser();
        Document::factory()->count(25)->for($user)->create();

        $this->getJson('/api/documents')->assertOk()->assertJsonCount(20, 'data')->assertJsonPath('meta.last_page', 2);
        $this->getJson('/api/documents?page=2')->assertOk()->assertJsonCount(5, 'data');
    }

    public function test_owner_can_view_and_download(): void
    {
        $this->actingAsUser();
        $id = $this->upload(self::pdf('Notes Week 2.pdf', 'Hello'))->json('data.id');

        $this->getJson("/api/documents/{$id}")->assertOk()->assertJsonPath('data.original_name', 'Notes Week 2.pdf');

        $download = $this->get("/api/documents/{$id}/file");
        $download->assertOk()->assertHeader('Content-Type', 'application/pdf')->assertDownload('Notes Week 2.pdf');
        $download->assertHeader('X-Content-Type-Options', 'nosniff');
        $this->assertSame(self::pdfBytes('Hello'), $download->streamedContent());
    }

    public function test_download_of_missing_file_is_a_clean_404(): void
    {
        $user = $this->actingAsUser();
        $document = Document::factory()->for($user)->create();  // row without a file

        $this->getJson("/api/documents/{$document->id}/file")->assertNotFound()
            ->assertJsonPath('message', 'The file for this document is missing.');
    }

    public function test_unknown_document_is_404(): void
    {
        $this->actingAsUser();

        $this->getJson('/api/documents/999999')->assertNotFound();
        $this->getJson('/api/documents/abc')->assertNotFound();
    }

    // --- cross-user access ------------------------------------------------------------------

    public function test_other_users_documents_are_invisible_and_untouchable(): void
    {
        $owner = $this->actingAsUser();
        $id = $this->upload(self::pdf('private.pdf'), ['visibility' => 'private'])->json('data.id');
        $path = Document::find($id)->stored_path;

        $this->actingAsUser(User::factory()->create());  // a different student

        $this->getJson("/api/documents/{$id}")->assertNotFound();
        $this->getJson("/api/documents/{$id}/file")->assertNotFound();
        $this->deleteJson("/api/documents/{$id}")->assertNotFound();
        $this->assertSame([], $this->getJson('/api/documents')->json('data'));

        $this->assertDatabaseHas('documents', ['id' => $id, 'user_id' => $owner->id]);
        $this->disk()->assertExists($path);  // still there
    }

    public function test_every_document_route_requires_login(): void
    {
        $document = Document::factory()->create();

        $this->getJson('/api/documents')->assertUnauthorized();
        $this->getJson("/api/documents/{$document->id}")->assertUnauthorized();
        $this->getJson("/api/documents/{$document->id}/file")->assertUnauthorized();
        $this->deleteJson("/api/documents/{$document->id}")->assertUnauthorized();
    }

    public function test_user_id_cannot_be_injected_on_upload(): void
    {
        $victim = User::factory()->create();
        $attacker = $this->actingAsUser();

        $this->upload(self::pdf(), ['user_id' => $victim->id])->assertCreated();

        $this->assertSame($attacker->id, Document::sole()->user_id);
    }

    // --- delete -----------------------------------------------------------------------------

    public function test_owner_can_delete_row_and_file(): void
    {
        $this->actingAsUser();
        $id = $this->upload(self::pdf())->json('data.id');
        $path = Document::find($id)->stored_path;

        $this->deleteJson("/api/documents/{$id}")->assertNoContent();

        $this->assertDatabaseMissing('documents', ['id' => $id]);
        $this->disk()->assertMissing($path);
        $this->assertSame([], $this->disk()->allFiles());  // nothing left in trash either
        $this->getJson("/api/documents/{$id}")->assertNotFound();
    }

    public function test_deleting_a_document_whose_file_is_already_missing_removes_the_row(): void
    {
        $user = $this->actingAsUser();
        $document = Document::factory()->for($user)->create();

        $this->deleteJson("/api/documents/{$document->id}")->assertNoContent();

        $this->assertDatabaseMissing('documents', ['id' => $document->id]);
    }

    // --- deleting a user removes their files ----------------------------------------------------

    public function test_deleting_a_user_removes_their_private_pdf_files_but_not_others(): void
    {
        $leaving = $this->actingAsUser();
        $this->upload(self::pdf('a.pdf'), ['visibility' => 'private'])->assertCreated();
        $this->upload(self::pdf('b.pdf'), ['visibility' => 'private'])->assertCreated();
        $leavingPaths = Document::pluck('stored_path')->all();

        $staying = $this->actingAsUser(User::factory()->create());
        $this->upload(self::pdf('c.pdf'))->assertCreated();
        $stayingPath = $staying->documents()->value('stored_path');

        $leaving->delete();

        $this->assertDatabaseMissing('documents', ['user_id' => $leaving->id]);
        foreach ($leavingPaths as $path) {
            $this->disk()->assertMissing($path);
        }
        $this->disk()->assertExists($stayingPath);
        $this->assertSame([$stayingPath], $this->disk()->allFiles());
    }

    // --- review regressions -------------------------------------------------------------------

    public function test_missing_foreign_and_unknown_404s_are_identical(): void
    {
        $foreign = Document::factory()->create();  // belongs to another user
        $this->actingAsUser();

        $bodies = [
            $this->getJson('/api/documents/999999')->assertNotFound()->json(),
            $this->getJson("/api/documents/{$foreign->id}")->assertNotFound()->json(),
            $this->getJson('/api/documents/abc')->assertNotFound()->json(),
            $this->deleteJson("/api/documents/{$foreign->id}")->assertNotFound()->json(),
            $this->getJson("/api/documents/{$foreign->id}/file")->assertNotFound()->json(),
            $this->getJson('/api/no-such-route')->assertNotFound()->json(),
        ];

        foreach ($bodies as $body) {
            $this->assertSame(['message' => 'Not found.'], $body);  // no model names, no existence hints
        }
    }

    public function test_download_filename_header_is_exposed_to_the_spa(): void
    {
        $this->actingAsUser();
        $id = $this->upload(self::pdf())->json('data.id');

        $response = $this->withHeader('Origin', 'http://localhost:5173')->get("/api/documents/{$id}/file");

        $response->assertOk()->assertHeader('Access-Control-Allow-Origin', 'http://localhost:5173');
        $this->assertStringContainsStringIgnoringCase('Content-Disposition', $response->headers->get('Access-Control-Expose-Headers'));
    }

    public function test_download_works_for_unicode_and_special_names(): void
    {
        $this->actingAsUser();

        foreach (['Größe – Übung 1.pdf', '100% "final" notes.pdf', 'রসায়ন.pdf'] as $name) {
            $id = $this->upload(self::pdf($name, md5($name)))->assertCreated()->json('data.id');

            $response = $this->get("/api/documents/{$id}/file");

            $response->assertOk();
            $this->assertStringContainsString("filename*=utf-8''".rawurlencode($name), $response->headers->get('Content-Disposition'));
            $this->assertSame(self::pdfBytes(md5($name)), $response->streamedContent());
        }
    }
}
