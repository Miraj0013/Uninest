<?php

namespace App\Rules;

use Closure;
use Illuminate\Contracts\Validation\ValidationRule;
use Illuminate\Http\UploadedFile;

/**
 * The file must contain the "%PDF-" header within its first 1024 bytes
 * (the same check the AI service applies).
 */
class PdfSignature implements ValidationRule
{
    public function validate(string $attribute, mixed $value, Closure $fail): void
    {
        if (! $value instanceof UploadedFile || ! $value->isValid()) {
            return;  // the "file" rule reports this
        }

        $handle = @fopen($value->getRealPath(), 'rb');
        $head = $handle ? (string) fread($handle, 1024) : '';
        if ($handle) {
            fclose($handle);
        }

        if (! str_contains($head, '%PDF-')) {
            $fail('The :attribute is not a valid PDF file.');
        }
    }
}
