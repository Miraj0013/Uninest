<?php

namespace Tests\Feature;

use App\Exceptions\AiServiceException;
use App\Services\AiServiceClient;
use Illuminate\Http\Client\ConnectionException;
use Illuminate\Http\Client\Request;
use Illuminate\Support\Facades\Http;
use PHPUnit\Framework\Attributes\DataProvider;
use Tests\TestCase;

class AiServiceClientTest extends TestCase
{
    private const ID = '0f8b2f7e-1d2c-4c5e-9a0b-6d7e8f9a0b1c';

    private string $pdfPath;

    protected function setUp(): void
    {
        parent::setUp();
        config(['services.uninest_ai.url' => 'http://127.0.0.1:8011']);
        $this->pdfPath = tempnam(sys_get_temp_dir(), 'uninest-test-pdf');
        file_put_contents($this->pdfPath, DocumentTest::pdfBytes());
    }

    protected function tearDown(): void
    {
        @unlink($this->pdfPath);
        parent::tearDown();
    }

    private function okBody(array $overrides = []): array
    {
        return array_merge([
            'document_id' => self::ID, 'filename' => 'lecture.pdf', 'total_pages' => 3, 'pages_without_text' => [2],
            'chunk_count' => 4, 'replaced_previous' => false, 'warnings' => ['No text found on page(s) 2.'],
        ], $overrides);
    }

    private function catch(callable $call): AiServiceException
    {
        try {
            $call();
        } catch (AiServiceException $exception) {
            return $exception;
        }
        $this->fail('Expected an AiServiceException');
    }

    // --- local-only URL --------------------------------------------------------------------

    public static function localUrls(): array
    {
        return [
            ['http://127.0.0.1:8011', 'http://127.0.0.1:8011'], ['http://localhost:8001/', 'http://localhost:8001'],
            ['http://[::1]:8011', 'http://[::1]:8011'], ['http://LOCALHOST', 'http://localhost'],
        ];
    }

    #[DataProvider('localUrls')]
    public function test_local_urls_are_accepted(string $url, string $normalised): void
    {
        $this->assertSame($normalised, AiServiceClient::validatedBaseUrl($url));
    }

    public static function externalUrls(): array
    {
        return [
            ['https://api.openai.com'], ['http://api.anthropic.com'], ['https://127.0.0.1:8011'], ['http://192.168.1.10:8011'],
            ['http://127.0.0.1.evil.com:8011'], ['http://user:pass@127.0.0.1:8011'], ['http://127.0.0.1:8011/other/path'],
            ['http://127.0.0.1:8011/?x=1'], ['http://[::ffff:127.0.0.1]:8011'], ['ftp://localhost'], [''], ['127.0.0.1:8011'],
        ];
    }

    #[DataProvider('externalUrls')]
    public function test_external_or_odd_urls_are_refused(string $url): void
    {
        $exception = $this->catch(fn () => AiServiceClient::validatedBaseUrl($url));

        $this->assertSame('ai_config_error', $exception->errorCode);
        $this->assertFalse($exception->retryable);
    }

    public function test_client_refuses_to_start_with_an_external_url(): void
    {
        config(['services.uninest_ai.url' => 'https://api.example.com']);

        $this->assertSame('ai_config_error', $this->catch(fn () => new AiServiceClient)->errorCode);
    }

    // --- indexing --------------------------------------------------------------------------

    public function test_index_request_is_multipart_pdf_to_the_right_url(): void
    {
        Http::fake(['127.0.0.1:8011/rag/documents/*' => Http::response($this->okBody())]);

        $result = (new AiServiceClient)->indexDocument(self::ID, $this->pdfPath, 'Lecture 3');

        $this->assertSame(4, $result['chunk_count']);
        Http::assertSent(function (Request $request) {
            $file = collect($request->data())->firstWhere('name', 'file');

            return $request->method() === 'POST'
                && $request->url() === 'http://127.0.0.1:8011/rag/documents/'.self::ID
                && $request->isMultipart()
                && $file['filename'] === 'Lecture 3.pdf'  // AI service needs the .pdf suffix
                && $request->hasHeader('Accept', 'application/json');
        });
    }

    public function test_pdf_suffix_is_only_added_when_missing(): void
    {
        $this->assertSame('notes.PDF', AiServiceClient::pdfFilename('notes.PDF'));
        $this->assertSame('notes.pdf', AiServiceClient::pdfFilename('notes'));
        $this->assertSame('document.pdf', AiServiceClient::pdfFilename('  '));
    }

    public function test_invalid_document_id_is_refused_before_sending(): void
    {
        Http::fake();

        $this->assertSame('ai_config_error', $this->catch(fn () => (new AiServiceClient)->indexDocument('../x', $this->pdfPath, 'a.pdf'))->errorCode);
        Http::assertNothingSent();
    }

    public function test_missing_stored_file_is_a_permanent_error(): void
    {
        Http::fake();

        $exception = $this->catch(fn () => (new AiServiceClient)->indexDocument(self::ID, '/nonexistent/file.pdf', 'a.pdf'));

        $this->assertSame('file_missing', $exception->errorCode);
        $this->assertFalse($exception->retryable);
        Http::assertNothingSent();
    }

