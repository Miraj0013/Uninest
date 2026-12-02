<?php

namespace App\Services;

use App\Exceptions\AiServiceException;
use Illuminate\Http\Client\ConnectionException;
use Illuminate\Http\Client\PendingRequest;
use Illuminate\Http\Client\Response;
use Illuminate\Support\Facades\Http;
use Throwable;

/**
 * Talks to the local UniNest AI service (FastAPI).
 *
 * Safety rules:
 * - Only http://127.0.0.1, http://localhost or http://[::1] are accepted, so no external AI API can be configured.
 * - Redirects are never followed, so a local URL can't send requests (and PDFs) to another host.
 * - Proxies are disabled, so HTTP_PROXY in the environment can't route requests elsewhere.
 *
 * All failures become App\Exceptions\AiServiceException with a safe error code.
 */
class AiServiceClient
{
    public const LOCAL_HOSTS = ['127.0.0.1', 'localhost', '[::1]'];

    /** Same rule as the AI service (app/rag/indexing.py). */
    public const DOCUMENT_ID_PATTERN = '/^[A-Za-z0-9_-]{1,64}$/';

    private string $baseUrl;

    public function __construct()
    {
        $this->baseUrl = self::validatedBaseUrl((string) config('services.uninest_ai.url'));
    }

    /**
     * Throws AiServiceException::config() unless $url is plain http on this machine.
     */
    public static function validatedBaseUrl(string $url): string
    {
        $parts = parse_url($url);
        $host = strtolower($parts['host'] ?? '');

        if ($parts === false || ($parts['scheme'] ?? '') !== 'http' || ! in_array($host, self::LOCAL_HOSTS, true)
            || isset($parts['user']) || isset($parts['pass']) || isset($parts['query']) || isset($parts['fragment'])
            || ! in_array($parts['path'] ?? '', ['', '/'], true)) {
            throw AiServiceException::config('UNINEST_AI_URL must be http://127.0.0.1, http://localhost or http://[::1] (with an optional port).');
        }

        return 'http://'.$host.(isset($parts['port']) ? ':'.$parts['port'] : '');
    }

    /**
     * Index (or re-index) a PDF under $aiDocumentId. Returns the AI service's JSON after checking it.
     *
     * @return array{document_id: string, filename: string, total_pages: int, pages_without_text: list<int>, chunk_count: int, replaced_previous: bool, warnings: list<string>}
     */

    public function indexDocument(string $aiDocumentId, mixed $pdfSource, string $filename): array
    {
        $this->checkDocumentId($aiDocumentId);

        // Accept either a local file path or an already-open storage stream.
        $ownsStream = false;

        if (is_resource($pdfSource)) {
            $stream = $pdfSource;
        } elseif (is_string($pdfSource)) {
            $stream = @fopen($pdfSource, 'rb');
            $ownsStream = true;
        } else {
            $stream = false;
        }

        if ($stream === false || ! is_resource($stream)) {
            throw new AiServiceException(
                'file_missing',
                'The stored PDF could not be read.',
                false
            );
        }

        try {
            $response = $this->send(fn () => $this->request((int) config('services.uninest_ai.index_timeout'))
                ->attach('file', $stream, self::pdfFilename($filename), ['Content-Type' => 'application/pdf'])
                ->post('/rag/documents/'.$aiDocumentId));
        } finally {
            // Only close streams that this method opened itself.
            if ($ownsStream && is_resource($stream)) {
                fclose($stream);
            }
        }

        $this->throwUnlessSuccessful($response);

        return $this->validatedIndexResult($response, $aiDocumentId);
    }


    /**
     * Remove the index for $aiDocumentId. Returns true when it is gone (also when it never existed).
     */
    public function deleteIndex(string $aiDocumentId): bool
    {
        $this->checkDocumentId($aiDocumentId);

        // The AI service waits for a running index of the same document first, so use the index timeout.
        $response = $this->send(fn () => $this->request((int) config('services.uninest_ai.index_timeout'))
            ->delete('/rag/documents/'.$aiDocumentId));

        if ($response->status() === 204) {
            return true;
        }
        if ($response->status() === 404 && $response->json('detail.error') === 'document_not_indexed') {
            return true;  // already gone: deleting is safe to repeat
        }

        $this->throwUnlessSuccessful($response);
        throw AiServiceException::badResponse('Unexpected status '.$response->status().' for DELETE', $response->status());
    }

