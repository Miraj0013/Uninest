<?php

namespace App\Policies;

use App\Models\ExamAttempt;
use App\Models\User;
use Illuminate\Auth\Access\Response;

/** Only the student who took it can see or change an attempt (others: 404). */
class ExamAttemptPolicy
{
    public function view(User $user, ExamAttempt $attempt): Response
    {
        return $attempt->user_id === $user->id ? Response::allow() : Response::denyAsNotFound();
    }

    public function update(User $user, ExamAttempt $attempt): Response
    {
        return $this->view($user, $attempt);
    }
}
