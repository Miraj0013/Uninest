<?php

namespace Tests\Feature;

use App\Exceptions\AiServiceException;
use App\Models\Document;
use App\Services\AnswerTranslator;
use Illuminate\Foundation\Testing\RefreshDatabase;
use PHPUnit\Framework\Attributes\DataProvider;
use Tests\Feature\Concerns\BuildsAskReplies;
use Tests\TestCase;

/** The translator treats the AI answer as untrusted: only this question's documents are accepted. */
class AnswerTranslatorTest extends TestCase
{
    use BuildsAskReplies, RefreshDatabase;

    private Document $mine;

    private Document $other;

    private Document $foreign;

    protected function setUp(): void
    {
        parent::setUp();
        $this->mine = Document::factory()->ready()->create(['original_name' => 'bio.pdf']);
        $this->other = Document::factory()->ready()->create(['user_id' => $this->mine->user_id, 'original_name' => 'chem.pdf']);
        $this->foreign = Document::factory()->ready()->create();  // another user's document
    }

    private function map(): array
    {
        return [$this->mine->ai_document_id => $this->mine->id, $this->other->ai_document_id => $this->other->id];
    }

    private function translate(array $reply): array
    {
        return (new AnswerTranslator)->translate($reply, $this->map());
    }

    public function test_answer_is_translated_to_laravel_ids_without_chunk_ids_or_raw_text(): void
    {
        $s1 = $this->passage($this->mine, 1, 'S1', page: 3);
        $s2 = $this->passage($this->other, 2, 'S2', page: 1, score: 0.5);
        $below = $this->passage($this->other, 3, null, page: 2, score: 0.1);

        $result = $this->translate($this->answerReply([$s1, $s2, $below], [$s1], 'Two cells [S1]. Also [S9].', ['S9']));

        $this->assertSame(['S1'], $result['cited_labels']);
        $this->assertSame(['S9'], $result['invalid_citations']);
        $this->assertFalse($result['refused']);
        $this->assertSame([$this->mine->id, $this->other->id, $this->other->id], array_column($result['sources'], 'document_id'));
        $this->assertSame([3, 1, 2], array_column($result['sources'], 'page_number'));
        $this->assertSame(['S1', 'S2', null], array_column($result['sources'], 'label'));
        $encoded = json_encode($result);
        foreach ([$this->mine->ai_document_id, $this->other->ai_document_id, 'chunk_id', 'RAW-MODEL-TEXT', 'filename'] as $secret) {
            $this->assertStringNotContainsString($secret, $encoded);
        }
    }

    public function test_refusals_are_translated(): void
    {
        foreach (AnswerTranslator::REFUSAL_REASONS as $reason) {
            $result = $this->translate($this->refusalReply([$this->passage($this->mine, 1, null, score: 0.1)], $reason));

            $this->assertTrue($result['refused']);
            $this->assertSame($reason, $result['refusal_reason']);
            $this->assertSame([], $result['cited_labels']);
        }
    }

    /**
     * Each closure gets the test instance (data providers run before setUp, so the
     * documents are created later). Closures declared in this class may use its private members.
     *
     * @return array<string, array{0: \Closure}>
     */
    public static function badReplies(): array
    {
        return [
            'passage from another user\'s document' => [fn ($t) => $t->answerReply(
                [$p = $t->passage($t->foreign, 1, 'S1')], [$p])],
            'passage from a made-up document' => [function ($t) {
                $p = $t->passage($t->mine, 1, 'S1');
                $p['document_id'] = '00000000-0000-4000-8000-000000000000';
                $p['chunk_id'] = $p['document_id'].':x.pdf#p1-c0';

                return $t->answerReply([$p], [$p]);
            }],
            'citation of another user\'s document' => [function ($t) {
                $mine = $t->passage($t->mine, 1, 'S1');
                $foreign = $t->passage($t->foreign, 2, 'S2');

                return $t->answerReply([$mine], [$mine, $foreign]);
            }],
            'chunk_id of another document' => [function ($t) {
                $p = $t->passage($t->mine, 1, 'S1');
                $p['chunk_id'] = $t->other->ai_document_id.':chem.pdf#p1-c0';

                return $t->answerReply([$p], [$p]);
            }],
            'citation label without a shown passage' => [fn ($t) => $t->answerReply(
                [$t->passage($t->mine, 1, 'S1')], [$t->passage($t->mine, 1, 'S2')])],
            'citation with a different page' => [function ($t) {
                $p = $t->passage($t->mine, 1, 'S1', page: 3);
                $c = $p;
                $c['page_number'] = 4;

                return $t->answerReply([$p], [$c]);
            }],
            'citation pointing at a passage of another document' => [function ($t) {
                $s1 = $t->passage($t->mine, 1, 'S1');
                $fake = $t->passage($t->other, 1, 'S1');

                return $t->answerReply([$s1], [$fake]);
            }],
            'support_verified true' => [fn ($t) => ['support_verified' => true] + $t->answerReply([$p = $t->passage($t->mine, 1, 'S1')], [$p])],
            'refusal with citations' => [function ($t) {
                $p = $t->passage($t->mine, 1, 'S1');
                $reply = $t->refusalReply([$p]);
                $reply['citations'] = [$t->citationOf($p)];

                return $reply;
            }],
            'answer without citations' => [fn ($t) => $t->answerReply([$t->passage($t->mine, 1, 'S1')], [])],
            'unknown refusal reason' => [fn ($t) => $t->refusalReply([], 'felt_like_it')],
            'answer with a refusal reason' => [fn ($t) => ['refusal_reason' => 'model_refused'] + $t->answerReply([$p = $t->passage($t->mine, 1, 'S1')], [$p])],
            'duplicate labels' => [fn ($t) => $t->answerReply([$p = $t->passage($t->mine, 1, 'S1'), $t->passage($t->other, 2, 'S1')], [$p])],
            'duplicate ranks' => [fn ($t) => $t->answerReply([$p = $t->passage($t->mine, 1, 'S1'), $t->passage($t->other, 1, 'S2')], [$p])],
            'bad label' => [fn ($t) => $t->answerReply([$p = $t->passage($t->mine, 1, 'X1')], [$p])],
            'page 0' => [fn ($t) => $t->answerReply([$p = $t->passage($t->mine, 1, 'S1', page: 0)], [$p])],
            'score out of range' => [fn ($t) => $t->answerReply([$p = $t->passage($t->mine, 1, 'S1', score: 7.0)], [$p])],
            'too many passages' => [fn ($t) => $t->answerReply(array_map(fn ($i) => $t->passage($t->mine, $i, null), range(1, 11)), [])],
            'refused is a string' => [fn ($t) => ['refused' => 'false'] + $t->answerReply([$p = $t->passage($t->mine, 1, 'S1')], [$p])],
            'retrieved is an object' => [fn ($t) => ['retrieved' => ['a' => 1]] + $t->answerReply([], [])],
            'missing answer' => [function ($t) {
                $reply = $t->answerReply([$p = $t->passage($t->mine, 1, 'S1')], [$p]);
                unset($reply['answer']);

                return $reply;
            }],
            'invalid citation with a bad label' => [fn ($t) => $t->answerReply([$p = $t->passage($t->mine, 1, 'S1')], [$p], 'x [S1]', ['<script>'])],
        ];
    }

    #[DataProvider('badReplies')]
    public function test_inconsistent_or_foreign_answers_are_rejected(\Closure $make): void
    {
        try {
            $this->translate($make($this));
            $this->fail('Expected the answer to be rejected');
        } catch (AiServiceException $exception) {
            $this->assertSame('ai_bad_response', $exception->errorCode);
        }
    }
}
