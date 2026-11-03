<?php

namespace Database\Factories;

use App\Enums\DocumentStatus;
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
            'status' => DocumentStatus::Uploaded,
        ];
    }
}
