<?php

namespace Tests\Feature;

use App\Exceptions\AiServiceException;
use App\Services\AiServiceClient;
use App\Services\AnswerTranslator;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Str;
use Tests\TestCase;

/**
 * Opt-in: talks to a running AI service over real HTTP. Skipped unless UNINEST_AI_INTEGRATION=1.
 *
 * Start the mock server first (fake embeddings, no LLM; run from ai-service/):
 *   uv run python ../scripts/rag_mock_server.py
 * then, from backend/:
 *   UNINEST_AI_INTEGRATION=1 php artisan test --filter=AiServiceIntegrationTest
 */
class AiServiceIntegrationTest extends TestCase
{
    protected function setUp(): void
    {
        parent::setUp();
        if (getenv('UNINEST_AI_INTEGRATION') !== '1') {
            $this->markTestSkipped('Set UNINEST_AI_INTEGRATION=1 and start scripts/rag_mock_server.py to run.');
        }
        Http::allowStrayRequests();
        config(['services.uninest_ai.url' => getenv('UNINEST_AI_URL') ?: 'http://127.0.0.1:8011']);
    }

    public function test_index_then_delete_a_real_pdf(): void
    {
        $client = new AiServiceClient;
        $this->assertTrue($client->health());

        $aiId = (string) Str::uuid();
        $pdf = tempnam(sys_get_temp_dir(), 'pdf');
        file_put_contents($pdf, self::textPdf('Photosynthesis turns light into chemical energy.'));

        try {
            $result = $client->indexDocument($aiId, $pdf, 'biology.pdf');
        } finally {
            unlink($pdf);
        }

        $this->assertSame([$aiId, 1, false], [$result['document_id'], $result['total_pages'], $result['replaced_previous']]);
        $this->assertGreaterThanOrEqual(1, $result['chunk_count']);

        $this->assertTrue($client->deleteIndex($aiId));
        $this->assertTrue($client->deleteIndex($aiId));  // already gone: still fine
    }

    public function test_a_pdf_without_text_is_rejected_permanently(): void
    {
        $pdf = tempnam(sys_get_temp_dir(), 'pdf');
        file_put_contents($pdf, DocumentTest::pdfBytes());  // no pages, no text

        try {
            (new AiServiceClient)->indexDocument((string) Str::uuid(), $pdf, 'empty.pdf');
            $this->fail('Expected the AI service to reject the PDF');
        } catch (AiServiceException $exception) {
            $this->assertFalse($exception->retryable);
            $this->assertSame(422, $exception->status);
        } finally {
            unlink($pdf);
        }
    }

    public function test_ask_through_the_real_rag_endpoint_and_translate_the_answer(): void
    {
        $client = new AiServiceClient;
        $aiId = (string) Str::uuid();
        $pdf = tempnam(sys_get_temp_dir(), 'pdf');
        file_put_contents($pdf, self::textPdf('Mitosis produces two identical daughter cells.'));

        try {
            $client->indexDocument($aiId, $pdf, 'biology.pdf');

            $answer = (new AnswerTranslator)->translate(
                $client->ask([$aiId], 'How many identical cells does mitosis produce?'), [$aiId => 42]);  // shares words with the PDF (bag-of-words mock)
            $refusal = (new AnswerTranslator)->translate(
                $client->ask([$aiId], 'Explain the French revolution taxes'), [$aiId => 42]);
        } finally {
            unlink($pdf);
            $client->deleteIndex($aiId);
        }

        // The mock's echo LLM quotes the best passage and cites it as [S1] (not real AI).
        $this->assertFalse($answer['refused']);
        $this->assertSame(['S1'], $answer['cited_labels']);
        $this->assertSame([42, 1], [$answer['sources'][0]['document_id'], $answer['sources'][0]['page_number']]);
        $this->assertStringNotContainsString($aiId, json_encode($answer));

        $this->assertTrue($refusal['refused']);
        $this->assertSame('no_relevant_sources', $refusal['refusal_reason']);
    }

    public function test_asking_about_a_deleted_document_is_refused_by_the_ai_service(): void
    {
        $client = new AiServiceClient;
        $aiId = (string) Str::uuid();
        $client->deleteIndex($aiId);  // retired before it was ever indexed

        try {
            $client->ask([$aiId], 'Anything?');
            $this->fail('Expected document_not_indexed');
        } catch (AiServiceException $exception) {
            $this->assertSame([404, 'document_not_indexed'], [$exception->status, $exception->aiCode]);
        }
    }

    /** A minimal one-page PDF with real extractable text (offsets computed, so the xref is valid). */
    public static function textPdf(string $text): string
    {
        $stream = 'BT /F1 12 Tf 72 720 Td ('.addcslashes($text, '()\\').') Tj ET';
        $objects = [
            '<< /Type /Catalog /Pages 2 0 R >>',
            '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
            '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
            '<< /Length '.strlen($stream)." >>\nstream\n{$stream}\nendstream",
            '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
        ];

        $pdf = "%PDF-1.4\n";
        $offsets = [];
        foreach ($objects as $i => $body) {
            $offsets[] = strlen($pdf);
            $pdf .= ($i + 1)." 0 obj\n{$body}\nendobj\n";
        }
        $xref = strlen($pdf);
        $pdf .= "xref\n0 ".(count($objects) + 1)."\n0000000000 65535 f \n";
        foreach ($offsets as $offset) {
            $pdf .= sprintf("%010d 00000 n \n", $offset);
        }

        return $pdf.'trailer << /Size '.(count($objects) + 1)." /Root 1 0 R >>\nstartxref\n{$xref}\n%%EOF\n";
    }
}
