<?php

namespace App\Http\Controllers;

use App\Enums\AttemptStatus;
use App\Enums\ExamFormat;
use App\Enums\ExamVisibility;
use App\Models\Exam;
use App\Models\ExamAttempt;
use App\Models\ExamQuestion;
use App\Services\ExamGrader;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Http\Response;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Gate;
use Illuminate\Validation\Rule;
use Illuminate\Validation\ValidationException;

/**
 * Exam Studio: create, list, edit and delete practice exams, and their leaderboards.
 * Correct answers, model answers and explanations are only ever sent to the author here;
 * takers see them in the attempt review after submitting (ExamAttemptController).
 */
class ExamController extends Controller
{
    public const PER_PAGE = 15;

    public function index(Request $request): JsonResponse
    {
        $request->validate([
            'scope' => ['nullable', 'in:public,mine,taken'],
            'format' => ['nullable', Rule::enum(ExamFormat::class)],
            'course_id' => ['nullable', 'integer'],
            'search' => ['nullable', 'string', 'max:100'],
        ]);
        $user = $request->user();
        $scope = $request->input('scope', 'public');

        $exams = Exam::query()
            ->with(['user:id,name', 'course:id,code,title'])
            ->withCount(['questions', 'attempts'])
            ->withSum('questions as total_marks', 'marks')
            ->when($scope === 'public', fn ($q) => $q->where('visibility', ExamVisibility::Public->value)->where('published', true))
            ->when($scope === 'mine', fn ($q) => $q->where('user_id', $user->id))
            ->when($scope === 'taken', fn ($q) => $q->visibleTo($user->id)->whereHas('attempts', fn ($a) => $a->where('user_id', $user->id)))
            ->when($request->filled('format'), fn ($q) => $q->where('format', $request->input('format')))
            ->when($request->filled('course_id'), fn ($q) => $q->where('course_id', $request->integer('course_id')))
            ->when($request->filled('search'), fn ($q) => $q->where('title', 'like', '%'.addcslashes($request->string('search')->trim()->value(), '%_\\').'%'))
            ->latest()->latest('id')
            ->paginate(self::PER_PAGE)->withQueryString();

        $mine = ExamAttempt::query()->where('user_id', $user->id)->whereIn('exam_id', $exams->pluck('id'))->get()->keyBy('exam_id');

        return response()->json([
            'data' => $exams->getCollection()->map(fn (Exam $exam) => $this->present($exam, $user->id, $mine->get($exam->id))),
            'meta' => ['current_page' => $exams->currentPage(), 'last_page' => $exams->lastPage(), 'total' => $exams->total()],
        ]);
    }

    public function store(Request $request): JsonResponse
    {
        $data = $this->validated($request);
        $exam = DB::transaction(function () use ($request, $data) {
            $exam = $request->user()->exams()->create([...$data['exam'], 'source' => 'user']);
            $exam->questions()->createMany($data['questions']);

            return $exam;
        });

        return response()->json(['data' => $this->detail($exam, $request->user()->id)], 201);
    }

    public function show(Request $request, Exam $exam): JsonResponse
    {
        Gate::authorize('view', $exam);

        return response()->json(['data' => $this->detail($exam, $request->user()->id)]);
    }

    /** Replace the exam and its questions. Questions are locked once someone else has started it. */
    public function update(Request $request, Exam $exam): JsonResponse
    {
        Gate::authorize('update', $exam);
        $data = $this->validated($request);
        $othersStarted = $exam->attempts()->where('user_id', '!=', $request->user()->id)->exists();
        if ($othersStarted && $this->questionsChanged($exam, $data['questions'])) {
            return response()->json(['message' => 'Other students have already taken this exam, so its questions can no longer change. You can still edit the title, description and settings.'], 409);
        }

        DB::transaction(function () use ($exam, $data, $othersStarted) {
            $exam->update($data['exam']);
            if (! $othersStarted) {
                $exam->attempts()->delete();  // only the author's own trial attempt can exist here
                $exam->questions()->delete();
                $exam->questions()->createMany($data['questions']);
            }
        });

        return response()->json(['data' => $this->detail($exam->refresh(), $request->user()->id)]);
    }

    public function destroy(Exam $exam): Response
    {
        Gate::authorize('delete', $exam);
        $exam->delete();

        return response()->noContent();
    }

    /** Finished attempts, best score first; ties go to the faster student. */
    public function leaderboard(Request $request, Exam $exam, ExamGrader $grader): JsonResponse
    {
        Gate::authorize('view', $exam);
        $grader->finalizeExpiredForExam($exam->id);

        $attempts = $exam->attempts()->with('user:id,name')
            ->whereIn('status', AttemptStatus::finishedValues())
            ->get()
            ->sort(fn (ExamAttempt $a, ExamAttempt $b) => [$b->score, $this->seconds($a), $a->id] <=> [$a->score, $this->seconds($b), $b->id])
            ->values();

        return response()->json(['data' => $attempts->map(fn (ExamAttempt $a, int $i) => [
            'rank' => $i + 1,
            'user' => PostController::author($a->user),
            'is_me' => $a->user_id === $request->user()->id,
            'is_author' => $a->user_id === $exam->user_id,
            'score' => $a->score,
            'max_score' => $a->max_score,
            'marking_pending' => $a->status === AttemptStatus::Submitted,
            'seconds' => $this->seconds($a),
            'submitted_at' => $a->submitted_at->toIso8601String(),
        ])]);
    }

