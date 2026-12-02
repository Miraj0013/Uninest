<?php

namespace Tests\Feature;

use App\Enums\QuestionStatus;
use App\Jobs\AskQuestion;
use App\Models\Document;
use App\Models\Question;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Queue;
use Laravel\Sanctum\Sanctum;
use PHPUnit\Framework\Attributes\DataProvider;
use Tests\Feature\Concerns\BuildsAskReplies;
use Tests\TestCase;

/** /api/questions: ownership, validation, limits, redaction, and what responses may contain. */
class QuestionApiTest extends TestCase
{
    use BuildsAskReplies, RefreshDatabase;

    private User $user;

    private Document $bio;

    private Document $chem;

    protected function setUp(): void
    {
        parent::setUp();
        $this->user = User::factory()->create();
        $this->bio = Document::factory()->ready()->create(['user_id' => $this->user->id, 'original_name' => 'bio.pdf', 'title' => 'Biology']);
        $this->chem = Document::factory()->ready()->create(['user_id' => $this->user->id, 'original_name' => 'chem.pdf']);
        Sanctum::actingAs($this->user);
    }

    private function ask(array $ids = null, string $question = 'What does mitosis produce?', array $extra = [])
    {
        return $this->postJson('/api/questions', ['document_ids' => $ids ?? [$this->bio->id, $this->chem->id], 'question' => $question, ...$extra]);
    }

    private function fakeAnswer(): void
    {
        $s1 = $this->passage($this->bio, 1, 'S1', page: 3);
        $s2 = $this->passage($this->chem, 2, 'S2', page: 1, score: 0.4);
        Http::fake(['127.0.0.1:8011/rag/ask' => Http::response($this->answerReply([$s1, $s2], [$s1]))]);
    }

    /** No AI document UUID, chunk ID, raw model text or internal field may appear. */
    private function assertNothingInternal(string $json): void
    {
        foreach (Document::withoutGlobalScopes()->pluck('ai_document_id') as $uuid) {
            $this->assertStringNotContainsString($uuid, $json);
        }
        foreach (['ai_document_id', 'chunk_id', 'raw_llm_text', 'RAW-MODEL-TEXT', '#p', 'stored_path', 'sha256', 'prompt_tokens'] as $secret) {
            $this->assertStringNotContainsString($secret, $json);
        }
    }

    // --- asking --------------------------------------------------------------------------

    public function test_history_can_be_filtered_to_one_material(): void
    {
        Queue::fake();
        $both = $this->ask()->json('data.id');
        $chemOnly = $this->ask([$this->chem->id], 'What is a covalent bond?')->json('data.id');

        $this->getJson('/api/questions?document_id='.$this->bio->id)->assertOk()->assertJsonCount(1, 'data')->assertJsonPath('data.0.id', $both);
        $this->assertSame([$chemOnly, $both], array_column($this->getJson('/api/questions?document_id='.$this->chem->id)->json('data'), 'id'));
        $this->getJson('/api/questions?document_id=abc')->assertStatus(422);
    }

    public function test_ask_queues_one_job_and_answers_202(): void
    {
        Queue::fake();

        $response = $this->ask(extra: ['top_k' => 4])->assertStatus(202)->assertJson(['data' => [
            'status' => 'queued', 'question' => 'What does mitosis produce?', 'top_k' => 4, 'answer' => null,
            'documents' => [['document_id' => $this->bio->id, 'title' => 'Biology', 'deleted' => false], ['document_id' => $this->chem->id]],
        ]]);

        $id = $response->json('data.id');
        Queue::assertPushedOn('questions', AskQuestion::class, fn ($job) => $job->questionId === $id);
        $this->assertNothingInternal($response->getContent());
    }

