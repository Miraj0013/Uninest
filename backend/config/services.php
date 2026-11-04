<?php

return [

    /*
    |--------------------------------------------------------------------------
    | Third Party Services
    |--------------------------------------------------------------------------
    |
    | This file is for storing the credentials for third party services such
    | as Resend, Postmark, AWS, and more. This file provides the de facto
    | location for this type of information, allowing packages to have
    | a conventional file to locate the various service credentials.
    |
    */

    'postmark' => [
        'key' => env('POSTMARK_API_KEY'),
    ],

    'resend' => [
        'key' => env('RESEND_API_KEY'),
    ],

    'ses' => [
        'key' => env('AWS_ACCESS_KEY_ID'),
        'secret' => env('AWS_SECRET_ACCESS_KEY'),
        'region' => env('AWS_DEFAULT_REGION', 'us-east-1'),
    ],

    'slack' => [
        'notifications' => [
            'bot_user_oauth_token' => env('SLACK_BOT_USER_OAUTH_TOKEN'),
            'channel' => env('SLACK_BOT_USER_DEFAULT_CHANNEL'),
        ],
    ],

    /*
    | UniNest AI service (FastAPI, ../ai-service). Local only: AiServiceClient refuses
    | anything but http://127.0.0.1, http://localhost or http://[::1].
    | 8011 = scripts/rag_mock_server.py (fake AI, default during development), 8001 = real service.
    |
    | Timeouts must stay ordered: index_timeout (300) < IndexDocument::$timeout and
    | `queue:work --timeout=330` < DB_QUEUE_RETRY_AFTER (400). See backend/README.md.
    */
    'uninest_ai' => [
        'url' => env('UNINEST_AI_URL', 'http://127.0.0.1:8011'),
        'connect_timeout' => (int) env('UNINEST_AI_CONNECT_TIMEOUT', 5),
        'index_timeout' => (int) env('UNINEST_AI_INDEX_TIMEOUT', 300),
        'ask_timeout' => (int) env('UNINEST_AI_ASK_TIMEOUT', 300),
        'health_timeout' => 3,
    ],

];
