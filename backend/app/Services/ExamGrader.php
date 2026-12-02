<?php

namespace App\Services;

use App\Enums\AttemptStatus;
use App\Models\ExamAnswer;
use App\Models\ExamAttempt;
use App\Notifications\ActivityNotification;
use Illuminate\Support\Facades\DB;

/**
 * Submits and marks exam attempts.
 *
 * - MCQ: full marks for the correct option, 0 otherwise (no negative marking).
 * - CQ (written): an empty answer gets 0; any other answer waits for AI marking (added later),
 *   so awarded_marks stays null and the attempt stays "submitted" instead of "graded".
 * - The timer is enforced here: answers are accepted until deadline + GRACE_SECONDS (network
 *   delay); an attempt still open after that is submitted with the answers saved so far.
 */
class ExamGrader
{
    public const GRACE_SECONDS = 30;

    public function isPastDeadline(ExamAttempt $attempt): bool
    {
        return now()->greaterThan($attempt->deadline_at->copy()->addSeconds(self::GRACE_SECONDS));
    }

    /** Submit the attempt if its time is up. Returns the (possibly updated) attempt. */
    public function finalizeIfExpired(ExamAttempt $attempt): ExamAttempt
    {
        return $attempt->isOpen() && $this->isPastDeadline($attempt) ? $this->submit($attempt) : $attempt;
    }

    /** Submit every expired open attempt of an exam (before showing its leaderboard). */
    public function finalizeExpiredForExam(int $examId): void
    {
        ExamAttempt::query()->where('exam_id', $examId)->where('status', AttemptStatus::InProgress->value)
            ->where('deadline_at', '<', now()->subSeconds(self::GRACE_SECONDS))
            ->get()->each(fn (ExamAttempt $attempt) => $this->submit($attempt));
    }

    /** Close and mark the attempt. Safe to call twice: only the first call does anything. */
    public function submit(ExamAttempt $attempt): ExamAttempt
    {
        $submitted = DB::transaction(function () use ($attempt) {
            // Claim the attempt: only one request can move it out of in_progress.
            $claimed = ExamAttempt::query()->whereKey($attempt->id)->where('status', AttemptStatus::InProgress->value)
                ->update(['status' => AttemptStatus::Submitted->value, 'submitted_at' => now()->min($attempt->deadline_at)]);
            if ($claimed === 0) {
                return false;
            }

            $questions = $attempt->exam->questions()->get();
            $answers = $attempt->answers()->get()->keyBy('exam_question_id');
            $pending = false;
            $score = 0;
            foreach ($questions as $question) {
                $answer = $answers->get($question->id) ?? new ExamAnswer(['exam_question_id' => $question->id]);
                if ($question->type === 'mcq') {
                    $answer->awarded_marks = $answer->selected_option !== null && $answer->selected_option === $question->correct_option
                        ? $question->marks : 0;
                } elseif (trim((string) $answer->text_answer) === '') {
                    $answer->awarded_marks = 0;
                } else {
                    $answer->awarded_marks = null;  // waits for AI marking
                    $pending = true;
                }
                $score += $answer->awarded_marks ?? 0;
                $attempt->answers()->save($answer);
            }

            ExamAttempt::query()->whereKey($attempt->id)->update([
                'score' => $score,
                'status' => ($pending ? AttemptStatus::Submitted : AttemptStatus::Graded)->value,
            ]);

            return true;
        });

        $attempt->refresh();
        if ($submitted) {
            $exam = $attempt->exam;
            if ($exam->user && $exam->user_id !== $attempt->user_id) {
                $exam->user->notify(new ActivityNotification('exam_attempt',
                    "{$attempt->user->name} finished your exam \"{$exam->title}\" ({$attempt->score}/{$attempt->max_score})",
                    "/exams/{$exam->id}",
                    ['actor' => $attempt->user->name, 'subject' => $exam->title, 'score' => $attempt->score, 'max_score' => $attempt->max_score]));
            }
        }

        return $attempt;
    }
}
