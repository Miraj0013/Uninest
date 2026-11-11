<?php

namespace App\Jobs;

use App\Enums\DocumentStatus;
use App\Enums\QuestionStatus;
use App\Exceptions\AiServiceException;
use App\Models\Document;
use App\Models\Question;
use App\Services\AiServiceClient;
use App\Services\AnswerTranslator;
use Illuminate\Contracts\Queue\ShouldQueue;
use Illuminate\Foundation\Queue\Queueable;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Throwable;

/**
 * Answer one question through the AI service (POST /rag/ask) and store the result.
 *
 * Safety rules:
 * - Claim first: only the worker that changes "queued" to "answering" continues,
 *   so two workers can never answer the same question.
 * - Only documents the question's owner may still use (their own, or shared; 10b) and
 *   that are ready are sent, and only by their AI UUIDs. The answer is translated back with that
 *   same map; anything referring to another document is rejected (AnswerTranslator).
 * - Before saving, one write transaction re-checks that EVERY selected document
 *   still exists, is still usable by the asker (own or shared) and has the same UUID. If any was deleted meanwhile, the
 *   whole answer is discarded, even if that document wasn't cited. A document
 *   deleted after the save is redacted by the foreign keys (see the migration).
 * - No automatic retries (tries = 1): each attempt is real CPU/LLM load. The user asks again.
 *
 * Timeouts: HTTP 300 s (UNINEST_AI_ASK_TIMEOUT) < job 330 s < queue retry_after 400 s.
 */
class AskQuestion implements ShouldQueue
{
    use Queueable;

    public int $tries = 1;

    public int $timeout = 330;

    public bool $failOnTimeout = true;

    /** AI service error code => [stored error_code, message shown to the user]. */
    private const AI_ERRORS = [
        'document_not_indexed' => ['document_not_indexed', 'One of the selected documents is not indexed anymore. Re-index it and ask again.'],
        'llm_unavailable' => ['llm_unavailable', 'The assistant is offline or busy. Please try again shortly.'],
        'llm_timeout' => ['llm_timeout', 'The assistant took too long. Try a shorter question or fewer documents.'],
        'llm_bad_response' => ['llm_bad_response', 'The assistant had a problem answering. Please try again.'],
        'corrupt_index' => ['index_problem', 'A selected document could not be searched. Re-index it and ask again.'],
        'search_failed' => ['index_problem', 'A selected document could not be searched. Re-index it and ask again.'],
        'invalid_question' => ['invalid_question', 'The question was not accepted. Please rephrase it.'],
    ];

    /** Laravel's own AiServiceException codes => message. */
    private const CLIENT_ERRORS = [
        'ai_unavailable' => 'The AI service is not reachable right now. Please try again later.',
        'ai_timeout' => 'The AI service did not answer in time. Please try again.',
        'ai_bad_response' => 'The AI service returned an unexpected answer. Please try again.',
        'ai_config_error' => 'The AI service is not configured correctly.',
    ];

    public function __construct(public int $questionId)
    {
        $this->onQueue('questions');
    }

    public function handle(AnswerTranslator $translator): void
    {
        $claimed = Question::query()->whereKey($this->questionId)
            ->where('status', QuestionStatus::Queued->value)
            ->update(['status' => QuestionStatus::Answering->value, 'answering_started_at' => now()]);
        if ($claimed === 0) {
            return;  // deleted by the user, or already taken by another worker
        }
        $question = Question::with('questionDocuments')->find($this->questionId);
        if ($question === null) {
            return;
        }

        $documentIds = $question->questionDocuments->pluck('document_id')->all();
        if ($documentIds === [] || in_array(null, $documentIds, true)) {
            $this->markFailed('document_deleted', 'A selected document was deleted or is no longer shared. Ask again with your current documents.');

            return;
        }
        // The asker's own documents and shared ones; a document made private since the
        // question was asked counts as gone (same code and message: nothing about it leaks).
        $documents = Document::query()->visibleTo($question->user_id)->whereIn('id', $documentIds)->get()->keyBy('id');
        if ($documents->count() !== count($documentIds)) {
            $this->markFailed('document_deleted', 'A selected document was deleted or is no longer shared. Ask again with your current documents.');

            return;
        }
        if ($documents->contains(fn (Document $d) => $d->status !== DocumentStatus::Ready)) {
            $this->markFailed('document_unavailable', 'A selected document is not ready to answer questions. Re-index it and ask again.');

            return;
        }

        /** @var array<string, int> $idsByUuid ai_document_id => documents.id, in the user's order */
        $idsByUuid = [];
        foreach ($documentIds as $id) {
            $idsByUuid[$documents[$id]->ai_document_id] = $id;
        }

        try {
            $data = app(AiServiceClient::class)->ask(array_keys($idsByUuid), $question->question, $question->top_k);
            $result = $translator->translate($data, $idsByUuid);
        } catch (AiServiceException $exception) {
            [$code, $message] = $this->describe($exception);
            Log::warning('Question could not be answered', [
                'question_id' => $this->questionId, 'error' => $exception->errorCode, 'ai_code' => $exception->aiCode,
                'status' => $exception->status, 'reason' => $exception->reason,
            ]);
            $this->markFailed($code, $message);

            return;
        }

        $this->save($question->user_id, $idsByUuid, $result);
    }

