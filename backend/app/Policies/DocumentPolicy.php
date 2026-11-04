<?php

namespace App\Policies;

use App\Models\Document;
use App\Models\User;
use Illuminate\Auth\Access\Response;

/**
 * Only the owner may see, download, re-index or delete a document.
 * Everyone else gets 404 (not 403), so document IDs of other users can't be probed.
 */
class DocumentPolicy
{
    public function view(User $user, Document $document): Response
    {
        return $this->ownerOnly($user, $document);
    }

    public function download(User $user, Document $document): Response
    {
        return $this->ownerOnly($user, $document);
    }

    public function reindex(User $user, Document $document): Response
    {
        return $this->ownerOnly($user, $document);
    }

    public function delete(User $user, Document $document): Response
    {
        return $this->ownerOnly($user, $document);
    }

    private function ownerOnly(User $user, Document $document): Response
    {
        return $user->id === $document->user_id ? Response::allow() : Response::denyAsNotFound();
    }
}
