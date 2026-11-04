<?php

namespace App\Exceptions;

use RuntimeException;

/**
 * A call to the UniNest AI service failed.
 *
 * $errorCode is a short snake_case reason that is safe to store and show
 * (index_error_code). $retryable says whether trying again later can help.
 * $reason is extra detail for the server log only. $aiCode is the AI service's own
 * error code ("llm_unavailable", "corrupt_index", ...) when it sent one; it is used
 * to choose a message, never shown as is.
 */
class AiServiceException extends RuntimeException
{
    public function __construct(
        public readonly string $errorCode,
        string $message,
        public readonly bool $retryable,
        public readonly ?int $status = null,
        public readonly string $reason = '',
        public readonly ?string $aiCode = null,
    ) {
        parent::__construct($message);
    }

    /** UNINEST_AI_URL is not a local http URL, or an ID is malformed. Retrying won't help. */
    public static function config(string $reason): self
    {
        return new self('ai_config_error', 'The AI service is not configured correctly.', false, null, $reason);
    }

    /** Connection refused, DNS failure, or HTTP 503 (service loading/busy). */
    public static function unavailable(?int $status = null, string $reason = '', ?string $aiCode = null): self
    {
        return new self('ai_unavailable', 'The AI service is not reachable right now.', true, $status, $reason, $aiCode);
    }

    /** No answer within the configured timeout. */
    public static function timeout(string $reason = ''): self
    {
        return new self('ai_timeout', 'The AI service did not answer in time.', true, null, $reason);
    }

    /** 5xx from the AI service (e.g. indexing_failed). */
    public static function serverError(int $status, string $reason = '', ?string $aiCode = null): self
    {
        return new self('ai_error', 'The AI service failed while processing the document.', true, $status, $reason, $aiCode);
    }

    /** The AI service refused the document for a reason that won't change on retry (bad or scanned PDF, ...). */
    public static function rejected(string $errorCode, string $message, int $status): self
    {
        return new self($errorCode, $message, false, $status, '', $errorCode);
    }

    /** Unexpected answer: not JSON, wrong fields, wrong document ID, or a redirect. */
    public static function badResponse(string $reason, ?int $status = null): self
    {
        return new self('ai_bad_response', 'The AI service returned an unexpected response.', false, $status, $reason);
    }
}
