<?php

namespace App\Http\Controllers;

use App\Enums\DocumentStatus;
use App\Enums\QuestionStatus;
use App\Http\Resources\QuestionResource;
use App\Jobs\AskQuestion;
use App\Models\Document;
use App\Models\Question;
use Illuminate\Contracts\Cache\LockTimeoutException;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Http\Resources\Json\AnonymousResourceCollection;
use Illuminate\Http\Response;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Gate;
use Illuminate\Support\Facades\Log;
use Throwable;

/**
 * Questions about a user's own documents. Answers come later from the AskQuestion
 * job: POST answers 202, and the SPA polls GET /api/questions/{id}.
 */
class QuestionController extends Controller
{
    public function index(Request $request): AnonymousResourceCollection
    {
        $request->validate(['document_id' => ['nullable', 'integer', 'min:1']]);
        $questions = $request->user()->questions()
            ->with(QuestionResource::RELATIONS)
            // ?document_id=N: only questions about that material (the PDF reader's assistant panel).
            ->when($request->filled('document_id'), fn ($q) => $q->whereHas('questionDocuments',
                fn ($d) => $d->where('document_id', $request->integer('document_id'))))
            ->latest()->latest('id')
            ->paginate(config('uninest.questions_per_page'));

        return QuestionResource::collection($questions);
    }

    public function store(Request $request): JsonResponse
    {
        if (! config('uninest.ai_enabled')) {
            return response()->json([
                'message' => 'The AI assistant is temporarily unavailable.',
            ], 503);
        }
        $data = $request->validate([
            'document_ids' => ['required', 'array', 'min:1', 'max:'.config('uninest.max_documents_per_question')],
            'document_ids.*' => ['required', 'integer', 'min:1', 'distinct'],
            'question' => ['required', 'string', 'max:'.config('uninest.max_question_chars')],
            'top_k' => ['nullable', 'integer', 'min:1', 'max:'.config('uninest.max_top_k')],
        ]);
        $user = $request->user();
        $ids = array_map('intval', $data['document_ids']);

        // Access: your own documents and every shared one (10b). One missing ID, or someone else's
        // private document, answers the same 404 as everywhere else, and nothing is stored or sent.
        $documents = Document::query()->visibleTo($user->id)->whereIn('id', $ids)->get();
        if ($documents->count() !== count($ids)) {
            abort(404);
        }
        // A ready document that is being re-indexed still answers from its previous index.
        $notReady = $documents->filter(fn ($d) => $d->status !== DocumentStatus::Ready)->pluck('id')->sort()->values();
        if ($notReady->isNotEmpty()) {
            return response()->json([
                'message' => 'Some documents are not ready yet.',
                'not_ready_document_ids' => $notReady,
            ], 409);
        }

        // At most N pending questions per user. The lock (database cache store, a unique row in
        // cache_locks) makes "count, then insert" atomic across processes and simultaneous requests.
        try {
            $question = Cache::lock('questions:pending:user:'.$user->id, 10)
                ->block((int) config('uninest.pending_lock_wait_seconds'), function () use ($user, $ids, $data) {
                    $pending = $user->questions()->whereIn('status', QuestionStatus::pendingValues())->count();
                    if ($pending >= (int) config('uninest.max_pending_questions')) {
                        return null;
                    }

                    return DB::transaction(function () use ($user, $ids, $data) {
                        $question = $user->questions()->create([
                            'question' => $data['question'],
                            'top_k' => $data['top_k'] ?? null,
                            'status' => QuestionStatus::Queued,
                        ]);
                        foreach ($ids as $position => $id) {
                            $question->questionDocuments()->create(['document_id' => $id, 'position' => $position]);
                        }

                        return $question;
                    });
                });
        } catch (LockTimeoutException) {
            return response()->json(['message' => 'Busy, please try again.'], 503);
        }

        if ($question === null) {
            return response()->json([
                'message' => 'You already have '.config('uninest.max_pending_questions').' questions waiting. Please wait for an answer.',
            ], 409);
        }

        try {
            AskQuestion::dispatch($question->id);
        } catch (Throwable $exception) {
            Log::error('Could not queue a question', ['question_id' => $question->id, 'exception' => $exception->getMessage()]);
            Question::query()->whereKey($question->id)->update([
                'status' => QuestionStatus::Failed->value,
                'error_code' => 'queue_unavailable',
                'error_message' => 'The question could not be queued. Please try again.',
            ]);

            return response()->json(['message' => 'The question could not be queued. Please try again.'], 503);
        }

        return (new QuestionResource($question->fresh(QuestionResource::RELATIONS)))->response()->setStatusCode(202);
    }

    public function show(Question $question): QuestionResource
    {
        Gate::authorize('view', $question);

        return new QuestionResource($question->load(QuestionResource::RELATIONS));
    }

    /** Remove a question completely (also a pending one: its job then stores nothing). */
    public function destroy(Question $question): Response
    {
        Gate::authorize('delete', $question);
        $question->delete();  // question_documents and question_sources cascade

        return response()->noContent();
    }
}