    public static function failingResponses(): array
    {
        return [
            'bad pdf' => [422, ['detail' => ['error' => 'corrupted_pdf', 'message' => 'The file could not be opened as a PDF.']], 'corrupted_pdf', false],
            'scanned pdf' => [422, ['detail' => ['error' => 'no_extractable_text', 'message' => 'The PDF contains only images.']], 'no_extractable_text', false],
            'too large' => [413, ['detail' => ['error' => 'file_too_large', 'message' => 'File exceeds the 20 MB limit.']], 'file_too_large', false],
            'service loading' => [503, ['detail' => ['error' => 'llm_unavailable', 'message' => 'x']], 'ai_unavailable', true],
            'indexing failed' => [500, ['detail' => ['error' => 'indexing_failed', 'message' => 'x']], 'ai_error', true],
            'bad gateway' => [502, 'oops', 'ai_error', true],
            'fastapi validation list' => [422, ['detail' => [['loc' => ['body'], 'msg' => 'x']]], 'ai_bad_response', false],
            'redirect' => [302, '', 'ai_bad_response', false],
        ];
    }

    #[DataProvider('failingResponses')]
    public function test_error_responses_are_classified(int $status, array|string $body, string $code, bool $retryable): void
    {
        Http::fake(['*' => Http::response($body, $status, $status === 302 ? ['Location' => 'http://example.invalid/'] : [])]);

        $exception = $this->catch(fn () => (new AiServiceClient)->indexDocument(self::ID, $this->pdfPath, 'a.pdf'));

        $this->assertSame([$code, $retryable, $status], [$exception->errorCode, $exception->retryable, $exception->status]);
        Http::assertSentCount(1);  // a redirect is not followed
    }

    public function test_rejection_keeps_the_ai_services_message(): void
    {
        Http::fake(['*' => Http::response(['detail' => ['error' => 'encrypted_pdf', 'message' => 'The PDF is password-protected and cannot be read.']], 422)]);

        $exception = $this->catch(fn () => (new AiServiceClient)->indexDocument(self::ID, $this->pdfPath, 'a.pdf'));

        $this->assertSame('The PDF is password-protected and cannot be read.', $exception->getMessage());
    }

    public static function invalidSuccessBodies(): array
    {
        return [
            'not json' => ['plain text'], 'other document' => [['document_id' => 'someone-else']],
            'no chunks' => [['chunk_count' => 0]], 'chunk count as string' => [['chunk_count' => '4']],
            'page out of range' => [['pages_without_text' => [9]]], 'pages not a list' => [['pages_without_text' => ['a' => 1]]],
            'missing filename' => [['filename' => null]], 'warning not a string' => [['warnings' => [5]]],
        ];
    }

    #[DataProvider('invalidSuccessBodies')]
    public function test_unexpected_success_bodies_are_bad_responses(array|string $override): void
    {
        $body = is_array($override) ? $this->okBody($override) : $override;
        Http::fake(['*' => Http::response($body, 200)]);

        $exception = $this->catch(fn () => (new AiServiceClient)->indexDocument(self::ID, $this->pdfPath, 'a.pdf'));

        $this->assertSame('ai_bad_response', $exception->errorCode);
        $this->assertFalse($exception->retryable);
    }

    public function test_connection_refused_is_unavailable_and_retryable(): void
    {
        Http::fake(['*' => Http::failedConnection('cURL error 7: Failed to connect to 127.0.0.1 port 8011')]);

        $exception = $this->catch(fn () => (new AiServiceClient)->indexDocument(self::ID, $this->pdfPath, 'a.pdf'));

        $this->assertSame(['ai_unavailable', true], [$exception->errorCode, $exception->retryable]);
    }

    public function test_timeout_is_retryable(): void
    {
        Http::fake(fn () => throw new ConnectionException('cURL error 28: Operation timed out after 300001 milliseconds'));

        $exception = $this->catch(fn () => (new AiServiceClient)->indexDocument(self::ID, $this->pdfPath, 'a.pdf'));

        $this->assertSame(['ai_timeout', true], [$exception->errorCode, $exception->retryable]);
    }

    // --- deleting ----------------------------------------------------------------------------

    public function test_delete_succeeds_on_204_and_when_already_gone(): void
    {
        Http::fakeSequence('127.0.0.1:8011/rag/documents/*')
            ->push('', 204)
            ->push(['detail' => ['error' => 'document_not_indexed', 'message' => 'not indexed']], 404);

        $client = new AiServiceClient;
        $this->assertTrue($client->deleteIndex(self::ID));
        $this->assertTrue($client->deleteIndex(self::ID));
        Http::assertSent(fn (Request $r) => $r->method() === 'DELETE' && $r->url() === 'http://127.0.0.1:8011/rag/documents/'.self::ID);
    }

    public function test_delete_failures_are_reported(): void
    {
        Http::fake(['*' => Http::sequence()
            ->push(['detail' => ['error' => 'delete_failed', 'message' => 'x']], 500)
            ->push(['detail' => 'Not Found'], 404)]);
        $client = new AiServiceClient;

        $this->assertSame(['ai_error', true], (fn ($e) => [$e->errorCode, $e->retryable])($this->catch(fn () => $client->deleteIndex(self::ID))));
        $this->assertSame('ai_bad_response', $this->catch(fn () => $client->deleteIndex(self::ID))->errorCode);  // 404 without our error code
    }

    // --- health ------------------------------------------------------------------------------

    public function test_health(): void
    {
        Http::fakeSequence()->push(['status' => 'ok'])->push(['status' => 'starting'])->whenEmpty(Http::failedConnection());
        $client = new AiServiceClient;

        $this->assertTrue($client->health());
        $this->assertFalse($client->health());
        $this->assertFalse($client->health());
    }
}
