<?php

namespace Tests\Feature;

use App\Jobs\DeleteDocumentIndex;
use App\Models\Course;
use App\Models\Document;
use App\Models\Section;
use App\Models\Teacher;
use App\Models\User;
use App\Services\DocumentStorage;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Queue;
use Illuminate\Support\Facades\Storage;
use Laravel\Sanctum\Sanctum;
use PHPUnit\Framework\Attributes\DataProvider;
use RuntimeException;
use Tests\TestCase;

/** Milestone 10a: catalog metadata on uploads, shared/private visibility and who may do what. */
class DocumentSharingTest extends TestCase
{
    use RefreshDatabase;

    private User $alice;

    private User $bob;

    private Course $dataStructures;

    private Course $algorithms;

    private Teacher $farhana;

    private Teacher $tanvir;

    private Section $dsA;

    private Section $dsB;

    protected function setUp(): void
    {
        parent::setUp();
        Storage::fake(DocumentStorage::DISK);
        Queue::fake();  // indexing is tested elsewhere
        $this->alice = User::factory()->create(['name' => 'Alice Akter']);
        $this->bob = User::factory()->create(['name' => 'Bob Barua']);
        $this->farhana = Teacher::factory()->create(['name' => 'Dr. Farhana Rahman', 'initials' => 'FR']);
        $this->tanvir = Teacher::factory()->create(['name' => 'Md. Tanvir Hasan', 'initials' => 'MTH']);
        $this->dataStructures = Course::factory()->create(['code' => 'CSE 2101', 'title' => 'Data Structures']);
        $this->algorithms = Course::factory()->create(['code' => 'CSE 2201', 'title' => 'Algorithms']);
        $this->dsA = Section::factory()->create(['course_id' => $this->dataStructures->id, 'teacher_id' => $this->farhana->id, 'name' => 'A']);
        $this->dsB = Section::factory()->create(['course_id' => $this->dataStructures->id, 'teacher_id' => $this->tanvir->id, 'name' => 'B']);
    }

    private function as(User $user): static
    {
        Sanctum::actingAs($user);

        return $this;
    }

    private function upload(array $fields = [], ?string $text = null)
    {
        return $this->post('/api/documents', ['file' => DocumentTest::pdf('lecture.pdf', $text), ...$fields], ['Accept' => 'application/json']);
    }

    private function dsUpload(array $extra = [], ?string $text = null): int
    {
        return $this->upload([
            'course_id' => $this->dataStructures->id, 'section_id' => $this->dsA->id,
            'topic' => 'Binary search trees', 'material_type' => 'slides', ...$extra,
        ], $text)->assertCreated()->json('data.id');
    }

    // --- upload with metadata -------------------------------------------------------------

    public function test_upload_stores_catalog_metadata_and_is_shared_by_default(): void
    {
        $response = $this->as($this->alice)->upload([
            'title' => 'Week 5', 'course_id' => $this->dataStructures->id, 'section_id' => $this->dsA->id,
            'topic' => '  Binary search trees ', 'material_type' => 'lecture_notes',
        ]);

        $response->assertCreated()->assertJson(['data' => [
            'title' => 'Week 5',
            'course' => ['id' => $this->dataStructures->id, 'code' => 'CSE 2101', 'title' => 'Data Structures'],
            'section' => ['id' => $this->dsA->id, 'name' => 'A'],
            'teacher' => ['id' => $this->farhana->id, 'name' => 'Dr. Farhana Rahman'],  // from the section
            'topic' => 'Binary search trees',
            'material_type' => 'lecture_notes',
            'visibility' => 'shared',
            'uploader' => ['name' => 'Alice Akter'],
            'is_owner' => true,
            'status' => 'queued',
        ], 'meta' => ['duplicates_in_course' => []]]);
        $this->assertNoPrivateFields($response->getContent());
    }

    public function test_upload_can_be_private_and_metadata_is_optional(): void
    {
        $this->as($this->alice)->upload(['visibility' => 'private'])->assertCreated()->assertJson(['data' => [
            'visibility' => 'private', 'course' => null, 'section' => null, 'teacher' => null, 'topic' => null, 'material_type' => null,
        ]]);
        $this->upload()->assertCreated()->assertJsonPath('data.visibility', 'shared');
    }

    public function test_a_teacher_can_be_given_without_a_section(): void
    {
        $this->as($this->alice)->upload(['course_id' => $this->algorithms->id, 'teacher_id' => $this->tanvir->id])
            ->assertCreated()->assertJsonPath('data.teacher.name', 'Md. Tanvir Hasan');
    }

