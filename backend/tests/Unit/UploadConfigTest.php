<?php

namespace Tests\Unit;

use PHPUnit\Framework\TestCase;

/**
 * Keeps the project-local PHP upload settings and the 20 MiB app limit in sync.
 * (Real 19/21 MiB uploads through serve.sh are checked manually over HTTP.)
 */
class UploadConfigTest extends TestCase
{
    private function backendPath(string $relative): string
    {
        return dirname(__DIR__, 2).'/'.$relative;
    }

    public function test_uploads_ini_allows_20_mib_files_with_room_for_form_data(): void
    {
        $ini = parse_ini_file($this->backendPath('php/uploads.ini'));

        $this->assertSame('20M', $ini['upload_max_filesize']);
        $this->assertSame('25M', $ini['post_max_size']);
    }

    public function test_app_limit_matches_php_limit(): void
    {
        $config = require $this->backendPath('config/uninest.php');

        $this->assertSame(20 * 1024, $config['max_upload_kb']);  // 20 MiB, same as upload_max_filesize
    }

    public function test_serve_script_is_executable_and_uses_an_absolute_scan_dir(): void
    {
        $script = $this->backendPath('serve.sh');

        $this->assertTrue(is_executable($script), 'serve.sh must be executable');
        $contents = file_get_contents($script);
        $this->assertStringContainsString('export PHP_INI_SCAN_DIR="${PHP_INI_SCAN_DIR:-}:${backend_dir}/php"', $contents);
        $this->assertStringContainsString('backend_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"', $contents);
        $this->assertStringContainsString('exec php artisan serve', $contents);
    }
}
