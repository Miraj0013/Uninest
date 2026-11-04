<?php

namespace App\Exceptions;

use RuntimeException;

/** The user already has a document with exactly the same file content (same SHA-256). */
class DuplicateDocumentException extends RuntimeException
{
    public function __construct(public readonly int $existingDocumentId)
    {
        parent::__construct('You have already uploaded this file.');
    }
}
