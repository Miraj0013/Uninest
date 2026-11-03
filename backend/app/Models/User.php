<?php

namespace App\Models;

// use Illuminate\Contracts\Auth\MustVerifyEmail;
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

    /** Stored PDF paths remembered between the "deleting" and "deleted" events. */
    protected array $documentPathsToDelete = [];

    /**
     * The database removes a user's document rows by cascade, but not their PDF
     * files. Remember the paths before the delete and remove the files only after
     * the delete succeeded and is committed: if the delete fails, is cancelled, or
     * an enclosing transaction rolls back, the files stay.
     */
    protected static function booted(): void
    {
        static::deleting(function (User $user) {
            $user->documentPathsToDelete = $user->documents()->pluck('stored_path')->all();
        });

        static::deleted(function (User $user) {
            $paths = $user->documentPathsToDelete;
            $user->documentPathsToDelete = [];

            // Runs immediately when no transaction is open; otherwise only after COMMIT.
            DB::afterCommit(fn () => app(DocumentStorage::class)->deleteFiles($paths));
        });
    }

    /** @return HasMany<Document, $this> */
    public function documents(): HasMany
    {
        return $this->hasMany(Document::class);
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