    private function seconds(ExamAttempt $attempt): int
    {
        return (int) $attempt->submitted_at->diffInSeconds($attempt->started_at, true);
    }

    /** @return array{exam: array, questions: list<array>} */
    private function validated(Request $request): array
    {
        $data = $request->validate([
            'title' => ['required', 'string', 'max:200'],
            'description' => ['nullable', 'string', 'max:5000'],
            'course_id' => ['nullable', 'integer', 'exists:courses,id'],
            'format' => ['required', Rule::enum(ExamFormat::class)],
            'visibility' => ['required', Rule::enum(ExamVisibility::class)],
            'duration_minutes' => ['required', 'integer', 'min:1', 'max:300'],
            'published' => ['sometimes', 'boolean'],
            'questions' => ['required', 'array', 'min:1', 'max:100'],
            'questions.*.type' => ['required', 'in:mcq,cq'],
            'questions.*.prompt' => ['required', 'string', 'max:5000'],
            'questions.*.marks' => ['required', 'integer', 'min:1', 'max:100'],
            'questions.*.options' => ['nullable', 'array', 'max:6'],
            'questions.*.options.*' => ['required', 'string', 'max:500'],
            'questions.*.correct_option' => ['nullable', 'integer', 'min:0'],
            'questions.*.model_answer' => ['nullable', 'string', 'max:5000'],
            'questions.*.explanation' => ['nullable', 'string', 'max:5000'],
        ]);

        $format = ExamFormat::from($data['format']);
        $errors = [];
        $questions = [];
        foreach ($data['questions'] as $i => $q) {
            if (! $format->allows($q['type'])) {
                $errors["questions.$i.type"] = 'This exam is '.strtoupper($format->value).' only.';
            }
            $row = ['position' => $i + 1, 'type' => $q['type'], 'prompt' => trim($q['prompt']), 'marks' => $q['marks'],
                'explanation' => $q['explanation'] ?? null, 'options' => null, 'correct_option' => null, 'model_answer' => null];
            if ($q['type'] === 'mcq') {
                $options = array_values(array_map('trim', $q['options'] ?? []));
                if (count($options) < 2) {
                    $errors["questions.$i.options"] = 'A multiple-choice question needs at least 2 options.';
                } elseif (! isset($q['correct_option']) || $q['correct_option'] >= count($options)) {
                    $errors["questions.$i.correct_option"] = 'Choose the correct option.';
                }
                $row['options'] = $options;
                $row['correct_option'] = $q['correct_option'] ?? null;
            } else {
                $row['model_answer'] = $q['model_answer'] ?? null;
            }
            $questions[] = $row;
        }
        if ($errors) {
            throw ValidationException::withMessages($errors);
        }

        $exam = collect($data)->only(['title', 'description', 'course_id', 'format', 'visibility', 'duration_minutes', 'published'])->all();
        $exam['title'] = trim($exam['title']);
        $exam['published'] ??= true;

        return ['exam' => $exam, 'questions' => $questions];
    }

    private function questionsChanged(Exam $exam, array $questions): bool
    {
        $fields = ['position', 'type', 'prompt', 'marks', 'options', 'correct_option', 'model_answer', 'explanation'];
        $current = $exam->questions()->get()->map(fn (ExamQuestion $q) => collect($q->only($fields))->all())->all();

        return $current != array_map(fn ($q) => collect($q)->only($fields)->all(), $questions);
    }

    private function present(Exam $exam, int $userId, ?ExamAttempt $myAttempt): array
    {
        return [
            'id' => $exam->id,
            'title' => $exam->title,
            'description' => $exam->description,
            'course' => $exam->course ? $exam->course->only(['id', 'code', 'title']) : null,
            'format' => $exam->format->value,
            'visibility' => $exam->visibility->value,
            'source' => $exam->source,
            'duration_minutes' => $exam->duration_minutes,
            'published' => $exam->published,
            'author' => PostController::author($exam->user),
            'is_owner' => $exam->user_id === $userId,
            'question_count' => (int) $exam->questions_count,
            'total_marks' => (int) $exam->total_marks,
            'attempts_count' => (int) $exam->attempts_count,
            'my_attempt' => $myAttempt ? ExamAttemptController::summary($myAttempt) : null,
            'created_at' => $exam->created_at?->toIso8601String(),
        ];
    }

    /** One exam; the author also gets every question with its answers (for the editor). */
    private function detail(Exam $exam, int $userId): array
    {
        $exam->load(['user:id,name', 'course:id,code,title'])->loadCount(['questions', 'attempts'])->loadSum('questions as total_marks', 'marks');
        $data = $this->present($exam, $userId, $exam->attempts()->where('user_id', $userId)->first());
        if ($exam->user_id === $userId) {
            $data['questions'] = $exam->questions()->get()->map(fn (ExamQuestion $q) => $q->only(
                ['id', 'position', 'type', 'prompt', 'options', 'correct_option', 'model_answer', 'explanation', 'marks']))->all();
        }

        return $data;
    }
}