    /** Called by Laravel when the job dies (exception, worker timeout, killed worker). */
    public function failed(?Throwable $exception): void
    {
        Log::error('AskQuestion failed', ['question_id' => $this->questionId, 'exception' => $exception?->getMessage()]);
        $this->markFailed('answer_failed', 'The question could not be answered. Please ask again.');
    }

    /**
     * Store the answer, but only if the question is still being answered and every selected
     * document still exists unchanged. The first statement is a write, so on SQLite this
     * transaction holds the write lock from the start: a document delete runs entirely
     * before (we see it and discard) or entirely after (the foreign keys redact what we saved).
     */
    private function save(int $userId, array $idsByUuid, array $result): void
    {
        DB::transaction(function () use ($userId, $idsByUuid, $result) {
            $still = Question::query()->whereKey($this->questionId)
                ->where('status', QuestionStatus::Answering->value)
                ->update(['updated_at' => now()]);
            if ($still === 0) {
                return;  // the user deleted the question meanwhile (or failed() already ran)
            }

            $current = Document::query()->visibleTo($userId)->whereIn('id', array_values($idsByUuid))
                ->lockForUpdate()->pluck('ai_document_id', 'id')->all();
            foreach ($idsByUuid as $uuid => $id) {
                if (($current[$id] ?? null) !== $uuid) {
                    Log::info('Discarded an answer: a selected document was deleted while answering', ['question_id' => $this->questionId]);
                    $this->markFailed('document_deleted', 'A selected document was deleted or stopped being shared while answering. Ask again with your current documents.');

                    return;
                }
            }

            foreach ($result['sources'] as $source) {
                DB::table('question_sources')->insert(['question_id' => $this->questionId, ...$source]);
            }
            Question::query()->whereKey($this->questionId)->update([
                'status' => ($result['refused'] ? QuestionStatus::Refused : QuestionStatus::Answered)->value,
                'answer' => $result['answer'],
                'refusal_reason' => $result['refusal_reason'],
                'cited_labels' => json_encode($result['cited_labels']),
                'invalid_citations' => json_encode($result['invalid_citations']),
                'truncated' => $result['truncated'],
                'llm_seconds' => $result['llm_seconds'],
                'error_code' => null,
                'error_message' => null,
                'answered_at' => now(),
            ]);
        });
    }

    /** Mark the question failed, only while it is still pending. Never stores any answer or source. */
    private function markFailed(string $code, string $message): void
    {
        Question::query()->whereKey($this->questionId)
            ->whereIn('status', QuestionStatus::pendingValues())
            ->update(['status' => QuestionStatus::Failed->value, 'error_code' => $code, 'error_message' => $message]);
    }

    /** @return array{0: string, 1: string} */
    private function describe(AiServiceException $exception): array
    {
        if ($exception->aiCode !== null && isset(self::AI_ERRORS[$exception->aiCode])) {
            return self::AI_ERRORS[$exception->aiCode];
        }
        if ($exception->status !== null && $exception->status >= 400 && $exception->status < 500) {
            // Laravel already validated everything the AI service checks: this is a bug, not the user's fault.
            Log::error('AI service rejected a question request', ['question_id' => $this->questionId, 'ai_code' => $exception->aiCode]);

            return ['ai_bad_request', 'The question could not be processed. Please try again.'];
        }
        if (isset(self::CLIENT_ERRORS[$exception->errorCode])) {
            return [$exception->errorCode, self::CLIENT_ERRORS[$exception->errorCode]];
        }

        return ['ai_error', 'The AI service failed. Please try again later.'];
    }
}
