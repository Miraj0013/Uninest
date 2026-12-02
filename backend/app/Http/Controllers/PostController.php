<?php

namespace App\Http\Controllers;

use App\Models\Comment;
use App\Models\Post;
use App\Models\PostVote;
use App\Models\User;
use App\Notifications\ActivityNotification;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Http\Response;
use Illuminate\Support\Facades\Gate;
use Illuminate\Support\Str;

/**
 * News feed: blog posts with votes and threaded comments (Codeforces-style).
 * Text is stored and returned as plain text; the SPA never renders it as HTML.
 */
class PostController extends Controller
{
    public const PER_PAGE = 15;

    public function index(Request $request): JsonResponse
    {
        $request->validate([
            'sort' => ['nullable', 'in:new,top'],
            'search' => ['nullable', 'string', 'max:100'],
            'course_id' => ['nullable', 'integer'],
            'author' => ['nullable', 'in:me'],
        ]);
        $userId = $request->user()->id;

        $posts = Post::query()
            ->with(['user:id,name', 'course:id,code,title'])
            ->withCount('comments')
            ->withSum('votes as score', 'value')
            ->when($request->filled('search'), function ($query) use ($request) {
                $like = '%'.addcslashes($request->string('search')->trim()->value(), '%_\\').'%';
                $query->where(fn ($q) => $q->where('title', 'like', $like)->orWhere('body', 'like', $like));
            })
            ->when($request->filled('course_id'), fn ($q) => $q->where('course_id', $request->integer('course_id')))
            ->when($request->input('author') === 'me', fn ($q) => $q->where('user_id', $userId))
            ->when($request->input('sort') === 'top', fn ($q) => $q->orderByDesc('score'))
            ->latest()->latest('id')
            ->paginate(self::PER_PAGE)->withQueryString();

        $myVotes = PostVote::query()->where('user_id', $userId)->whereIn('post_id', $posts->pluck('id'))->pluck('value', 'post_id');

        return response()->json([
            'data' => $posts->getCollection()->map(fn (Post $post) => $this->present($post, $userId, $myVotes[$post->id] ?? 0, excerpt: true)),
            'meta' => ['current_page' => $posts->currentPage(), 'last_page' => $posts->lastPage(), 'total' => $posts->total()],
        ]);
    }

    public function store(Request $request): JsonResponse
    {
        $post = $request->user()->posts()->create($this->validated($request));

        return response()->json(['data' => $this->present($this->load($post), $request->user()->id, 0)], 201);
    }

    public function show(Request $request, Post $post): JsonResponse
    {
        $userId = $request->user()->id;
        $myVote = (int) PostVote::query()->where('user_id', $userId)->where('post_id', $post->id)->value('value');
        $comments = $post->comments()->with('user:id,name')->oldest()->oldest('id')->get();

        return response()->json(['data' => [
            ...$this->present($this->load($post), $userId, $myVote),
            'comments' => $comments->map(fn (Comment $c) => self::presentComment($c, $userId)),
        ]]);
    }

    public function update(Request $request, Post $post): JsonResponse
    {
        Gate::authorize('update', $post);
        $post->update($this->validated($request));
        $userId = $request->user()->id;

        return response()->json(['data' => $this->present($this->load($post), $userId,
            (int) PostVote::query()->where('user_id', $userId)->where('post_id', $post->id)->value('value'))]);
    }

    public function destroy(Post $post): Response
    {
        Gate::authorize('delete', $post);
        $post->delete();

        return response()->noContent();
    }

    /** {value: 1 | -1 | 0}; 0 removes your vote. You can't vote on your own post. */
    public function vote(Request $request, Post $post): JsonResponse
    {
        $value = (int) $request->validate(['value' => ['required', 'integer', 'in:-1,0,1']])['value'];
        $user = $request->user();
        if ($post->user_id === $user->id) {
            return response()->json(['message' => "You can't vote on your own post."], 422);
        }
        if ($value === 0) {
            PostVote::query()->where('post_id', $post->id)->where('user_id', $user->id)->delete();
        } else {
            PostVote::query()->updateOrCreate(['post_id' => $post->id, 'user_id' => $user->id], ['value' => $value]);
        }

        return response()->json(['data' => ['score' => (int) $post->votes()->sum('value'), 'my_vote' => $value]]);
    }

