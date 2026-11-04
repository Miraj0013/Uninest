<?php

namespace Tests;

use Illuminate\Foundation\Testing\TestCase as BaseTestCase;
use Illuminate\Support\Facades\Http;

abstract class TestCase extends BaseTestCase
{
    protected function setUp(): void
    {
        parent::setUp();

        // No test may reach a real server (e.g. the AI service) by accident: every
        // outgoing HTTP request must be faked with Http::fake(). Real-HTTP tests opt out.
        Http::preventStrayRequests();
    }
}
