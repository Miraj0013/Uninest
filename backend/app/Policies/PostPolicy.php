<?php

namespace App\Policies;

use App\Models\Post;
use App\Models\User;
use Illuminate\Auth\Access\Response;

/** Every logged-in student can read posts; only the author can edit or delete one. */
class PostPolicy
{
    public function update(User $user, Post $post): Response
    {
        return $post->user_id === $user->id ? Response::allow() : Response::deny('Only the author can change this post.');
    }

    public function delete(User $user, Post $post): Response
    {
        return $this->update($user, $post);
    }
}