    public function comment(Request $request, Post $post): JsonResponse
    {
        $data = $request->validate([
            'body' => ['required', 'string', 'max:5000'],
            'parent_id' => ['nullable', 'integer'],
        ]);
        $user = $request->user();
        $parent = null;
        if (isset($data['parent_id'])) {
            $parent = $post->comments()->find($data['parent_id']);  // must be a comment of THIS post
            if (! $parent) {
                return response()->json(['message' => 'The comment you are replying to no longer exists.', 'errors' => ['parent_id' => ['Not found.']]], 422);
            }
        }
        $comment = $post->comments()->create(['body' => trim($data['body']), 'parent_id' => $parent?->id, 'user_id' => $user->id]);
        $comment->load('user:id,name');

        $url = "/posts/{$post->id}#comment-{$comment->id}";
        $title = Str::limit($post->title, 60);
        $notified = [];
        if ($parent?->user && $parent->user_id !== $user->id) {
            $parent->user->notify(new ActivityNotification('comment_reply', "{$user->name} replied to your comment on \"{$title}\"", $url,
                ['actor' => $user->name, 'subject' => $title]));
            $notified[] = $parent->user_id;
        }
        if ($post->user && $post->user_id !== $user->id && ! in_array($post->user_id, $notified, true)) {
            $post->user->notify(new ActivityNotification('post_comment', "{$user->name} commented on your post \"{$title}\"", $url,
                ['actor' => $user->name, 'subject' => $title]));
        }

        return response()->json(['data' => self::presentComment($comment, $user->id)], 201);
    }

    /** A comment with replies keeps its place in the thread as "[deleted]"; one without replies is removed. */
    public function destroyComment(Comment $comment): Response
    {
        Gate::authorize('delete', $comment);
        if (Comment::query()->where('parent_id', $comment->id)->exists()) {
            $comment->forceFill(['body' => '[deleted]', 'user_id' => null])->save();
        } else {
            $comment->delete();
        }

        return response()->noContent();
    }

    private function validated(Request $request): array
    {
        $data = $request->validate([
            'title' => ['required', 'string', 'max:200'],
            'body' => ['required', 'string', 'max:20000'],
            'course_id' => ['nullable', 'integer', 'exists:courses,id'],
        ]);
        $data['title'] = trim($data['title']);

        return $data;
    }

    private function load(Post $post): Post
    {
        return $post->load(['user:id,name', 'course:id,code,title'])->loadCount('comments')->loadSum('votes as score', 'value');
    }

    public static function author(?User $user): ?array
    {
        return $user ? ['id' => $user->id, 'name' => $user->name] : null;
    }

    private function present(Post $post, int $userId, int $myVote, bool $excerpt = false): array
    {
        return [
            'id' => $post->id,
            'title' => $post->title,
            'body' => $excerpt ? Str::limit($post->body, 400) : $post->body,
            'truncated' => $excerpt && Str::length($post->body) > 400,
            'author' => self::author($post->user),
            'is_owner' => $post->user_id === $userId,
            'course' => $post->course ? $post->course->only(['id', 'code', 'title']) : null,
            'score' => (int) $post->score,
            'my_vote' => $myVote,
            'comments_count' => (int) $post->comments_count,
            'created_at' => $post->created_at?->toIso8601String(),
            'updated_at' => $post->updated_at?->toIso8601String(),
        ];
    }

    public static function presentComment(Comment $comment, int $userId): array
    {
        return [
            'id' => $comment->id,
            'parent_id' => $comment->parent_id,
            'body' => $comment->body,
            'author' => self::author($comment->user),
            'is_owner' => $comment->user_id !== null && $comment->user_id === $userId,
            'created_at' => $comment->created_at?->toIso8601String(),
        ];
    }
}
