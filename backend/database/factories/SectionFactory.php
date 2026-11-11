<?php

namespace Database\Factories;

use App\Models\Course;
use App\Models\Section;
use App\Models\Teacher;
use Illuminate\Database\Eloquent\Factories\Factory;

/** @extends Factory<Section> */
class SectionFactory extends Factory
{
    public function definition(): array
    {
        return [
            'course_id' => Course::factory(),
            'teacher_id' => Teacher::factory(),
            'name' => strtoupper(fake()->unique()->lexify('?')),
        ];
    }
}