    /** @return array<string, array{0: \Closure, 1: string}> */
    public static function invalidUploads(): array
    {
        return [
            'unknown course' => [fn ($t) => ['course_id' => 999], 'course_id'],
            'section without course' => [fn ($t) => ['section_id' => $t->dsA->id], 'section_id'],
            'section of another course' => [fn ($t) => ['course_id' => $t->algorithms->id, 'section_id' => $t->dsA->id], 'section_id'],
            'teacher not teaching the section' => [fn ($t) => ['course_id' => $t->dataStructures->id, 'section_id' => $t->dsA->id, 'teacher_id' => $t->tanvir->id], 'teacher_id'],
            'unknown teacher' => [fn ($t) => ['teacher_id' => 999], 'teacher_id'],
            'unknown material type' => [fn ($t) => ['material_type' => 'exam_answers'], 'material_type'],
            'unknown visibility' => [fn ($t) => ['visibility' => 'public'], 'visibility'],
            'topic too long' => [fn ($t) => ['topic' => str_repeat('x', 256)], 'topic'],
        ];
    }

    #[DataProvider('invalidUploads')]
    public function test_invalid_metadata_is_refused_and_nothing_is_stored(\Closure $fields, string $error): void
    {
        $this->as($this->alice)->upload($fields($this))->assertUnprocessable()->assertJsonValidationErrors($error);

        $this->assertDatabaseCount('documents', 0);
        $this->assertSame([], Storage::disk(DocumentStorage::DISK)->allFiles());
    }

    public function test_uploading_needs_login(): void
    {
        $this->upload()->assertUnauthorized();
        $this->assertDatabaseCount('documents', 0);
    }

    // --- duplicates -------------------------------------------------------------------------

    public function test_another_students_shared_copy_in_the_same_course_is_reported(): void
    {
        $alices = $this->as($this->alice)->dsUpload([], 'same file');

        $this->as($this->bob)->upload(['course_id' => $this->dataStructures->id], 'same file')
            ->assertCreated()->assertJsonPath('meta.duplicates_in_course', [$alices]);
        // A different course is not "the same course".
        $this->upload(['course_id' => $this->algorithms->id], 'other text')->assertJsonPath('meta.duplicates_in_course', []);
    }

    public function test_a_private_copy_of_another_student_is_never_revealed(): void
    {
        $this->as($this->alice)->dsUpload(['visibility' => 'private'], 'same file');

        $this->as($this->bob)->upload(['course_id' => $this->dataStructures->id], 'same file')
            ->assertCreated()->assertJsonPath('meta.duplicates_in_course', []);
    }

    public function test_the_same_student_still_cannot_upload_the_same_file_twice(): void
    {
        $first = $this->as($this->alice)->dsUpload([], 'same file');

        $this->upload([], 'same file')->assertStatus(409)->assertJsonPath('existing_document_id', $first);
    }

    // --- visibility -----------------------------------------------------------------------------

    public function test_shared_materials_can_be_viewed_and_downloaded_by_other_students(): void
    {
        $id = $this->as($this->alice)->dsUpload([], 'shared text');

        $this->as($this->bob)->getJson("/api/documents/{$id}")->assertOk()
            ->assertJson(['data' => ['uploader' => ['name' => 'Alice Akter'], 'is_owner' => false, 'visibility' => 'shared']]);
        $download = $this->get("/api/documents/{$id}/file")->assertOk();
        $this->assertSame(DocumentTest::pdfBytes('shared text'), $download->streamedContent());
    }

    public function test_private_materials_are_invisible_to_other_students_but_not_to_their_owner(): void
    {
        $id = $this->as($this->alice)->dsUpload(['visibility' => 'private']);
        $this->getJson("/api/documents/{$id}")->assertOk()->assertJsonPath('data.visibility', 'private');
        $this->get("/api/documents/{$id}/file")->assertOk();

        $this->as($this->bob);
        foreach (["/api/documents/{$id}", "/api/documents/{$id}/file"] as $url) {
            $this->getJson($url)->assertNotFound()->assertExactJson(['message' => 'Not found.']);
        }
        $this->deleteJson("/api/documents/{$id}")->assertNotFound();
        $this->postJson("/api/documents/{$id}/reindex")->assertNotFound();
    }

    public function test_only_the_uploader_can_delete_or_reindex_a_shared_material(): void
    {
        $id = $this->as($this->alice)->dsUpload();
        Document::whereKey($id)->update(['status' => 'failed']);

        $this->as($this->bob)->deleteJson("/api/documents/{$id}")->assertForbidden()
            ->assertJsonPath('message', 'Only the student who uploaded this material can change it.');
        $this->postJson("/api/documents/{$id}/reindex")->assertForbidden();
        $this->assertDatabaseHas('documents', ['id' => $id, 'status' => 'failed']);
        Queue::assertPushed(\App\Jobs\IndexDocument::class, 1);  // only the upload's

        $this->as($this->alice)->postJson("/api/documents/{$id}/reindex")->assertStatus(202);
        $this->deleteJson("/api/documents/{$id}")->assertNoContent();
    }

