<?php

namespace Tests\Feature;

use App\Enums\QuestionStatus;
use App\Jobs\AskQuestion;
use App\Models\Document;
use App\Models\Question;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\Client\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Queue;
use Laravel\Sanctum\Sanctum;
use Tests\Feature\Concerns\BuildsAskReplies;
use Tests\TestCase;

/** Milestone 10b: questions about your own documents and other students' shared ones, never their private ones. */
class QuestionSharingTest extends TestCase
{
    use BuildsAskReplies, RefreshDatabase;

    private User $alice;

    private User $bob;

    private Document $aliceShared;

    private Document $alicePrivate;

    private Document $bobShared;

    private Document $bobPrivate;

    protected function setUp(): void
    {
        parent::setUp();
        $this->alice = User::factory()->create(['name' => 'Alice Akter']);
        $this->bob = User::factory()->create(['name' => 'Bob Barua']);
        $this->aliceShared = Document::factory()->ready()->shared()->create(['user_id' => $this->alice->id, 'title' => 'Alice notes', 'original_name' => 'alice.pdf']);
        $this->alicePrivate = Document::factory()->ready()->create(['user_id' => $this->alice->id, 'title' => 'Alice private', 'original_name' => 'alice-private.pdf']);
        $this->bobShared = Document::factory()->ready()->shared()->create(['user_id' => $this->bob->id, 'title' => 'Bob BST notes', 'original_name' => 'bob-bst.pdf']);
        $this->bobPrivate = Document::factory()->ready()->create(['user_id' => $this->bob->id, 'title' => 'Bob secret plans', 'original_name' => 'bob-secret.pdf']);
        Sanctum::actingAs($this->alice);
    }

    private function ask(array $documents)
    {
        return $this->postJson('/api/questions', ['document_ids' => array_map(fn ($d) => $d instanceof Document ? $d->id : $d, $documents), 'question' => 'What is a BST?']);
    }

    private function runJob(int $questionId): void
    {
        app()->call([new AskQuestion($questionId), 'handle']);
    }

    /** Queue the question without running it, so the test can change things before the job runs. */
    private function queued(array $documents): Question
    {
        Queue::fake();
        $id = $this->ask($documents)->assertStatus(202)->json('data.id');

        return Question::findOrFail($id);
    }

    private function bobAnswer(): array
    {
        $s1 = $this->passage($this->bobShared, 1, 'S1', page: 4, text: 'A BST keeps smaller keys on the left.');

        return $this->answerReply([$s1], [$s1], 'Smaller keys go left [S1].');
    }

    private function assertMentionsNothingOf(Document $document, string $json): void
    {
        foreach ([$document->title, $document->original_name, $document->ai_document_id, 'A BST keeps smaller keys'] as $secret) {
            $this->assertStringNotContainsString($secret, $json);
        }
    }

    // --- who may ask about what -----------------------------------------------------------------

    public function test_own_private_and_own_shared_documents_can_be_asked_about(): void
    {
        Queue::fake();

        $this->ask([$this->alicePrivate, $this->aliceShared])->assertStatus(202);

        Queue::assertPushed(AskQuestion::class, 1);
    }

    public function test_another_students_shared_document_answers_with_sources_pointing_to_it(): void
    {
        Http::fake(['127.0.0.1:8011/rag/ask' => Http::response($this->bobAnswer())]);

        $id = $this->ask([$this->bobShared])->assertStatus(202)->json('data.id');  // sync queue: answered in the request

        $this->getJson("/api/questions/{$id}")->assertOk()->assertJson(['data' => [
            'status' => 'answered',
            'documents' => [['document_id' => $this->bobShared->id, 'title' => 'Bob BST notes', 'original_name' => 'bob-bst.pdf', 'deleted' => false]],
            'citations' => [['label' => 'S1', 'source_deleted' => false, 'document_id' => $this->bobShared->id,
                'title' => 'Bob BST notes', 'original_name' => 'bob-bst.pdf', 'page_number' => 4]],
            'sources' => [['label' => 'S1', 'document_id' => $this->bobShared->id, 'page_number' => 4, 'text' => 'A BST keeps smaller keys on the left.']],
            'sources_redacted' => false,
        ]]);
        Http::assertSent(fn (Request $request) => $request['document_ids'] === [$this->bobShared->ai_document_id]);
        $this->assertDatabaseHas('question_sources', ['question_id' => $id, 'document_id' => $this->bobShared->id]);
    }

    public function test_a_question_can_mix_own_private_and_others_shared_documents(): void
    {
        $mine = $this->passage($this->alicePrivate, 1, 'S1', page: 2);
        $theirs = $this->passage($this->bobShared, 2, 'S2', page: 7, score: 0.5);
        Http::fake(['*' => Http::response($this->answerReply([$mine, $theirs], [$mine, $theirs], 'Both [S1] [S2].'))]);

        $id = $this->ask([$this->alicePrivate, $this->bobShared])->assertStatus(202)->json('data.id');

        $citations = $this->getJson("/api/questions/{$id}")->json('data.citations');
        $this->assertSame([[$this->alicePrivate->id, 2], [$this->bobShared->id, 7]],
            array_map(fn ($c) => [$c['document_id'], $c['page_number']], $citations));
    }

