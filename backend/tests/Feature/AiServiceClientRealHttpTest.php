<?php

namespace Tests\Feature;

use App\Exceptions\AiServiceException;
use App\Services\AiServiceClient;
use Illuminate\Support\Facades\Http;
use Symfony\Component\Process\Process;
use Tests\TestCase;

/**
 * Real HTTP against a throwaway local stub (php -S on 127.0.0.1), for the two
 * guarantees a fake can't prove: redirects are not followed and proxies are ignored.
 * Nothing outside this machine is contacted.
 */
class AiServiceClientRealHttpTest extends TestCase
{
    private static ?Process $server = null;

    private static string $dir;

    private static int $port;

    public static function setUpBeforeClass(): void
    {
        self::$dir = sys_get_temp_dir().'/uninest-ai-stub-'.bin2hex(random_bytes(4));
        mkdir(self::$dir);
        file_put_contents(self::$dir.'/router.php', <<<'PHP'
            <?php
            $path = parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH);
            if ($path === '/health') { header('Content-Type: application/json'); echo '{"status":"ok"}'; return; }
            if ($path === '/landed') { touch(__DIR__.'/followed-redirect'); echo 'you should never see this'; return; }
            if (str_starts_with($path, '/rag/documents/') || $path === '/rag/ask') {
                // Pretend to be a hijacked service that tries to bounce the PDF somewhere else.
                header('Location: http://'.$_SERVER['HTTP_HOST'].'/landed', true, 307); return;
            }
            http_response_code(404);
            PHP);

        $socket = stream_socket_server('tcp://127.0.0.1:0');
        self::$port = (int) substr(strrchr(stream_socket_get_name($socket, false), ':'), 1);
        fclose($socket);

        self::$server = new Process([PHP_BINARY, '-S', '127.0.0.1:'.self::$port, self::$dir.'/router.php']);
        self::$server->start();
        $deadline = microtime(true) + 5;
        while (microtime(true) < $deadline && ! @fsockopen('127.0.0.1', self::$port)) {
            usleep(50_000);
        }
    }

    public static function tearDownAfterClass(): void
    {
        self::$server?->stop(1);
        @unlink(self::$dir.'/router.php');
        @unlink(self::$dir.'/followed-redirect');
        @rmdir(self::$dir);
    }

    protected function setUp(): void
    {
        parent::setUp();
        Http::allowStrayRequests();  // real local requests on purpose
        config(['services.uninest_ai.url' => 'http://127.0.0.1:'.self::$port]);
    }

    public function test_a_redirect_is_never_followed(): void
    {
        $pdf = tempnam(sys_get_temp_dir(), 'pdf');
        file_put_contents($pdf, DocumentTest::pdfBytes());

        try {
            (new AiServiceClient)->indexDocument('0f8b2f7e-1d2c-4c5e-9a0b-6d7e8f9a0b1c', $pdf, 'a.pdf');
            $this->fail('A redirect must not be treated as success');
        } catch (AiServiceException $exception) {
            $this->assertSame(['ai_bad_response', 307], [$exception->errorCode, $exception->status]);
        } finally {
            unlink($pdf);
        }

        $this->assertFileDoesNotExist(self::$dir.'/followed-redirect');
    }

    public function test_a_redirected_question_is_never_followed(): void
    {
        try {
            (new AiServiceClient)->ask(['0f8b2f7e-1d2c-4c5e-9a0b-6d7e8f9a0b1c'], 'Where does this go?');
            $this->fail('A redirect must not be treated as an answer');
        } catch (AiServiceException $exception) {
            $this->assertSame(['ai_bad_response', 307], [$exception->errorCode, $exception->status]);
        }

        $this->assertFileDoesNotExist(self::$dir.'/followed-redirect');
    }

    public function test_proxy_settings_in_the_environment_are_ignored(): void
    {
        $previous = [getenv('HTTP_PROXY'), getenv('http_proxy')];
        putenv('HTTP_PROXY=http://127.0.0.1:9');  // nothing listens on port 9; a proxied request would fail
        putenv('http_proxy=http://127.0.0.1:9');
        $_SERVER['HTTP_PROXY'] = 'http://127.0.0.1:9';

        try {
            $this->assertTrue((new AiServiceClient)->health());
        } finally {
            putenv($previous[0] === false ? 'HTTP_PROXY' : 'HTTP_PROXY='.$previous[0]);
            putenv($previous[1] === false ? 'http_proxy' : 'http_proxy='.$previous[1]);
            unset($_SERVER['HTTP_PROXY']);
        }
    }
}
