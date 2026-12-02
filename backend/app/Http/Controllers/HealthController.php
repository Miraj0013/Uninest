<?php

namespace App\Http\Controllers;

use App\Exceptions\AiServiceException;
use App\Services\AiServiceClient;
use Illuminate\Http\JsonResponse;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Throwable;

class HealthController extends Controller
{
    /**
     * GET /api/health: is the API up and can it reach its database?
     *
     * Returns 200 when the database works, 503 when it doesn't. The AI service
     * is reported ("ok", "unavailable", "misconfigured") but doesn't change the
     * status code: uploads and downloads still work while it is down.
     */
    public function __invoke(): JsonResponse
    {
        try {
            DB::select('select 1');
            $database = 'ok';
        } catch (Throwable $exception) {
            Log::error('Health check: database unavailable', ['exception' => $exception->getMessage()]);
            $database = 'unavailable';
        }

        if (! config('uninest.ai_enabled')) {
            $aiService = 'disabled';
        } else {
            try {
                $aiService = app(AiServiceClient::class)->health() ? 'ok' : 'unavailable';
            } catch (AiServiceException) {
                $aiService = 'misconfigured';
            }
        }

        $healthy = $database === 'ok';

        return response()->json([
            'status' => $healthy ? 'ok' : 'error',
            'service' => 'uninest-backend',
            'database' => $database,
            'ai_service' => $aiService,
        ], $healthy ? 200 : 503);
    }
}
