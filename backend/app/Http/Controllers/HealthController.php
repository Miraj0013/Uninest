<?php

namespace App\Http\Controllers;

use Illuminate\Http\JsonResponse;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Throwable;

class HealthController extends Controller
{
    /**
     * GET /api/health: is the API up and can it reach its database?
     *
     * Returns 200 when everything works, 503 when the database is unavailable.
     * The AI service is not checked here yet (Milestone 8e).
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

        $healthy = $database === 'ok';

        return response()->json([
            'status' => $healthy ? 'ok' : 'error',
            'service' => 'uninest-backend',
            'database' => $database,
        ], $healthy ? 200 : 503);
    }
}
