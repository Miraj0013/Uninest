<?php

namespace Tests\Feature;

use App\Enums\QuestionStatus;
use App\Jobs\AskQuestion;
use App\Models\Document;
use App\Models\Question;
use App\Models\User;
use Illuminate\Database\QueryException;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\Client\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use PHPUnit\Framework\Attributes\DataProvider;
use RuntimeException;
use Tests\Feature\Concerns\BuildsAskReplies;
use Tests\TestCase;

/** The AskQuestion job with a faked AI service. handle() is called directly; nothing leaves this process. */
class AskQuestionJobTest extends TestCase
{
    use BuildsAskReplies, RefreshDatabase;

    private User $user;

    private Document $bio;

    private Document $chem;

    protected function setUp(): void
    {
        parent::setUp();
        $this->user = User::factory()->create();
        $this->bio = Document::factory()->ready()->create(['user_id' => $this->user->id, 'original_name' => 'bio.pdf']);
        $this->chem = Document::factory()->ready()->create(['user_id' => $this->user->id, 'original_name' => 'chem.pdf']);
    }

    private function question(array $documents = null, array $attributes = []): Question
    {
        $question = $this->user->questions()->create(['question' => 'What does mitosis produce?', 'status' => QuestionStatus::Queued, ...$attributes]);
        foreach (array_values($documents ?? [$this->bio, $this->chem]) as $i => $document) {
            $question->questionDocuments()->create(['document_id' => $document->id, 'position' => $i]);
        }

        return $question;
    }

    private function runJob(Question $question): void
    {
        app()->call([new AskQuestion($question->id), 'handle']);
    }

    private function answerFor(): array
    {
        $s1 = $this->passage($this->bio, 1, 'S1', page: 3);
        $s2 = $this->passage($this->chem, 2, 'S2', page: 1, score: 0.4);

        return $this->answerReply([$s1, $s2, $this->passage($this->chem, 3, null, page: 2, score: 0.1)], [$s1]);
    }

    public function test_answer_is_stored_with_sources_and_citations(): void
    {
        $question = $this->question(attributes: ['top_k' => 3]);
        Http::fake(['127.0.0.1:8011/rag/ask' => Http::response($this->answerFor())]);

        $this->runJob($question);

        $question->refresh();
        $this->assertSame(QuestionStatus::Answered, $question->status);
        $this->assertSame('Mitosis produces two identical cells [S1].', $question->answer);
        $this->assertSame(['S1'], $question->cited_labels);
        $this->assertSame(1.5, $question->llm_seconds);
        $this->assertNotNull($question->answered_at);
        $this->assertSame([[$this->bio->id, 'S1', 3], [$this->chem->id, 'S2', 1], [$this->chem->id, null, 2]],
            $question->sources->map(fn ($s) => [$s->document_id, $s->label, $s->page_number])->all());
        Http::assertSent(fn (Request $request) => $request->url() === 'http://127.0.0.1:8011/rag/ask'
            && $request['document_ids'] === [$this->bio->ai_document_id, $this->chem->ai_document_id]
            && $request['question'] === 'What does mitosis produce?' && $request['top_k'] === 3);
    }

    public function test_only_uuids_are_sent_never_database_ids(): void
    {
        Http::fake(['*' => Http::response($this->answerFor())]);

        $this->runJob($this->question());

        Http::assertSent(fn (Request $request) => ! in_array($this->bio->id, $request['document_ids'], true)
            && ! array_key_exists('top_k', $request->data()));
    }

    public function test_refusal_is_stored_as_refused(): void
    {
        $question = $this->question();
        Http::fake(['*' => Http::response($this->refusalReply([$this->passage($this->bio, 1, null, score: 0.1)]))]);

        $this->runJob($question);

        $question->refresh();
        $this->assertSame([QuestionStatus::Refused, 'no_relevant_sources', []], [$question->status, $question->refusal_reason, $question->cited_labels]);
        $this->assertCount(1, $question->sources);
    }

    public function test_raw_model_text_and_chunk_ids_are_never_stored(): void
    {
        Http::fake(['*' => Http::response($this->answerFor())]);
        $this->runJob($this->question());

        $dump = json_encode([DB::table('questions')->get(), DB::table('question_sources')->get(), DB::table('question_documents')->get()]);
        $this->assertStringNotContainsString('RAW-MODEL-TEXT', $dump);
        $this->assertStringNotContainsString($this->bio->ai_document_id, $dump);
        $this->assertStringNotContainsString('#p3-c0', $dump);
    }

    // --- AI errors -----------------------------------------------------------------------

