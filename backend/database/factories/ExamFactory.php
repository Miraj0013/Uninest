<?php

namespace Database\Factories;

use App\Enums\ExamFormat;
use App\Enums\ExamVisibility;
use App\Models\Exam;
use App\Models\User;
use Illuminate\Database\Eloquent\Factories\Factory;

/**
 * A public MCQ exam. withQuestions() adds two MCQs (2 + 3 marks, correct option 1)
 * and, for mixed/cq exams, one CQ (5 marks).
 *
 * @extends Factory<Exam>
 */
class ExamFactory extends Factory
{
    public function definition(): array
    {
        return [
            'user_id' => User::factory(),
            'title' => fake()->sentence(4),
            'format' => ExamFormat::Mcq,
            'visibility' => ExamVisibility::Public,
            'source' => 'user',
            'duration_minutes' => 30,
            'published' => true,
        ];
    }

    public function private(): static
    {
        return $this->state(['visibility' => ExamVisibility::Private]);
    }

    public function withQuestions(): static
    {
        return $this->afterCreating(function (Exam $exam) {
            $exam->questions()->createMany([
                ['position' => 1, 'type' => 'mcq', 'prompt' => '2 + 2 = ?', 'options' => ['3', '4', '5'], 'correct_option' => 1, 'marks' => 2, 'explanation' => 'Basic addition.'],
                ['position' => 2, 'type' => 'mcq', 'prompt' => 'Capital of Bangladesh?', 'options' => ['Khulna', 'Dhaka'], 'correct_option' => 1, 'marks' => 3],
            ]);
            if ($exam->format !== ExamFormat::Mcq) {
                $exam->questions()->create(['position' => 3, 'type' => 'cq', 'prompt' => 'Explain recursion.', 'model_answer' => 'A function calling itself.', 'marks' => 5]);
            }
        });
    }
}
