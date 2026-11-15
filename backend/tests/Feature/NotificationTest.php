<?php

namespace Tests\Feature;

use App\Models\User;
use App\Notifications\ActivityNotification;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

class NotificationTest extends TestCase
{
    use RefreshDatabase;

    public function test_list_mark_one_and_mark_all_read(): void
    {
        $user = User::factory()->create();
        $user->notify(new ActivityNotification('post_comment', 'Bob commented', '/posts/1'));
        $user->notify(new ActivityNotification('exam_attempt', 'Cara finished', '/exams/2'));
        $other = User::factory()->create();
        $other->notify(new ActivityNotification('post_comment', 'secret', '/posts/9'));

        $list = $this->actingAs($user)->getJson('/api/notifications')->assertOk()->assertJsonPath('unread_count', 2)->assertJsonCount(2, 'data');
        $list->assertJsonPath('data.0.read', false)->assertJsonStructure(['data' => [['id', 'kind', 'title', 'url', 'read', 'created_at']]]);

        $this->actingAs($user)->postJson('/api/notifications/'.$list->json('data.0.id').'/read')->assertJsonPath('unread_count', 1);
        $this->actingAs($user)->postJson('/api/notifications/'.$other->notifications()->first()->id.'/read')->assertNotFound();
        $this->actingAs($user)->postJson('/api/notifications/read-all')->assertJsonPath('unread_count', 0);
        $this->assertSame(1, $other->unreadNotifications()->count());
    }
}
