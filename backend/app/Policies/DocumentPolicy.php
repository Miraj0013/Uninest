<?php

namespace App\Policies;

use App\Models\Document;
use App\Models\User;
use Illuminate\Auth\Access\Response;

/**
 * Viewing and downloading: the uploader, and everyone logged in for shared documents.
 * Re-indexing and deleting: the uploader only.
 * A document someone may not see answers 404 (not 403), so IDs of private documents can't
 * be probed; a shared document someone may see but not change answers 403.
 */
class DocumentPolicy
{
    public function view(User $user, Document $document): Response
    {
        return $this->visible($user, $document);
    }

    public function download(User $user, Document $document): Response
    {
        return $this->visible($user, $document);
    }

    public function reindex(User $user, Document $document): Response
    {
        return $this->uploaderOnly($user, $document);
    }

    public function delete(User $user, Document $document): Response
    {
        return $this->uploaderOnly($user, $document);
    }

    private function visible(User $user, Document $document): Response
    {
        return $document->isVisibleTo($user) ? Response::allow() : Response::denyAsNotFound();
    }

    private function uploaderOnly(User $user, Document $document): Response
    {
        if ($document->isOwnedBy($user)) {
            return Response::allow();
        }

        return $document->isVisibleTo($user)
            ? Response::deny('Only the student who uploaded this material can change it.')
            : Response::denyAsNotFound();
    }
}