    // --- listing and filters ------------------------------------------------------------------

    private function seedMaterials(): array
    {
        $this->as($this->alice);
        $ids = [
            'aliceBstA' => $this->dsUpload(['title' => 'BST slides'], 'a1'),
            'alicePrivate' => $this->dsUpload(['title' => 'My notes', 'visibility' => 'private', 'material_type' => 'lecture_notes'], 'a2'),
        ];
        $this->as($this->bob);
        $ids['bobHeapsB'] = $this->dsUpload(['title' => 'Heaps handout', 'section_id' => $this->dsB->id, 'topic' => 'Heaps', 'material_type' => 'handout'], 'b1');
        $ids['bobAlgo'] = $this->upload(['title' => 'Greedy guide', 'course_id' => $this->algorithms->id, 'material_type' => 'study_guide'], 'b2')->json('data.id');
        $ids['bobPrivate'] = $this->upload(['title' => 'Secret 100% notes', 'visibility' => 'private'], 'b3')->json('data.id');

        return $ids;
    }

    private function listIds(string $query): array
    {
        return array_column($this->getJson('/api/documents'.$query)->assertOk()->json('data'), 'id');
    }

    public function test_default_listing_is_still_my_own_materials_shared_or_private(): void
    {
        $ids = $this->seedMaterials();

        $this->assertEqualsCanonicalizing([$ids['bobHeapsB'], $ids['bobAlgo'], $ids['bobPrivate']], $this->as($this->bob)->listIds(''));
        $this->assertEqualsCanonicalizing([$ids['aliceBstA'], $ids['alicePrivate']], $this->as($this->alice)->listIds('?scope=mine'));
    }

    public function test_shared_listing_shows_every_shared_material_but_no_private_one(): void
    {
        $ids = $this->seedMaterials();

        $shared = $this->as($this->alice)->listIds('?scope=shared');

        $this->assertEqualsCanonicalizing([$ids['aliceBstA'], $ids['bobHeapsB'], $ids['bobAlgo']], $shared);
        $this->assertNotContains($ids['bobPrivate'], $shared);
        $this->assertNotContains($ids['alicePrivate'], $shared);
    }

    public function test_filters_by_course_section_teacher_type_and_search(): void
    {
        $ids = $this->seedMaterials();
        $this->as($this->alice);

        $this->assertEqualsCanonicalizing([$ids['aliceBstA'], $ids['bobHeapsB']], $this->listIds("?scope=shared&course_id={$this->dataStructures->id}"));
        $this->assertSame([$ids['bobHeapsB']], $this->listIds("?scope=shared&section_id={$this->dsB->id}"));
        $this->assertSame([$ids['aliceBstA']], $this->listIds("?scope=shared&teacher_id={$this->farhana->id}"));
        $this->assertSame([$ids['bobAlgo']], $this->listIds('?scope=shared&material_type=study_guide'));
        $this->assertSame([$ids['bobHeapsB']], $this->listIds('?scope=shared&search=heaps'));        // topic, any case
        $this->assertSame([$ids['aliceBstA']], $this->listIds('?scope=shared&search=BST'));          // title
        $this->assertSame([], $this->listIds('?scope=shared&search=Secret'));                        // private: never
        // % and _ are literal characters, not wildcards: only Bob's "Secret 100% notes" contains a %.
        $this->assertSame([$ids['bobPrivate']], $this->as($this->bob)->listIds('?scope=mine&search=%25'));
        $this->assertSame([], $this->listIds('?scope=mine&search=_'));
        $this->as($this->alice);
        $this->assertSame([$ids['alicePrivate']], $this->listIds('?scope=mine&material_type=lecture_notes'));
        $this->assertSame([], $this->listIds("?scope=shared&course_id={$this->algorithms->id}&material_type=slides"));
    }

    public function test_listing_rejects_bad_filters_and_keeps_them_in_page_links(): void
    {
        $this->as($this->alice)->getJson('/api/documents?scope=everyone')->assertUnprocessable()->assertJsonValidationErrors('scope');
        $this->getJson('/api/documents?material_type=exam')->assertUnprocessable()->assertJsonValidationErrors('material_type');
        $this->getJson('/api/documents?course_id=abc')->assertUnprocessable()->assertJsonValidationErrors('course_id');

        Document::factory()->shared()->count(21)->create(['course_id' => $this->dataStructures->id]);
        $response = $this->getJson("/api/documents?scope=shared&course_id={$this->dataStructures->id}")->assertOk();
        $this->assertCount(20, $response->json('data'));
        $this->assertStringContainsString("course_id={$this->dataStructures->id}", $response->json('links.next'));
        $this->assertStringContainsString('scope=shared', $response->json('links.next'));
    }

