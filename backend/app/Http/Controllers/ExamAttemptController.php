<?php

namespace App\Http\Controllers;

use App\Enums\AttemptStatus;
use App\Models\Exam;
use App\Models\ExamAttempt;
use App\Models\ExamQuestion;
use App\Services\ExamGrader;
use Illuminate\Database\UniqueConstraintViolationException;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Gate;

/**
 * Taking an exam: start (or resume) your one attempt, save answers while the timer runs,
 * submit, then review your marks with the correct answers and explanations.
 */
class ExamAttemptController extends Controller
{
    public function __construct(private ExamGrader $grader) {}

    /** Your attempts, newest first. */
    public function index(Request $request): JsonResponse
    {
        $attempts = $request->user()->examAttempts()->with('exam:id,title,format')->latest('started_at')->limit(50)->get();

        return response()->json(['data' => $attempts->map(fn (ExamAttempt $a) => [
            ...self::summary($this->grader->finalizeIfExpired($a)),
            'exam' => $a->exam ? ['id' => $a->exam->id, 'title' => $a->exam->title, 'format' => $a->exam->format->value] : null,
        ])]);
    }

    /** POST /exams/{exam}/attempts: 201 with a new attempt, 200 to resume an open one, 409 if already finished. */
    public function start(Request $request, Exam $exam): JsonResponse
    {
        Gate::authorize('view', $exam);
        $user = $request->user();
        $existing = $exam->attempts()->where('user_id', $user->id)->first();
        if ($existing) {
            $existing = $this->grader->finalizeIfExpired($existing);
            if ($existing->isOpen()) {
                return response()->json(['data' => $this->present($existing)]);
            }

            return response()->json(['message' => 'You have already taken this exam. Open your result to review it.', 'attempt_id' => $existing->id], 409);
        }
        if ($exam->questions()->doesntExist()) {
            return response()->json(['message' => 'This exam has no questions yet.'], 409);
        }

        try {
            $now = now();
            $attempt = $exam->attempts()->create([
                'user_id' => $user->id,
                'status' => AttemptStatus::InProgress,
                'started_at' => $now,
                'deadline_at' => $now->copy()->addMinutes($exam->duration_minutes),
                'max_score' => (int) $exam->questions()->sum('marks'),
            ]);
        } catch (UniqueConstraintViolationException) {  // a second tab started it at the same moment
            return response()->json(['data' => $this->present($exam->attempts()->where('user_id', $user->id)->firstOrFail())]);
        }

        return response()->json(['data' => $this->present($attempt)], 201);
    }

    public function show(ExamAttempt $attempt): JsonResponse
    {
        Gate::authorize('view', $attempt);

        return response()->json(['data' => $this->present($this->grader->finalizeIfExpired($attempt))]);
    }

    /** PUT {answers: [{question_id, selected_option?, text_answer?}]}: saved while the timer runs. */
    public function save(Request $request, ExamAttempt $attempt): JsonResponse
    {
        Gate::authorize('update', $attempt);
        if ($response = $this->closed($attempt)) {
            return $response;
        }
        $this->storeAnswers($request, $attempt);

        return response()->json(['data' => $this->present($attempt->refresh())]);
    }

    /** POST, optionally with final answers: marks MCQ answers at once; CQ answers wait for AI marking. */
    public function submit(Request $request, ExamAttempt $attempt): JsonResponse
    {
        Gate::authorize('update', $attempt);
        if ($response = $this->closed($attempt)) {
            return $response;
        }
        if ($request->has('answers')) {
            $this->storeAnswers($request, $attempt);
        }

        return response()->json(['data' => $this->present($this->grader->submit($attempt))]);
    }

    /** 409 once the attempt is finished, or after the deadline (then it is submitted now). */
    private function closed(ExamAttempt $attempt): ?JsonResponse
    {
        $attempt = $this->grader->finalizeIfExpired($attempt);
        if ($attempt->isOpen()) {
            return null;
        }

        return response()->json(['message' => 'Time is up: this attempt has been submitted.', 'data' => $this->present($attempt)], 409);
    }

    private function storeAnswers(Request $request, ExamAttempt $attempt): void
    {
        $data = $request->validate([
            'answers' => ['present', 'array', 'max:100'],
            'answers.*.question_id' => ['required', 'integer'],
            'answers.*.selected_option' => ['nullable', 'integer', 'min:0'],
            'answers.*.text_answer' => ['nullable', 'string', 'max:10000'],
        ]);
        $questions = $attempt->exam->questions()->get()->keyBy('id');
        foreach ($data['answers'] as $answer) {
            /** @var ExamQuestion|null $question */
            $question = $questions->get($answer['question_id']);
            if (! $question) {
                continue;  // not a question of this exam
            }
            $selected = $answer['selected_option'] ?? null;
            $attempt->answers()->updateOrCreate(['exam_question_id' => $question->id], $question->type === 'mcq'
                ? ['selected_option' => $selected !== null && $selected < count($question->options ?? []) ? $selected : null]
                : ['text_answer' => $answer['text_answer'] ?? null]);
        }
    }

    public static function summary(ExamAttempt $attempt): array
    {
        return [
            'id' => $attempt->id,
            'status' => $attempt->status->value,
            'score' => $attempt->score,
            'max_score' => $attempt->max_score,
            'started_at' => $attempt->started_at->toIso8601String(),
            'deadline_at' => $attempt->deadline_at->toIso8601String(),
            'submitted_at' => $attempt->submitted_at?->toIso8601String(),
        ];
    }

    /** While open: questions without answers. After submitting: everything, for the review. */
    private function present(ExamAttempt $attempt): array
    {
        $exam = $attempt->exam;
        $answers = $attempt->answers()->get()->keyBy('exam_question_id');
        $review = ! $attempt->isOpen();

        return [
            ...self::summary($attempt),
            'server_time' => now()->toIso8601String(),
            'exam' => ['id' => $exam->id, 'title' => $exam->title, 'format' => $exam->format->value, 'duration_minutes' => $exam->duration_minutes],
            'questions' => $exam->questions()->get()->map(function (ExamQuestion $q) use ($answers, $review) {
                $answer = $answers->get($q->id);
                $item = [
                    'id' => $q->id, 'position' => $q->position, 'type' => $q->type, 'prompt' => $q->prompt,
                    'options' => $q->options, 'marks' => $q->marks,
                    'selected_option' => $answer?->selected_option, 'text_answer' => $answer?->text_answer,
                ];
                if ($review) {
                    $item += [
                        'correct_option' => $q->correct_option, 'model_answer' => $q->model_answer, 'explanation' => $q->explanation,
                        'awarded_marks' => $answer?->awarded_marks, 'feedback' => $answer?->feedback,
                    ];
                }

                return $item;
            })->all(),
        ];
    }
}
