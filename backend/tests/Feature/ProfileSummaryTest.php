<?php

namespace Tests\Feature;

use App\Http\Controllers\ProfileController;
use App\Models\Document;
use App\Models\Exam;
use App\Models\Post;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

class ProfileSummaryTest extends TestCase
{
    use RefreshDatabase;

    public function test_counts_average_and_activity_calendar_only_for_me(): void
    {
        $me = User::factory()->create(['name' => 'Ada']);
        Document::factory()->ready()->shared()->create(['user_id' => $me->id]);
        Document::factory()->create(['user_id' => $me->id]);  // private, not indexed
        $post = Post::factory()->for($me)->create();
        $other = User::factory()->create();
        $this->actingAs($other)->postJson("/api/posts/{$post->id}/vote", ['value' => 1]);
        $this->actingAs($me)->postJson("/api/posts/{$post->id}/comments", ['body' => 'hi']);

        $exam = Exam::factory()->withQuestions()->create(['title' => 'Quiz']);  // 2 + 3 marks, both answer index 1
        $attempt = $this->actingAs($me)->postJson("/api/exams/{$exam->id}/attempts")->json('data');
        $this->actingAs($me)->postJson("/api/attempts/{$attempt['id']}/submit", ['answers' => [
            ['question_id' => $attempt['questions'][0]['id'], 'selected_option' => 1],
        ]]);
        Post::factory()->create();  // someone else's activity is not counted

        $data = $this->actingAs($me)->getJson('/api/me/summary')->assertOk()->json('data');
        $this->assertSame('Ada', $data['name']);
        $this->assertSame(['total' => 2, 'shared' => 1, 'ready' => 1], $data['uploads']);
        $this->assertSame(['created' => 0, 'taken' => 1, 'average_percent' => 40], $data['exams']);
        $this->assertSame(['posts' => 1, 'comments' => 1, 'votes_received' => 1], $data['community']);
        $this->assertCount(ProfileController::ACTIVITY_DAYS, $data['activity']);
        $today = end($data['activity']);
        $this->assertSame(now()->toDateString(), $today['date']);
        $this->assertSame(5, $today['count']);  // 2 uploads + 1 post + 1 comment + 1 finished exam
        $this->assertSame('Quiz', $data['recent_attempts'][0]['exam']['title']);
    }

    public function test_the_calendar_length_can_be_a_year(): void
    {
        $me = User::factory()->create();
        $this->actingAs($me)->getJson('/api/me/summary?days=371')->assertOk()->assertJsonCount(371, 'data.activity');
        $this->actingAs($me)->getJson('/api/me/summary?days=5000')->assertStatus(422);
    }

    public function test_requires_login(): void
    {
        $this->getJson('/api/me/summary')->assertUnauthorized();
    }
}