    public function test_responses_never_expose_uploader_email_ids_hashes_or_paths(): void
    {
        $this->seedMaterials();

        $this->assertNoPrivateFields($this->as($this->alice)->getJson('/api/documents?scope=shared')->getContent());
    }

    private function assertNoPrivateFields(string $json): void
    {
        foreach (User::pluck('email') as $email) {
            $this->assertStringNotContainsString($email, $json);
        }
        foreach (['user_id', 'stored_path', 'sha256', 'ai_document_id', 'email'] as $field) {
            $this->assertStringNotContainsString($field, $json);
        }
        foreach (Document::pluck('ai_document_id') as $uuid) {
            $this->assertStringNotContainsString($uuid, $json);
        }
    }

    // --- account deletion -----------------------------------------------------------------------

    public function test_deleting_an_account_keeps_shared_materials_anonymously_and_deletes_private_ones(): void
    {
        $shared = $this->as($this->alice)->dsUpload([], 'shared');
        $private = $this->dsUpload(['visibility' => 'private'], 'private');
        $sharedDoc = Document::find($shared);
        $privateDoc = Document::find($private);

        $this->alice->delete();

        $this->assertDatabaseHas('documents', ['id' => $shared, 'user_id' => null, 'visibility' => 'shared']);
        $this->assertDatabaseMissing('documents', ['id' => $private]);
        Storage::disk(DocumentStorage::DISK)->assertExists($sharedDoc->stored_path);
        Storage::disk(DocumentStorage::DISK)->assertMissing($privateDoc->stored_path);
        Queue::assertPushed(DeleteDocumentIndex::class, fn ($job) => $job->aiDocumentId === $privateDoc->ai_document_id);
        Queue::assertNotPushed(DeleteDocumentIndex::class, fn ($job) => $job->aiDocumentId === $sharedDoc->ai_document_id);

        // Others still find and download it, without an uploader; nobody can delete it now.
        $this->as($this->bob)->getJson("/api/documents/{$shared}")->assertOk()
            ->assertJson(['data' => ['uploader' => null, 'is_owner' => false]]);
        $this->get("/api/documents/{$shared}/file")->assertOk();
        $this->assertContains($shared, $this->listIds('?scope=shared'));
        $this->deleteJson("/api/documents/{$shared}")->assertForbidden();
    }

    public function test_a_rolled_back_account_deletion_keeps_everything(): void
    {
        $shared = $this->as($this->alice)->dsUpload([], 'shared');
        $private = $this->dsUpload(['visibility' => 'private'], 'private');

        try {
            DB::transaction(function () {
                $this->alice->delete();
                throw new RuntimeException('rollback');
            });
        } catch (RuntimeException) {
        }

        $this->assertDatabaseHas('documents', ['id' => $shared, 'user_id' => $this->alice->id]);
        $this->assertDatabaseHas('documents', ['id' => $private, 'user_id' => $this->alice->id]);
        $this->assertCount(2, Storage::disk(DocumentStorage::DISK)->allFiles());
        Queue::assertNotPushed(DeleteDocumentIndex::class);
    }

    // --- backward compatibility and questions ----------------------------------------------------

    public function test_documents_from_before_10a_stay_private_and_work_as_before(): void
    {
        $old = Document::factory()->ready()->create(['user_id' => $this->alice->id]);  // no metadata, private

        $this->as($this->alice)->getJson("/api/documents/{$old->id}")->assertOk()->assertJson(['data' => [
            'visibility' => 'private', 'course' => null, 'section' => null, 'teacher' => null, 'topic' => null, 'material_type' => null,
            'uploader' => ['name' => 'Alice Akter'], 'is_owner' => true, 'status' => 'ready',
        ]]);
        $this->assertSame([$old->id], $this->listIds(''));
        $this->as($this->bob)->getJson("/api/documents/{$old->id}")->assertNotFound();
    }

    public function test_questions_may_use_shared_materials_but_never_someone_elses_private_ones(): void
    {
        $theirsShared = Document::factory()->ready()->shared()->create(['user_id' => $this->bob->id]);
        $theirsPrivate = Document::factory()->ready()->create(['user_id' => $this->bob->id]);

        $this->as($this->alice)->postJson('/api/questions', ['document_ids' => [$theirsShared->id], 'question' => 'Why?'])
            ->assertStatus(202);  // 10b: shared materials can be asked about
        $this->postJson('/api/questions', ['document_ids' => [$theirsPrivate->id], 'question' => 'Why?'])->assertNotFound();
    }
}