    /**
     * Ask a question about indexed documents (POST /rag/ask). Returns the decoded JSON body
     * of a 200 answer; App\Services\AnswerTranslator checks and translates it.
     * Refusals are normal 200 answers. Only AI document UUIDs are sent, never database IDs.
     *
     * @param  list<string>  $aiDocumentIds
     */
    public function ask(array $aiDocumentIds, string $question, ?int $topK = null): array
    {
        if ($aiDocumentIds === [] || ! array_is_list($aiDocumentIds)) {
            throw AiServiceException::config('No documents to ask about.');
        }
        foreach ($aiDocumentIds as $id) {
            $this->checkDocumentId((string) $id);
        }

        $body = ['document_ids' => array_values($aiDocumentIds), 'question' => $question];
        if ($topK !== null) {
            $body['top_k'] = $topK;
        }

        $response = $this->send(fn () => $this->request((int) config('services.uninest_ai.ask_timeout'))
            ->asJson()
            ->post('/rag/ask', $body));

        $this->throwUnlessSuccessful($response);
        $data = $response->status() === 200 ? $response->json() : null;
        if (! is_array($data) || array_is_list($data)) {
            throw AiServiceException::badResponse('Ask response is not a JSON object', $response->status());
        }

        return $data;
    }

    /** True if GET /health answers {"status":"ok"} quickly. Never throws. */
    public function health(): bool
    {
        try {
            $response = $this->request((int) config('services.uninest_ai.health_timeout'))->get('/health');

            return $response->status() === 200 && $response->json('status') === 'ok';
        } catch (Throwable) {
            return false;
        }
    }

    /** The AI service only accepts names ending in .pdf; Laravel validates PDFs by content, not name. */
    public static function pdfFilename(string $name): string
    {
        $name = trim($name) === '' ? 'document' : $name;

        return str_ends_with(strtolower($name), '.pdf') ? $name : $name.'.pdf';
    }

    private function request(int $timeout): PendingRequest
    {
        return Http::baseUrl($this->baseUrl)
            ->acceptJson()
            ->connectTimeout((int) config('services.uninest_ai.connect_timeout'))
            ->timeout($timeout)
            ->withoutRedirecting()
            ->withOptions(['proxy' => '']);  // '' disables proxies, including HTTP_PROXY from the environment
    }

    /** Run the request, turning connection problems into AiServiceException. */
    private function send(callable $call): Response
    {
        try {
            return $call();
        } catch (ConnectionException $exception) {
            // cURL error 28 = timeout; everything else (refused, reset, DNS) = unavailable.
            if (str_contains($exception->getMessage(), 'cURL error 28') || stripos($exception->getMessage(), 'timed out') !== false) {
                throw AiServiceException::timeout($exception->getMessage());
            }
            throw AiServiceException::unavailable(null, $exception->getMessage());
        }
    }

    private function throwUnlessSuccessful(Response $response): void
    {
        $status = $response->status();

        if ($status >= 200 && $status < 300) {
            return;
        }
        if ($status >= 300 && $status < 400) {
            throw AiServiceException::badResponse('Redirect refused (Location: '.$response->header('Location').')', $status);
        }
        $aiCode = self::aiErrorCode($response);
        if ($status === 503) {
            throw AiServiceException::unavailable($status, (string) $aiCode, $aiCode);
        }
        if ($status >= 500) {
            throw AiServiceException::serverError($status, (string) $aiCode, $aiCode);
        }

        // 4xx: the AI service explains why with {"detail": {"error": "...", "message": "..."}}.
        $message = $response->json('detail.message');
        if ($aiCode !== null && is_string($message)) {
            throw AiServiceException::rejected($aiCode, mb_substr($message, 0, 500), $status);
        }

        throw AiServiceException::badResponse('Unrecognised '.$status.' response', $status);
    }

    /** The AI service's snake_case error code from {"detail": {"error": ...}}, if well-formed. */
    private static function aiErrorCode(Response $response): ?string
    {
        try {
            $code = $response->json('detail.error');
        } catch (Throwable) {
            return null;
        }

        return is_string($code) && preg_match('/^[a-z0-9_]{1,64}$/', $code) ? $code : null;
    }

    private function validatedIndexResult(Response $response, string $aiDocumentId): array
    {
        $data = $response->json();

        $valid = is_array($data)
            && ($data['document_id'] ?? null) === $aiDocumentId
            && is_string($data['filename'] ?? null)
            && is_int($data['total_pages'] ?? null) && $data['total_pages'] >= 1
            && is_int($data['chunk_count'] ?? null) && $data['chunk_count'] >= 1
            && is_bool($data['replaced_previous'] ?? null)
            && is_array($data['pages_without_text'] ?? null) && array_is_list($data['pages_without_text'])
            && array_filter($data['pages_without_text'], fn ($page) => ! is_int($page) || $page < 1 || $page > $data['total_pages']) === []
            && is_array($data['warnings'] ?? []) && array_filter($data['warnings'] ?? [], fn ($w) => ! is_string($w)) === [];

        if (! $valid) {
            throw AiServiceException::badResponse('Index response failed validation', $response->status());
        }

        return $data + ['warnings' => []];
    }

    private function checkDocumentId(string $aiDocumentId): void
    {
        if (! preg_match(self::DOCUMENT_ID_PATTERN, $aiDocumentId)) {
            throw AiServiceException::config('Invalid AI document ID.');
        }
    }
}