    public function test_with_a_running_queue_the_answer_comes_back_with_citations_and_pages(): void
    {
        $this->fakeAnswer();  // QUEUE_CONNECTION=sync in tests: the job runs inside the request

        $id = $this->ask()->assertStatus(202)->json('data.id');

        $response = $this->getJson("/api/questions/{$id}")->assertOk()->assertJson(['data' => [
            'status' => 'answered', 'refused' => false, 'answer' => 'Mitosis produces two identical cells [S1].',
            'citations' => [['label' => 'S1', 'source_deleted' => false, 'document_id' => $this->bio->id,
                'original_name' => 'bio.pdf', 'title' => 'Biology', 'page_number' => 3, 'chunk_index' => 0]],
            'sources' => [['label' => 'S1', 'rank' => 1, 'document_id' => $this->bio->id, 'page_number' => 3],
                ['label' => 'S2', 'rank' => 2, 'document_id' => $this->chem->id, 'page_number' => 1]],
            'support_verified' => false, 'sources_redacted' => false, 'error_code' => null,
        ]]);
        $this->assertStringStartsWith('Citations are checked as source references only', $response->json('data.citation_note'));
        $this->assertNothingInternal($response->getContent());
    }

    public function test_refusals_and_failures_are_normal_question_states(): void
    {
        Http::fake(['*' => Http::sequence()
            ->push($this->refusalReply([$this->passage($this->bio, 1, null, score: 0.1)]))
            ->push($this->aiError('llm_unavailable', 503, "busy with {$this->bio->ai_document_id}"), 503)]);

        $refused = $this->ask()->json('data.id');
        $failed = $this->ask()->json('data.id');

        $this->getJson("/api/questions/{$refused}")->assertJson(['data' => [
            'status' => 'refused', 'refused' => true, 'refusal_reason' => 'no_relevant_sources', 'citations' => []]]);
        $response = $this->getJson("/api/questions/{$failed}")->assertJson(['data' => [
            'status' => 'failed', 'error_code' => 'llm_unavailable', 'answer' => null]]);
        $this->assertNothingInternal($response->getContent());
        $this->assertNothingInternal($this->getJson('/api/questions')->getContent());
    }

    // --- ownership -------------------------------------------------------------------------

    public function test_another_users_mixed_or_unknown_documents_are_an_identical_404_and_nothing_is_sent(): void
    {
        Queue::fake();
        Http::fake();
        $foreign = Document::factory()->ready()->create();

        $bodies = [];
        foreach ([[$foreign->id], [$this->bio->id, $foreign->id], [999999]] as $ids) {
            $bodies[] = $this->ask($ids)->assertNotFound()->getContent();
        }

        $this->assertSame([json_encode(['message' => 'Not found.'])], array_values(array_unique($bodies)));
        $this->assertDatabaseCount('questions', 0);
        Queue::assertNothingPushed();
        Http::assertNothingSent();
    }

    public function test_documents_that_are_not_ready_are_409_with_your_own_ids_only(): void
    {
        Queue::fake();
        $this->chem->update(['status' => 'indexing']);

        $this->ask()->assertStatus(409)->assertExactJson([
            'message' => 'Some documents are not ready yet.', 'not_ready_document_ids' => [$this->chem->id]]);
        $this->assertDatabaseCount('questions', 0);
    }

    public function test_a_ready_document_being_reindexed_can_be_asked(): void
    {
        Queue::fake();
        $this->bio->update(['reindex_state' => 'queued']);

        $this->ask()->assertStatus(202);
    }

    public function test_other_users_questions_are_invisible_and_undeletable(): void
    {
        $theirs = Question::factory()->create();

        $this->getJson("/api/questions/{$theirs->id}")->assertNotFound()->assertExactJson(['message' => 'Not found.']);
        $this->deleteJson("/api/questions/{$theirs->id}")->assertNotFound();
        $this->assertSame([], $this->getJson('/api/questions')->json('data'));
        $this->assertDatabaseHas('questions', ['id' => $theirs->id]);
    }

