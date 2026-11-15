<?php

namespace App\Policies;

use App\Models\Comment;
use App\Models\User;
use Illuminate\Auth\Access\Response;

class CommentPolicy
{
    public function delete(User $user, Comment $comment): Response
    {
        return $comment->user_id === $user->id ? Response::allow() : Response::deny('Only the author can delete this comment.');
    }
}
