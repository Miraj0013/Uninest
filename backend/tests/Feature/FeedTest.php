<?php

namespace Tests\Feature;

use App\Models\Comment;
use App\Models\Post;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

class FeedTest extends TestCase
{
    use RefreshDatabase;

    public function test_feed_requires_login(): void
    {
        $this->getJson('/api/posts')->assertUnauthorized();
    }

    public function test_create_list_and_show_a_post(): void
    {
        $ada = User::factory()->create(['name' => 'Ada']);
        $this->actingAs($ada)->postJson('/api/posts', ['title' => '  How I study graphs ', 'body' => str_repeat('x', 500)])
            ->assertCreated()->assertJsonPath('data.title', 'How I study graphs')->assertJsonPath('data.author.name', 'Ada');

        $list = $this->actingAs(User::factory()->create())->getJson('/api/posts')->assertOk();
        $list->assertJsonPath('data.0.truncated', true)->assertJsonPath('data.0.is_owner', false)->assertJsonPath('meta.total', 1);
        $this->assertSame(403, strlen($list->json('data.0.body')));  // 400 characters + "..."
        $list->assertJsonMissingPath('data.0.author.email');
    }

    public function test_only_the_author_can_edit_or_delete(): void
    {
        $post = Post::factory()->create();
        $other = User::factory()->create();
        $this->actingAs($other)->putJson("/api/posts/{$post->id}", ['title' => 'x', 'body' => 'y'])->assertForbidden();
        $this->actingAs($other)->deleteJson("/api/posts/{$post->id}")->assertForbidden();
        $this->actingAs($post->user)->putJson("/api/posts/{$post->id}", ['title' => 'New', 'body' => 'Body'])->assertOk()->assertJsonPath('data.title', 'New');
        $this->actingAs($post->user)->deleteJson("/api/posts/{$post->id}")->assertNoContent();
        $this->assertModelMissing($post);
    }

    public function test_votes_add_up_change_and_can_be_removed_but_not_on_your_own_post(): void
    {
        $post = Post::factory()->create();
        [$a, $b] = User::factory()->count(2)->create();
        $this->actingAs($a)->postJson("/api/posts/{$post->id}/vote", ['value' => 1])->assertJsonPath('data.score', 1);
        $this->actingAs($b)->postJson("/api/posts/{$post->id}/vote", ['value' => 1])->assertJsonPath('data.score', 2);
        $this->actingAs($b)->postJson("/api/posts/{$post->id}/vote", ['value' => -1])->assertJsonPath('data.score', 0);
        $this->actingAs($a)->postJson("/api/posts/{$post->id}/vote", ['value' => 0])->assertJsonPath('data.score', -1);
        $this->actingAs($post->user)->postJson("/api/posts/{$post->id}/vote", ['value' => 1])->assertStatus(422);
        $this->actingAs($b)->getJson("/api/posts/{$post->id}")->assertJsonPath('data.my_vote', -1)->assertJsonPath('data.score', -1);
        $this->actingAs($b)->getJson('/api/posts?sort=top')->assertOk()->assertJsonPath('data.0.score', -1);
    }

    public function test_comments_thread_and_notify_the_post_author_and_the_replied_to_student(): void
    {
        $post = Post::factory()->create(['title' => 'Exam tips']);
        [$bob, $cara] = User::factory()->count(2)->create();

        $first = $this->actingAs($bob)->postJson("/api/posts/{$post->id}/comments", ['body' => 'Nice!'])->assertCreated()->json('data');
        $this->actingAs($cara)->postJson("/api/posts/{$post->id}/comments", ['body' => 'Agreed', 'parent_id' => $first['id']])
            ->assertCreated()->assertJsonPath('data.parent_id', $first['id']);

        $this->assertSame(2, $post->user->notifications()->count());  // two comments on their post
        $reply = $bob->notifications()->first();
        $this->assertSame('comment_reply', $reply->data['kind']);
        $this->assertSame(['actor' => $cara->name, 'subject' => 'Exam tips'], $reply->data['params']);
        $this->assertStringStartsWith("/posts/{$post->id}#comment-", $reply->data['url']);

        $comments = $this->actingAs($bob)->getJson("/api/posts/{$post->id}")->assertJsonPath('data.comments_count', 2)->json('data.comments');
        $this->assertSame([null, $first['id']], array_column($comments, 'parent_id'));
    }

    public function test_reply_must_target_a_comment_of_the_same_post(): void
    {
        $post = Post::factory()->create();
        $elsewhere = Comment::query()->forceCreate(['post_id' => Post::factory()->create()->id, 'user_id' => $post->user_id, 'body' => 'x']);
        $this->actingAs($post->user)->postJson("/api/posts/{$post->id}/comments", ['body' => 'hi', 'parent_id' => $elsewhere->id])
            ->assertStatus(422)->assertJsonValidationErrors('parent_id');
    }

    public function test_deleting_a_comment_with_replies_keeps_the_thread(): void
    {
        $post = Post::factory()->create();
        $bob = User::factory()->create();
        $parent = $this->actingAs($bob)->postJson("/api/posts/{$post->id}/comments", ['body' => 'root'])->json('data.id');
        $child = $this->actingAs($post->user)->postJson("/api/posts/{$post->id}/comments", ['body' => 'reply', 'parent_id' => $parent])->json('data.id');

        $this->actingAs($post->user)->deleteJson("/api/comments/{$parent}")->assertForbidden();
        $this->actingAs($bob)->deleteJson("/api/comments/{$parent}")->assertNoContent();
        $this->assertDatabaseHas('comments', ['id' => $parent, 'body' => '[deleted]', 'user_id' => null]);
        $this->actingAs($post->user)->deleteJson("/api/comments/{$child}")->assertNoContent();
        $this->assertDatabaseMissing('comments', ['id' => $child]);
    }

    public function test_search_and_my_posts_filters(): void
    {
        $me = User::factory()->create();
        Post::factory()->for($me)->create(['title' => 'Dynamic programming notes']);
        Post::factory()->create(['title' => 'Graph theory', 'body' => 'BFS and DFS']);
        $this->actingAs($me)->getJson('/api/posts?search=dfs')->assertJsonCount(1, 'data')->assertJsonPath('data.0.title', 'Graph theory');
        $this->actingAs($me)->getJson('/api/posts?author=me')->assertJsonCount(1, 'data')->assertJsonPath('data.0.title', 'Dynamic programming notes');
        $this->actingAs($me)->getJson('/api/posts?search=100%25')->assertJsonCount(0, 'data');
    }
}