    public function test_someone_elses_private_document_is_refused_exactly_like_a_missing_one(): void
    {
        Queue::fake();
        Http::fake();

        $bodies = [];
        foreach ([[$this->bobPrivate], [$this->aliceShared, $this->bobPrivate], [999999]] as $ids) {
            $bodies[] = $this->ask($ids)->assertNotFound()->getContent();
        }

        $this->assertSame([json_encode(['message' => 'Not found.'])], array_values(array_unique($bodies)));
        $this->assertDatabaseCount('questions', 0);
        Queue::assertNothingPushed();
        Http::assertNothingSent();
    }

    public function test_a_not_ready_shared_document_is_reported_by_id(): void
    {
        Queue::fake();
        $this->bobShared->update(['status' => 'indexing']);

        $this->ask([$this->bobShared])->assertStatus(409)->assertJsonPath('not_ready_document_ids', [$this->bobShared->id]);
    }

    // --- changes after the question was asked -------------------------------------------------------

    public function test_a_document_made_private_before_the_job_runs_is_never_used(): void
    {
        $question = $this->queued([$this->bobShared]);
        $this->bobShared->update(['visibility' => 'private']);
        Http::fake();

        $this->runJob($question->id);

        Http::assertNothingSent();
        $question->refresh();
        $this->assertSame([QuestionStatus::Failed, 'document_deleted'], [$question->status, $question->error_code]);
        $this->assertMentionsNothingOf($this->bobShared, $this->getJson("/api/questions/{$question->id}")->getContent());
    }

    public function test_a_document_made_private_while_answering_discards_the_answer(): void
    {
        $question = $this->queued([$this->bobShared]);
        Http::fake(function () {
            $this->bobShared->update(['visibility' => 'private']);

            return Http::response($this->bobAnswer());
        });

        $this->runJob($question->id);

        $question->refresh();
        $this->assertSame([QuestionStatus::Failed, 'document_deleted', null], [$question->status, $question->error_code, $question->answer]);
        $this->assertSame(0, DB::table('question_sources')->count());
    }

    public function test_a_shared_document_deleted_while_queued_is_never_used(): void
    {
        $question = $this->queued([$this->bobShared]);
        $this->bobShared->delete();
        Http::fake();

        $this->runJob($question->id);

        Http::assertNothingSent();
        $this->assertSame('document_deleted', $question->refresh()->error_code);
    }

    public function test_the_failure_message_is_the_same_for_deleted_and_no_longer_shared(): void
    {
        $madePrivate = $this->queued([$this->bobShared]);
        $other = Document::factory()->ready()->shared()->create(['user_id' => $this->bob->id]);
        Queue::fake();
        $deleted = Question::findOrFail($this->ask([$other])->json('data.id'));
        $this->bobShared->update(['visibility' => 'private']);
        $other->delete();
        Http::fake();

        $this->runJob($madePrivate->id);
        $this->runJob($deleted->id);

        $this->assertSame($madePrivate->refresh()->only(['error_code', 'error_message']), $deleted->refresh()->only(['error_code', 'error_message']));
    }

    // --- history after the answer was saved ----------------------------------------------------------

    public function test_history_hides_a_document_that_is_no_longer_shared_and_shows_it_again_when_shared(): void
    {
        Http::fake(['*' => Http::response($this->bobAnswer())]);
        $id = $this->ask([$this->bobShared])->json('data.id');

        $this->bobShared->update(['visibility' => 'private']);

        $response = $this->getJson("/api/questions/{$id}")->assertOk()->assertJson(['data' => [
            'status' => 'answered',
            'answer' => 'Smaller keys go left [S1].',  // the answer text is kept, as for deleted sources
            'documents' => [['document_id' => null, 'title' => null, 'original_name' => null, 'deleted' => true]],
            'citations' => [['label' => 'S1', 'source_deleted' => true]],
            'sources' => [],
            'sources_redacted' => true,
        ]]);
        $this->assertMentionsNothingOf($this->bobShared, $response->getContent());
        $this->assertMentionsNothingOf($this->bobShared, $this->getJson('/api/questions')->getContent());

        $this->bobShared->update(['visibility' => 'shared']);
        $this->getJson("/api/questions/{$id}")->assertJsonPath('data.sources.0.document_id', $this->bobShared->id);
    }

    public function test_the_uploader_still_sees_their_own_now_private_document_in_their_history(): void
    {
        Sanctum::actingAs($this->bob);
        Http::fake(['*' => Http::response($this->bobAnswer())]);
        $id = $this->ask([$this->bobShared])->json('data.id');

        $this->bobShared->update(['visibility' => 'private']);

        $this->getJson("/api/questions/{$id}")->assertJson(['data' => [
            'documents' => [['document_id' => $this->bobShared->id, 'deleted' => false]],
            'sources_redacted' => false,
        ]]);
    }

    public function test_a_shared_document_of_a_deleted_account_can_still_be_asked_about(): void
    {
        $this->bob->delete();  // keeps bobShared with no uploader, removes bobPrivate
        Http::fake(['*' => Http::response($this->bobAnswer())]);

        $id = $this->ask([$this->bobShared])->assertStatus(202)->json('data.id');

        $this->getJson("/api/questions/{$id}")->assertJsonPath('data.status', 'answered')
            ->assertJsonPath('data.citations.0.document_id', $this->bobShared->id);
        $this->assertDatabaseMissing('documents', ['id' => $this->bobPrivate->id]);
    }
}
