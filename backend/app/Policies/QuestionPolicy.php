<?php

namespace App\Policies;

use App\Models\Question;
use App\Models\User;
use Illuminate\Auth\Access\Response;

/**
 * Only the owner may see or delete a question. Everyone else gets 404 (not 403),
 * so question IDs of other users can't be probed.
 */
class QuestionPolicy
{
    public function view(User $user, Question $question): Response
    {
        return $this->ownerOnly($user, $question);
    }

    public function delete(User $user, Question $question): Response
    {
        return $this->ownerOnly($user, $question);
    }

    private function ownerOnly(User $user, Question $question): Response
    {
        return $user->id === $question->user_id ? Response::allow() : Response::denyAsNotFound();
    }
}