    /** @return array<string, array{0: mixed, 1: string}> */
    public static function aiFailures(): array
    {
        return [
            'not indexed (404)' => [['document_not_indexed', 404], 'document_not_indexed'],
            'llm unavailable (503)' => [['llm_unavailable', 503], 'llm_unavailable'],
            'llm timeout (504)' => [['llm_timeout', 504], 'llm_timeout'],
            'llm bad response (502)' => [['llm_bad_response', 502], 'llm_bad_response'],
            'corrupt index (500)' => [['corrupt_index', 500], 'index_problem'],
            'search failed (500)' => [['search_failed', 500], 'index_problem'],
            'llm config (500)' => [['llm_config_error', 500], 'ai_error'],
            'invalid question (422)' => [['invalid_question', 422], 'invalid_question'],
            'invalid request (422)' => [['invalid_request', 422], 'ai_bad_request'],
            'invalid id (422)' => [['invalid_document_id', 422], 'ai_bad_request'],
            'connection refused' => ['refused', 'ai_unavailable'],
            'laravel timeout' => ['timeout', 'ai_timeout'],
            'redirect' => ['redirect', 'ai_bad_response'],
            'not json' => ['html', 'ai_bad_response'],
            'inconsistent answer' => ['inconsistent', 'ai_bad_response'],
        ];
    }

    #[DataProvider('aiFailures')]
    public function test_ai_failures_mark_the_question_failed_with_a_laravel_message(mixed $failure, string $code): void
    {
        $question = $this->question();
        Http::fake(['*' => match (true) {
            is_array($failure) => Http::response($this->aiError($failure[0], $failure[1],
                "Document '{$this->bio->ai_document_id}' has not been indexed."), $failure[1]),
            $failure === 'refused' => Http::failedConnection('Connection refused'),
            $failure === 'timeout' => Http::failedConnection('cURL error 28: Operation timed out'),
            $failure === 'redirect' => Http::response('', 307, ['Location' => 'http://example.com/']),
            $failure === 'html' => Http::response('<html>oops</html>', 200),
            $failure === 'inconsistent' => Http::response(['refused' => true] + $this->answerFor()),
        }]);

        $this->runJob($question);

        $question->refresh();
        $this->assertSame([QuestionStatus::Failed, $code], [$question->status, $question->error_code]);
        $this->assertNotEmpty($question->error_message);
        $this->assertStringNotContainsString($this->bio->ai_document_id, $question->error_message);  // AI messages never forwarded
        $this->assertNull($question->answer);
        $this->assertCount(0, $question->sources);
    }

    public function test_non_local_ai_url_sends_nothing(): void
    {
        config(['services.uninest_ai.url' => 'http://api.example.com']);
        $question = $this->question();
        Http::fake();

        $this->runJob($question);

        Http::assertNothingSent();
        $this->assertSame('ai_config_error', $question->refresh()->error_code);
    }

    // --- claiming and pre-checks ---------------------------------------------------------

    public function test_a_question_already_claimed_by_another_worker_is_left_alone(): void
    {
        $question = $this->question(attributes: ['status' => QuestionStatus::Answering]);
        Http::fake();

        $this->runJob($question);

        Http::assertNothingSent();
        $this->assertSame(QuestionStatus::Answering, $question->refresh()->status);
    }

    public function test_a_deleted_question_sends_nothing(): void
    {
        $question = $this->question();
        $question->delete();
        Http::fake();

        $this->runJob($question);

        Http::assertNothingSent();
    }

    public function test_a_document_deleted_before_the_job_runs_sends_nothing(): void
    {
        $question = $this->question();
        $this->chem->delete();  // question_documents.document_id becomes NULL
        Http::fake();

        $this->runJob($question);

        Http::assertNothingSent();
        $this->assertSame([QuestionStatus::Failed, 'document_deleted'], [$question->refresh()->status, $question->error_code]);
    }

    public function test_a_document_that_is_not_ready_sends_nothing(): void
    {
        $question = $this->question();
        $this->chem->update(['status' => 'failed']);
        Http::fake();

        $this->runJob($question);

        Http::assertNothingSent();
        $this->assertSame('document_unavailable', $question->refresh()->error_code);
    }

    public function test_a_document_now_owned_by_someone_else_sends_nothing(): void
    {
        $question = $this->question();
        DB::table('documents')->where('id', $this->chem->id)->update(['user_id' => User::factory()->create()->id]);
        Http::fake();

        $this->runJob($question);

        Http::assertNothingSent();
        $this->assertSame('document_deleted', $question->refresh()->error_code);
    }

    public function test_a_ready_document_being_reindexed_can_still_answer(): void
    {
        $this->bio->update(['reindex_state' => 'indexing']);
        $question = $this->question();
        Http::fake(['*' => Http::response($this->answerFor())]);

        $this->runJob($question);

        $this->assertSame(QuestionStatus::Answered, $question->refresh()->status);
    }

    // --- deletion while answering (the AI call is in flight) --------------------------------

