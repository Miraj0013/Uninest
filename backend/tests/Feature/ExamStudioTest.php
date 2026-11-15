<?php

namespace Tests\Feature;

use App\Enums\ExamFormat;
use App\Models\Exam;
use App\Models\User;
use App\Services\ExamGrader;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

class ExamStudioTest extends TestCase
{
    use RefreshDatabase;

    private function payload(array $overrides = []): array
    {
        return array_merge([
            'title' => 'Algorithms quiz', 'description' => 'Week 3', 'format' => 'mixed', 'visibility' => 'public',
            'duration_minutes' => 20,
            'questions' => [
                ['type' => 'mcq', 'prompt' => 'Big-O of binary search?', 'options' => ['O(n)', 'O(log n)'], 'correct_option' => 1, 'marks' => 2, 'explanation' => 'Halves each step.'],
                ['type' => 'cq', 'prompt' => 'Explain merge sort.', 'model_answer' => 'Divide and conquer.', 'marks' => 5],
            ],
        ], $overrides);
    }

    public function test_author_creates_an_exam_and_sees_answers_but_others_do_not(): void
    {
        $author = User::factory()->create();
        $id = $this->actingAs($author)->postJson('/api/exams', $this->payload())->assertCreated()
            ->assertJsonPath('data.total_marks', 7)->assertJsonPath('data.question_count', 2)
            ->assertJsonPath('data.questions.0.correct_option', 1)->json('data.id');

        $this->actingAs(User::factory()->create())->getJson("/api/exams/{$id}")->assertOk()
            ->assertJsonPath('data.is_owner', false)->assertJsonMissingPath('data.questions');
        $this->actingAs(User::factory()->create())->getJson('/api/exams')->assertJsonPath('data.0.id', $id);
    }

    public function test_validation_checks_format_options_and_correct_answer(): void
    {
        $user = User::factory()->create();
        $mcqOnly = $this->payload(['format' => 'mcq']);
        $this->actingAs($user)->postJson('/api/exams', $mcqOnly)->assertStatus(422)->assertJsonValidationErrors('questions.1.type');

        $bad = $this->payload(['questions' => [
            ['type' => 'mcq', 'prompt' => 'Q', 'options' => ['only one'], 'correct_option' => 0, 'marks' => 1],
            ['type' => 'mcq', 'prompt' => 'Q', 'options' => ['a', 'b'], 'correct_option' => 2, 'marks' => 1],
        ]]);
        $this->actingAs($user)->postJson('/api/exams', $bad)->assertStatus(422)
            ->assertJsonValidationErrors(['questions.0.options', 'questions.1.correct_option']);
        $this->actingAs($user)->postJson('/api/exams', $this->payload(['questions' => []]))->assertStatus(422);
    }

    public function test_private_exams_are_invisible_to_others(): void
    {
        $exam = Exam::factory()->private()->withQuestions()->create();
        $other = User::factory()->create();
        $this->actingAs($other)->getJson("/api/exams/{$exam->id}")->assertNotFound();
        $this->actingAs($other)->postJson("/api/exams/{$exam->id}/attempts")->assertNotFound();
        $this->actingAs($other)->getJson("/api/exams/{$exam->id}/leaderboard")->assertNotFound();
        $this->actingAs($other)->deleteJson("/api/exams/{$exam->id}")->assertNotFound();
        $this->actingAs($other)->getJson('/api/exams')->assertJsonCount(0, 'data');
        $this->actingAs($exam->user)->getJson('/api/exams?scope=mine')->assertJsonCount(1, 'data');
    }

    public function test_taking_an_exam_hides_answers_until_submit_then_marks_mcq_and_waits_for_cq(): void
    {
        $exam = Exam::factory()->withQuestions()->create(['format' => ExamFormat::Mixed]);
        $student = User::factory()->create(['name' => 'Bob']);

        $attempt = $this->actingAs($student)->postJson("/api/exams/{$exam->id}/attempts")->assertCreated()->json('data');
        $this->assertSame('in_progress', $attempt['status']);
        $this->assertSame(10, $attempt['max_score']);
        $this->assertArrayNotHasKey('correct_option', $attempt['questions'][0]);
        [$q1, $q2, $q3] = array_column($attempt['questions'], 'id');

        // Resuming returns the same attempt with saved answers.
        $this->actingAs($student)->putJson("/api/attempts/{$attempt['id']}/answers", ['answers' => [['question_id' => $q1, 'selected_option' => 1]]])->assertOk();
        $this->actingAs($student)->postJson("/api/exams/{$exam->id}/attempts")->assertOk()
            ->assertJsonPath('data.id', $attempt['id'])->assertJsonPath('data.questions.0.selected_option', 1);

        $review = $this->actingAs($student)->postJson("/api/attempts/{$attempt['id']}/submit", ['answers' => [
            ['question_id' => $q2, 'selected_option' => 0],
            ['question_id' => $q3, 'text_answer' => 'A function that calls itself.'],
        ]])->assertOk()->json('data');

        $this->assertSame('submitted', $review['status']);  // the CQ waits for AI marking
        $this->assertSame(2, $review['score']);
        $this->assertSame([2, 0, null], array_column($review['questions'], 'awarded_marks'));
        $this->assertSame(1, $review['questions'][0]['correct_option']);
        $this->assertSame('Basic addition.', $review['questions'][0]['explanation']);

        $this->actingAs($student)->postJson("/api/attempts/{$attempt['id']}/submit")->assertStatus(409);
        $this->actingAs($student)->postJson("/api/exams/{$exam->id}/attempts")->assertStatus(409)->assertJsonPath('attempt_id', $attempt['id']);
        $this->assertSame('exam_attempt', $exam->user->notifications()->first()->data['kind']);
    }

