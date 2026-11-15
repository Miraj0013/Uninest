<?php

namespace App\Policies;

use App\Models\Exam;
use App\Models\User;
use Illuminate\Auth\Access\Response;

/**
 * Viewing/taking: the author, or anyone for a published public exam. Others get 404.
 * Editing/deleting: the author only (403 when the exam is visible, 404 when it isn't).
 */
class ExamPolicy
{
    public function view(User $user, Exam $exam): Response
    {
        return $exam->isVisibleTo($user->id) ? Response::allow() : Response::denyAsNotFound();
    }

    public function update(User $user, Exam $exam): Response
    {
        return $this->authorOnly($user, $exam);
    }

    public function delete(User $user, Exam $exam): Response
    {
        return $this->authorOnly($user, $exam);
    }

    private function authorOnly(User $user, Exam $exam): Response
    {
        if ($exam->user_id === $user->id) {
            return Response::allow();
        }

        return $exam->isVisibleTo($user->id)
            ? Response::deny('Only the author can change this exam.')
            : Response::denyAsNotFound();
    }
}
