<?php

return [

    /*
    |--------------------------------------------------------------------------
    | Cross-Origin Resource Sharing (CORS) Configuration
    |--------------------------------------------------------------------------
    |
    | Here you may configure your settings for cross-origin resource sharing
    | or "CORS". This determines what cross-origin operations may execute
    | in web browsers. You are free to adjust these settings as needed.
    |
    | To learn more: https://developer.mozilla.org/en-US/docs/Web/HTTP/CORS
    |
    */

    'paths' => ['api/*', 'sanctum/csrf-cookie'],

    'allowed_methods' => ['*'],

    // Only the React SPA may call the API from a browser. With credentials (cookies)
    // browsers reject '*', so the exact origin is required.
    'allowed_origins' => [env('FRONTEND_URL', 'http://localhost:5173')],

    'allowed_origins_patterns' => [],

    'allowed_headers' => ['*'],

    // Lets the SPA read the download filename (it runs on another port, i.e. another origin).
    'exposed_headers' => ['Content-Disposition'],

    'max_age' => 0,

    // Required for Sanctum's cookie-based SPA authentication.
    'supports_credentials' => true,

];
