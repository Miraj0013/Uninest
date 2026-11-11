<?php

namespace Database\Factories;

use App\Enums\DocumentStatus;
use App\Enums\DocumentVisibility;
use App\Models\Document;
use App\Models\User;
use Illuminate\Database\Eloquent\Factories\Factory;
use Illuminate\Support\Str;

/**
 * Database rows only: no file is written. Tests that need the file on disk
 * upload through the API (or put a file at stored_path themselves).
 *
 * @extends Factory<Document>
 */
class DocumentFactory extends Factory
{
    public function definition(): array
    {
        return [
            'user_id' => User::factory(),
            'original_name' => fake()->word().'.pdf',
            'title' => null,
            'stored_path' => fn (array $attributes) => 'documents/'.$attributes['user_id'].'/'.Str::uuid().'.pdf',
            'mime_type' => 'application/pdf',
            'size_bytes' => 1024,
            'sha256' => hash('sha256', Str::random(32)),
            'ai_document_id' => fn () => (string) Str::uuid(),
            'status' => DocumentStatus::Uploaded,
            'visibility' => DocumentVisibility::Private,  // like documents from before 10a; use shared() for shared ones
        ];
    }

    public function shared(): static
    {
        return $this->state(['visibility' => DocumentVisibility::Shared]);
    }

    /** An indexed document (as if IndexDocument had succeeded). */
    public function ready(): static
    {
        return $this->state([
            'status' => DocumentStatus::Ready,
            'page_count' => 3,
            'chunk_count' => 7,
            'pages_without_text' => [],
            'indexed_at' => now()->subDay(),
        ]);
    }
}
