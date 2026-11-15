<?php

namespace App\Models;

use App\Enums\ExamFormat;
use App\Enums\ExamVisibility;
use Database\Factories\ExamFactory;
use Illuminate\Database\Eloquent\Attributes\Fillable;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\HasMany;

/** A practice exam in Exam Studio. See the exam tables migration for the rules. */
#[Fillable(['title', 'description', 'course_id', 'format', 'visibility', 'source', 'duration_minutes', 'published'])]
class Exam extends Model
{
    /** @use HasFactory<ExamFactory> */
    use HasFactory;

    protected function casts(): array
    {
        return [
            'format' => ExamFormat::class,
            'visibility' => ExamVisibility::class,
            'duration_minutes' => 'integer',
            'published' => 'boolean',
        ];
    }

    public function user(): BelongsTo
    {
        return $this->belongsTo(User::class);
    }

    public function course(): BelongsTo
    {
        return $this->belongsTo(Course::class);
    }

    public function questions(): HasMany
    {
        return $this->hasMany(ExamQuestion::class)->orderBy('position');
    }

    public function attempts(): HasMany
    {
        return $this->hasMany(ExamAttempt::class);
    }

    public function isVisibleTo(?int $userId): bool
    {
        return ($userId !== null && $this->user_id === $userId)
            || ($this->visibility === ExamVisibility::Public && $this->published);
    }

    /** SQL twin of isVisibleTo(). */
    public function scopeVisibleTo(Builder $query, int $userId): void
    {
        $query->where(fn ($q) => $q->where('user_id', $userId)
            ->orWhere(fn ($q) => $q->where('visibility', ExamVisibility::Public->value)->where('published', true)));
    }
}