    public function test_mcq_only_attempt_is_graded_at_once_and_empty_answers_get_zero(): void
    {
        $exam = Exam::factory()->withQuestions()->create();
        $student = User::factory()->create();
        $id = $this->actingAs($student)->postJson("/api/exams/{$exam->id}/attempts")->json('data.id');
        $this->actingAs($student)->postJson("/api/attempts/{$id}/submit", ['answers' => []])->assertOk()
            ->assertJsonPath('data.status', 'graded')->assertJsonPath('data.score', 0);
    }

    public function test_the_timer_is_enforced_by_the_server(): void
    {
        $exam = Exam::factory()->withQuestions()->create(['duration_minutes' => 10]);
        $student = User::factory()->create();
        $attempt = $this->actingAs($student)->postJson("/api/exams/{$exam->id}/attempts")->json('data');
        $q1 = $attempt['questions'][0]['id'];
        $this->actingAs($student)->putJson("/api/attempts/{$attempt['id']}/answers", ['answers' => [['question_id' => $q1, 'selected_option' => 1]]]);

        $this->travel(10 * 60 + ExamGrader::GRACE_SECONDS - 5)->seconds();
        $this->actingAs($student)->putJson("/api/attempts/{$attempt['id']}/answers", ['answers' => []])->assertOk();  // within the grace period

        $this->travel(10)->seconds();
        $this->actingAs($student)->putJson("/api/attempts/{$attempt['id']}/answers", ['answers' => [['question_id' => $q1, 'selected_option' => 0]]])
            ->assertStatus(409)->assertJsonPath('data.status', 'graded')->assertJsonPath('data.score', 2);  // the answer saved in time counts
    }

    public function test_others_cannot_see_or_change_your_attempt(): void
    {
        $exam = Exam::factory()->withQuestions()->create();
        $id = $this->actingAs(User::factory()->create())->postJson("/api/exams/{$exam->id}/attempts")->json('data.id');
        $other = User::factory()->create();
        $this->actingAs($other)->getJson("/api/attempts/{$id}")->assertNotFound();
        $this->actingAs($other)->postJson("/api/attempts/{$id}/submit")->assertNotFound();
    }

    public function test_leaderboard_ranks_by_score_then_time_and_finishes_expired_attempts(): void
    {
        $exam = Exam::factory()->withQuestions()->create();
        $make = function (string $name, array $choices, int $after) use ($exam) {
            $user = User::factory()->create(['name' => $name]);
            $attempt = $this->actingAs($user)->postJson("/api/exams/{$exam->id}/attempts")->json('data');
            $answers = array_map(fn ($q, $c) => ['question_id' => $q['id'], 'selected_option' => $c], $attempt['questions'], $choices);
            $this->travel($after)->seconds();
            $this->actingAs($user)->postJson("/api/attempts/{$attempt['id']}/submit", ['answers' => $answers]);

            return $user;
        };
        $make('Slow full', [1, 1], 300);
        $make('Fast full', [1, 1], 60);
        $make('Half', [1, 0], 10);
        $late = User::factory()->create(['name' => 'Timed out']);
        $this->actingAs($late)->postJson("/api/exams/{$exam->id}/attempts");
        $this->travel(31)->minutes();

        $board = $this->actingAs($late)->getJson("/api/exams/{$exam->id}/leaderboard")->assertOk()->json('data');
        $this->assertSame(['Fast full', 'Slow full', 'Half', 'Timed out'], array_column(array_column($board, 'user'), 'name'));
        $this->assertSame([5, 5, 2, 0], array_column($board, 'score'));
        $this->assertTrue($board[3]['is_me']);
    }

    public function test_questions_lock_once_others_have_taken_the_exam(): void
    {
        $author = User::factory()->create();
        $id = $this->actingAs($author)->postJson('/api/exams', $this->payload())->json('data.id');
        $this->actingAs($author)->putJson("/api/exams/{$id}", $this->payload(['title' => 'Renamed']))->assertOk()->assertJsonPath('data.title', 'Renamed');

        $this->actingAs(User::factory()->create())->postJson("/api/exams/{$id}/attempts")->assertCreated();
        $changed = $this->payload(['title' => 'Again']);
        $changed['questions'][0]['marks'] = 9;
        $this->actingAs($author)->putJson("/api/exams/{$id}", $changed)->assertStatus(409);
        $this->actingAs($author)->putJson("/api/exams/{$id}", $this->payload(['title' => 'Again', 'visibility' => 'private']))->assertOk()
            ->assertJsonPath('data.title', 'Again')->assertJsonPath('data.attempts_count', 1);
        $this->actingAs(User::factory()->create())->putJson("/api/exams/{$id}", $this->payload())->assertNotFound();  // now private
    }

    public function test_my_attempts_list(): void
    {
        $exam = Exam::factory()->withQuestions()->create(['title' => 'Quiz 1']);
        $me = User::factory()->create();
        $this->actingAs($me)->postJson("/api/exams/{$exam->id}/attempts");
        $this->actingAs($me)->getJson('/api/attempts')->assertJsonPath('data.0.exam.title', 'Quiz 1')->assertJsonPath('data.0.status', 'in_progress');
        $this->actingAs($me)->getJson('/api/exams?scope=taken')->assertJsonCount(1, 'data')->assertJsonPath('data.0.my_attempt.status', 'in_progress');
    }
}