    public function test_every_question_route_requires_login(): void
    {
        $this->app['auth']->forgetGuards();
        $question = Question::factory()->create();

        $this->postJson('/api/questions', [])->assertUnauthorized();
        $this->getJson('/api/questions')->assertUnauthorized();
        $this->getJson("/api/questions/{$question->id}")->assertUnauthorized();
        $this->deleteJson("/api/questions/{$question->id}")->assertUnauthorized();
    }

    // --- validation ---------------------------------------------------------------------------

    /** @return array<string, array{0: array, 1: string}> */
    public static function invalidRequests(): array
    {
        return [
            'no documents' => [['document_ids' => []], 'document_ids'],
            'not a list' => [['document_ids' => 'abc'], 'document_ids'],
            'too many documents' => [['document_ids' => range(1, 21)], 'document_ids'],
            'duplicate ids' => [['document_ids' => [5, 5]], 'document_ids.0'],
            'non-integer id' => [['document_ids' => ['abc']], 'document_ids.0'],
            'uuid as id' => [['document_ids' => ['0f8b2f7e-1d2c-4c5e-9a0b-6d7e8f9a0b1c']], 'document_ids.0'],
            'empty question' => [['question' => '   '], 'question'],
            'question too long' => [['question' => str_repeat('x', 1001)], 'question'],
            'top_k too big' => [['top_k' => 11], 'top_k'],
            'top_k zero' => [['top_k' => 0], 'top_k'],
        ];
    }

    #[DataProvider('invalidRequests')]
    public function test_invalid_requests_are_422(array $override, string $field): void
    {
        Queue::fake();

        $this->postJson('/api/questions', array_merge(['document_ids' => [$this->bio->id], 'question' => 'Why?'], $override))
            ->assertUnprocessable()->assertJsonValidationErrors($field);
        $this->assertDatabaseCount('questions', 0);
    }

    // --- limits ----------------------------------------------------------------------------------

    public function test_at_most_two_pending_questions_per_user(): void
    {
        Queue::fake();

        $this->ask()->assertStatus(202);
        $this->ask()->assertStatus(202);
        $this->ask()->assertStatus(409)->assertExactJson(['message' => 'You already have 2 questions waiting. Please wait for an answer.']);

        $this->assertSame(2, Question::count());
    }

    public function test_answered_failed_and_other_users_questions_do_not_count_as_pending(): void
    {
        Queue::fake();
        foreach ([QuestionStatus::Answered, QuestionStatus::Refused, QuestionStatus::Failed] as $status) {
            Question::factory()->create(['user_id' => $this->user->id, 'status' => $status]);
        }
        Question::factory()->count(2)->create(['status' => QuestionStatus::Queued]);  // someone else's

        $this->ask()->assertStatus(202);
        $this->ask()->assertStatus(202);
    }

    public function test_a_finished_question_frees_a_pending_slot(): void
    {
        Queue::fake();
        $first = $this->ask()->json('data.id');
        $this->ask()->assertStatus(202);
        $this->ask()->assertStatus(409);

        Question::whereKey($first)->update(['status' => 'answered']);

        $this->ask()->assertStatus(202);
    }

    public function test_the_pending_check_waits_for_the_per_user_lock(): void
    {
        Queue::fake();
        config(['uninest.pending_lock_wait_seconds' => 0]);
        $held = Cache::lock('questions:pending:user:'.$this->user->id, 10);
        $this->assertTrue($held->get());  // another request is between "count" and "insert"

        try {
            $this->ask()->assertStatus(503)->assertExactJson(['message' => 'Busy, please try again.']);
        } finally {
            $held->release();
        }

        $this->assertDatabaseCount('questions', 0);
        $this->ask()->assertStatus(202);  // free again
    }

    public function test_another_users_lock_does_not_block_you(): void
    {
        Queue::fake();
        config(['uninest.pending_lock_wait_seconds' => 0]);
        $held = Cache::lock('questions:pending:user:'.($this->user->id + 1000), 10);
        $held->get();

        try {
            $this->ask()->assertStatus(202);
        } finally {
            $held->release();
        }
    }

