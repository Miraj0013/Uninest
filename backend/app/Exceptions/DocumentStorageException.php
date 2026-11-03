<?php

namespace App\Exceptions;

use RuntimeException;

/** A PDF file could not be written, moved or deleted on the private disk. */
class DocumentStorageException extends RuntimeException
{
}
