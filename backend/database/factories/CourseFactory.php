<?php

namespace Database\Factories;

use App\Models\Course;
use Illuminate\Database\Eloquent\Factories\Factory;

/** @extends Factory<Course> */
class CourseFactory extends Factory
{
    public function definition(): array
    {
        return [
            'code' => 'CSE '.fake()->unique()->numberBetween(1000, 4999),
            'title' => ucfirst(fake()->words(3, true)),
        ];
    }
}