    public function test_queue_failure_marks_the_question_failed_and_frees_the_slot(): void
    {
        config(['queue.default' => 'does-not-exist']);

        $this->ask()->assertStatus(503)->assertExactJson(['message' => 'The question could not be queued. Please try again.']);
        $this->assertSame(['failed', 'queue_unavailable'], [Question::sole()->status->value, Question::sole()->error_code]);

        config(['queue.default' => 'sync']);
        Queue::fake();
        $this->ask()->assertStatus(202);
        $this->ask()->assertStatus(202);  // the failed one doesn't count
    }

    public function test_asking_is_rate_limited_per_user(): void
    {
        Queue::fake();
        config(['uninest.questions_per_minute' => 3, 'uninest.max_pending_questions' => 100]);

        foreach (range(1, 3) as $i) {
            $this->ask()->assertStatus(202);
        }
        $this->ask()->assertStatus(429);
    }

    // --- history and deletion ---------------------------------------------------------------------

    public function test_deleting_a_document_redacts_its_passages_but_keeps_the_question(): void
    {
        $this->fakeAnswer();
        $id = $this->ask()->json('data.id');

        $this->deleteJson("/api/documents/{$this->bio->id}")->assertNoContent();

        $response = $this->getJson("/api/questions/{$id}")->assertOk()->assertJson(['data' => [
            'status' => 'answered',
            'answer' => 'Mitosis produces two identical cells [S1].',
            'documents' => [['document_id' => null, 'title' => null, 'original_name' => null, 'deleted' => true],
                ['document_id' => $this->chem->id, 'deleted' => false]],
            'citations' => [['label' => 'S1', 'source_deleted' => true]],
            'sources_redacted' => true,
        ]]);
        $this->assertSame([$this->chem->id], array_column($response->json('data.sources'), 'document_id'));
        $this->assertArrayNotHasKey('page_number', $response->json('data.citations.0'));
        $this->assertStringNotContainsString('bio.pdf', $response->getContent());
        $this->assertStringNotContainsString('Biology', $response->getContent());
        $this->assertNothingInternal($response->getContent());
    }

    public function test_deleting_a_question_removes_it_completely(): void
    {
        $this->fakeAnswer();
        $id = $this->ask()->json('data.id');

        $this->deleteJson("/api/questions/{$id}")->assertNoContent();

        $this->getJson("/api/questions/{$id}")->assertNotFound();
        $this->assertSame([0, 0, 0], [DB::table('questions')->count(), DB::table('question_documents')->count(), DB::table('question_sources')->count()]);
        $this->assertDatabaseHas('documents', ['id' => $this->bio->id]);  // documents untouched
    }

    public function test_deleting_the_user_removes_all_their_questions(): void
    {
        $this->fakeAnswer();
        $this->ask();
        $other = Question::factory()->create();

        $this->user->delete();

        $this->assertSame([$other->id], Question::pluck('id')->all());
        $this->assertSame(0, DB::table('question_sources')->count());
    }

    public function test_history_lists_only_your_questions_newest_first(): void
    {
        Queue::fake();
        $first = $this->ask(question: 'First?')->json('data.id');
        $this->travel(1)->seconds();
        $second = $this->ask(question: 'Second?')->json('data.id');
        Question::factory()->create();

        $this->assertSame([$second, $first], array_column($this->getJson('/api/questions')->assertOk()->json('data'), 'id'));
    }
    public function test_questions_are_unavailable_when_ai_is_disabled(): void
    {
        config(['uninest.ai_enabled' => false]);
        Queue::fake();
        Http::fake();

        $this->ask()
            ->assertStatus(503)
            ->assertJson([
                'message' => 'The AI assistant is temporarily unavailable.',
            ]);

        $this->assertDatabaseCount('questions', 0);
        Queue::assertNothingPushed();
        Http::assertNothingSent();
    }
}
