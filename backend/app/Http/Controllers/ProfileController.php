<?php

namespace App\Http\Controllers;

use App\Enums\AttemptStatus;
use App\Enums\DocumentStatus;
use App\Enums\DocumentVisibility;
use App\Models\Comment;
use App\Models\ExamAttempt;
use App\Models\PostVote;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Carbon;
use Illuminate\Support\Collection;

/**
 * GET /api/me/summary: your study numbers for the dashboard and profile page, plus an activity
 * calendar (uploads, posts, comments, finished exams and questions per day). `?days=` picks the
 * calendar length (7–371; default ACTIVITY_DAYS = 12 weeks; the profile page asks for a year).
 */
class ProfileController extends Controller
{
    public const ACTIVITY_DAYS = 84;  // 12 weeks, like a contribution calendar

    public const MAX_DAYS = 371;      // 53 weeks

    public function summary(Request $request): JsonResponse
    {
        $request->validate(['days' => ['nullable', 'integer', 'min:7', 'max:'.self::MAX_DAYS]]);
        $days = $request->integer('days') ?: self::ACTIVITY_DAYS;
        $user = $request->user();
        $since = now()->startOfDay()->subDays($days - 1);
        $finished = $user->examAttempts()->whereIn('status', AttemptStatus::finishedValues());
        $percents = (clone $finished)->where('max_score', '>', 0)->get(['score', 'max_score'])
            ->map(fn (ExamAttempt $a) => $a->score / $a->max_score * 100);

        $dates = collect()
            ->merge($user->documents()->where('created_at', '>=', $since)->pluck('created_at'))
            ->merge($user->posts()->where('created_at', '>=', $since)->pluck('created_at'))
            ->merge(Comment::query()->where('user_id', $user->id)->where('created_at', '>=', $since)->pluck('created_at'))
            ->merge((clone $finished)->where('submitted_at', '>=', $since)->pluck('submitted_at'))
            ->merge($user->questions()->where('created_at', '>=', $since)->pluck('created_at'));

        return response()->json(['data' => [
            'name' => $user->name,
            'member_since' => $user->created_at?->toIso8601String(),
            'uploads' => [
                'total' => $user->documents()->count(),
                'shared' => $user->documents()->where('visibility', DocumentVisibility::Shared->value)->count(),
                'ready' => $user->documents()->where('status', DocumentStatus::Ready->value)->count(),
            ],
            'exams' => [
                'created' => $user->exams()->count(),
                'taken' => (clone $finished)->count(),
                'average_percent' => $percents->isEmpty() ? null : (int) round($percents->avg()),
            ],
            'community' => [
                'posts' => $user->posts()->count(),
                'comments' => Comment::query()->where('user_id', $user->id)->count(),
                'votes_received' => (int) PostVote::query()->whereIn('post_id', $user->posts()->select('id'))->sum('value'),
            ],
            'questions_asked' => $user->questions()->count(),
            'activity' => $this->calendar($dates, $since),
            'recent_attempts' => (clone $finished)->with('exam:id,title,format')->latest('submitted_at')->limit(5)->get()
                ->map(fn (ExamAttempt $a) => [
                    'id' => $a->id, 'exam' => $a->exam?->only(['id', 'title']), 'score' => $a->score, 'max_score' => $a->max_score,
                    'status' => $a->status->value, 'submitted_at' => $a->submitted_at?->toIso8601String(),
                ]),
        ]]);
    }

    /** One entry per day (oldest first): {date: "2026-11-30", count}. Days use the app timezone. */
    private function calendar(Collection $dates, Carbon $since): array
    {
        $counts = $dates->filter()->countBy(fn ($date) => Carbon::parse($date)->toDateString());
        $days = [];
        for ($day = $since->copy(); $day->lte(now()); $day->addDay()) {
            $days[] = ['date' => $day->toDateString(), 'count' => $counts[$day->toDateString()] ?? 0];
        }

        return $days;
    }
}