    public function test_cited_document_deleted_while_answering_discards_the_whole_answer(): void
    {
        $question = $this->question();
        Http::fake(function () {
            $this->bio->delete();

            return Http::response($this->answerFor());
        });

        $this->runJob($question);

        $question->refresh();
        $this->assertSame([QuestionStatus::Failed, 'document_deleted', null], [$question->status, $question->error_code, $question->answer]);
        $this->assertSame(0, DB::table('question_sources')->count());
    }

    public function test_uncited_selected_document_deleted_while_answering_also_discards_it(): void
    {
        $question = $this->question();
        Http::fake(function () {
            $this->chem->delete();  // only S2 / uncited passages come from chem

            return Http::response($this->answerFor());
        });

        $this->runJob($question);

        $this->assertSame([QuestionStatus::Failed, 'document_deleted'], [$question->refresh()->status, $question->error_code]);
        $this->assertSame(0, DB::table('question_sources')->count());
    }

    public function test_document_changing_owner_while_answering_discards_it(): void
    {
        $question = $this->question();
        Http::fake(function () {
            DB::table('documents')->where('id', $this->bio->id)->update(['user_id' => User::factory()->create()->id]);

            return Http::response($this->answerFor());
        });

        $this->runJob($question);

        $this->assertSame('document_deleted', $question->refresh()->error_code);
        $this->assertSame(0, DB::table('question_sources')->count());
    }

    public function test_question_deleted_while_answering_leaves_nothing(): void
    {
        $question = $this->question();
        Http::fake(function () use ($question) {
            $question->delete();

            return Http::response($this->answerFor());
        });

        $this->runJob($question);

        $this->assertSame([0, 0, 0], [DB::table('questions')->count(), DB::table('question_sources')->count(), DB::table('question_documents')->count()]);
    }

    public function test_failed_hook_running_first_wins_over_a_late_answer(): void
    {
        $question = $this->question();
        Http::fake(function () use ($question) {
            (new AskQuestion($question->id))->failed(new RuntimeException('worker timeout'));  // another process gave up

            return Http::response($this->answerFor());
        });

        $this->runJob($question);

        $question->refresh();
        $this->assertSame([QuestionStatus::Failed, 'answer_failed', null], [$question->status, $question->error_code, $question->answer]);
        $this->assertSame(0, DB::table('question_sources')->count());
    }

    public function test_document_deleted_after_the_answer_was_saved_is_redacted_by_the_database(): void
    {
        $question = $this->question();
        Http::fake(['*' => Http::response($this->answerFor())]);
        $this->runJob($question);

        $this->bio->delete();

        $question->refresh();
        $this->assertSame(QuestionStatus::Answered, $question->status);  // history kept
        $this->assertSame('Mitosis produces two identical cells [S1].', $question->answer);
        $this->assertSame([$this->chem->id, $this->chem->id], $question->sources->pluck('document_id')->all());  // bio passages gone
        $this->assertSame([null, $this->chem->id], $question->questionDocuments->pluck('document_id')->all());  // marked deleted
    }

    public function test_the_database_refuses_a_passage_of_a_deleted_document(): void
    {
        $question = $this->question();
        $id = $this->bio->id;
        $this->bio->delete();

        $this->expectException(QueryException::class);
        DB::table('question_sources')->insert(['question_id' => $question->id, 'document_id' => $id, 'label' => 'S1',
            'rank' => 1, 'score' => 0.9, 'page_number' => 1, 'chunk_index' => 0, 'text' => 'x', 'above_min_score' => true]);
    }

    // --- failed() and settings ---------------------------------------------------------------

    public function test_failed_hook_marks_a_pending_question_failed_but_never_an_answered_one(): void
    {
        $pending = $this->question(attributes: ['status' => QuestionStatus::Answering]);
        $answered = $this->question(attributes: ['status' => QuestionStatus::Answered, 'answer' => 'kept']);

        (new AskQuestion($pending->id))->failed(new RuntimeException('killed'));
        (new AskQuestion($answered->id))->failed(new RuntimeException('killed'));

        $this->assertSame('answer_failed', $pending->refresh()->error_code);
        $this->assertSame([QuestionStatus::Answered, 'kept'], [$answered->refresh()->status, $answered->answer]);
    }

    public function test_job_settings_and_timeout_order(): void
    {
        $job = new AskQuestion(1);

        $this->assertSame([1, 330, true, 'questions'], [$job->tries, $job->timeout, $job->failOnTimeout, $job->queue]);
        $this->assertLessThan($job->timeout, config('services.uninest_ai.ask_timeout'));
        $this->assertLessThan(config('queue.connections.database.retry_after'), $job->timeout);
        $this->assertStringNotContainsString('App\\Models', serialize($job));
    }
}
