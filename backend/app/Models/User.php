<?php

namespace App\Models;

// use Illuminate\Contracts\Auth\MustVerifyEmail;
use App\Enums\DocumentVisibility;
use App\Services\DocumentStorage;
use Database\Factories\UserFactory;
use Illuminate\Database\Eloquent\Attributes\Fillable;
use Illuminate\Database\Eloquent\Attributes\Hidden;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Relations\HasMany;
use Illuminate\Foundation\Auth\User as Authenticatable;
use Illuminate\Support\Facades\DB;
use Illuminate\Notifications\Notifiable;
use Laravel\Sanctum\HasApiTokens;

#[Fillable(['name', 'email', 'password'])]
#[Hidden(['password', 'remember_token'])]
class User extends Authenticatable
{
    /** @use HasFactory<UserFactory> */
    use HasApiTokens, HasFactory, Notifiable;

    /** The user's PRIVATE documents, remembered between the "deleting" and "deleted" events. */
    protected array $privateDocumentsToDelete = [];

    /**
     * Deleting an account (Milestone 10a):
     * - SHARED documents stay for other students; the database sets their user_id to
     *   NULL (anonymous uploader). Their files and AI indexes are kept.
     * - PRIVATE documents are deleted: their rows here, their PDF files and AI indexes
     *   only after the delete is committed.
     * The private documents are remembered before the user row goes and removed after it
     * is gone, so if the delete fails, is cancelled, or an enclosing transaction rolls
     * back, everything stays.
     */
    protected static function booted(): void
    {
        static::deleting(function (User $user) {
            $user->privateDocumentsToDelete = $user->documents()
                ->where('visibility', DocumentVisibility::Private->value)
                ->get(['id', 'stored_path', 'ai_document_id'])
                ->all();
        });

        static::deleted(function (User $user) {
            $documents = collect($user->privateDocumentsToDelete);
            $user->privateDocumentsToDelete = [];
            if ($documents->isEmpty()) {
                return;
            }

            // Their user_id is NULL now (ON DELETE SET NULL); remove the rows by ID.
            Document::query()->whereKey($documents->pluck('id'))->delete();
            $paths = $documents->pluck('stored_path')->all();

            // Runs immediately when no transaction is open; otherwise only after COMMIT.
            DB::afterCommit(fn () => app(DocumentStorage::class)->deleteFiles($paths));
            DocumentStorage::queueIndexDeletion($documents->pluck('ai_document_id')->all());  // also waits for COMMIT
        });
    }

    /** @return HasMany<Document, $this> */
    public function documents(): HasMany
    {
        return $this->hasMany(Document::class);
    }

    /** @return HasMany<Question, $this> */
    public function questions(): HasMany
    {
        return $this->hasMany(Question::class);
    }

    public function posts(): HasMany
    {
        return $this->hasMany(Post::class);
    }

    public function exams(): HasMany
    {
        return $this->hasMany(Exam::class);
    }

    public function examAttempts(): HasMany
    {
        return $this->hasMany(ExamAttempt::class);
    }

    /**
     * Get the attributes that should be cast.
     *
     * @return array<string, string>
     */
    protected function casts(): array
    {
        return [
            'email_verified_at' => 'datetime',
            'password' => 'hashed',
        ];
    }
}
