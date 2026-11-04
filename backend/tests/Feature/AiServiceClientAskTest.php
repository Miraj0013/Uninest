<?php

namespace Tests\Feature;

use App\Exceptions\AiServiceException;
use App\Services\AiServiceClient;
use Illuminate\Support\Facades\Http;
use PHPUnit\Framework\Attributes\DataProvider;
use Tests\TestCase;

/** AiServiceClient::ask() over a faked HTTP layer. */
class AiServiceClientAskTest extends TestCase
{
    private const IDS = ['0f8b2f7e-1d2c-4c5e-9a0b-6d7e8f9a0b1c', '7d0c9a52-3b1e-4f6a-8c2d-9e8f7a6b5c4d'];

    public function test_posts_json_with_uuids_question_and_optional_top_k(): void
    {
        Http::fake(['*' => Http::response(['answer' => 'x'])]);

        $this->assertSame(['answer' => 'x'], (new AiServiceClient)->ask(self::IDS, 'Why?', 5));
        (new AiServiceClient)->ask(self::IDS, 'Why?');

        $sent = Http::recorded()->map(fn ($pair) => $pair[0]);
        $this->assertSame(['document_ids' => self::IDS, 'question' => 'Why?', 'top_k' => 5], $sent[0]->data());
        $this->assertSame(['document_ids' => self::IDS, 'question' => 'Why?'], $sent[1]->data());
        $this->assertTrue($sent[0]->isJson());
        $this->assertSame('http://127.0.0.1:8011/rag/ask', $sent[0]->url());
    }

    /** @return array<string, array{0: mixed, 1: string, 2: ?string}> */
    public static function failures(): array
    {
        return [
            '503 llm_unavailable' => [[503, 'llm_unavailable'], 'ai_unavailable', 'llm_unavailable'],
            '504 llm_timeout' => [[504, 'llm_timeout'], 'ai_error', 'llm_timeout'],
            '502 llm_bad_response' => [[502, 'llm_bad_response'], 'ai_error', 'llm_bad_response'],
            '500 corrupt_index' => [[500, 'corrupt_index'], 'ai_error', 'corrupt_index'],
            '404 document_not_indexed' => [[404, 'document_not_indexed'], 'document_not_indexed', 'document_not_indexed'],
            '500 without a body' => ['500-empty', 'ai_error', null],
            'a list instead of an object' => ['list', 'ai_bad_response', null],
            'not JSON' => ['html', 'ai_bad_response', null],
            '201 instead of 200' => ['201', 'ai_bad_response', null],
            'redirect' => ['redirect', 'ai_bad_response', null],
        ];
    }

    #[DataProvider('failures')]
    public function test_failures_keep_the_ai_code_for_message_selection(mixed $reply, string $errorCode, ?string $aiCode): void
    {
        Http::fake(['*' => match (true) {
            is_array($reply) => Http::response(['detail' => ['error' => $reply[1], 'message' => 'm']], $reply[0]),
            $reply === '500-empty' => Http::response('', 500),
            $reply === 'list' => Http::response([1, 2]),
            $reply === 'html' => Http::response('<html></html>'),
            $reply === '201' => Http::response(['answer' => 'x'], 201),
            $reply === 'redirect' => Http::response('', 302, ['Location' => 'http://example.com/rag/ask']),
        }]);

        try {
            (new AiServiceClient)->ask(self::IDS, 'Why?');
            $this->fail('Expected an AiServiceException');
        } catch (AiServiceException $exception) {
            $this->assertSame([$errorCode, $aiCode], [$exception->errorCode, $exception->aiCode]);
        }
    }

    public function test_bad_ids_or_no_ids_are_refused_before_any_request(): void
    {
        Http::fake();

        foreach ([[], ['../etc'], ['a b'], ['x' => self::IDS[0]]] as $ids) {
            try {
                (new AiServiceClient)->ask($ids, 'Why?');
                $this->fail('Expected a config error');
            } catch (AiServiceException $exception) {
                $this->assertSame('ai_config_error', $exception->errorCode);
            }
        }
        Http::assertNothingSent();
    }

    public function test_an_external_ai_url_is_refused_before_any_request(): void
    {
        config(['services.uninest_ai.url' => 'https://api.openai.com']);
        Http::fake();

        $this->expectExceptionObject(AiServiceException::config('x'));
        try {
            (new AiServiceClient)->ask(self::IDS, 'Why?');
        } finally {
            Http::assertNothingSent();
        }
    }
}
