<?php

namespace App\Http\Controllers;

use App\Http\Resources\CourseResource;
use App\Http\Resources\TeacherResource;
use App\Models\Course;
use App\Models\Teacher;
use Illuminate\Http\Resources\Json\AnonymousResourceCollection;

/**
 * The academic catalog, read-only (admin-managed through Database\Seeders\CatalogSeeder).
 * Small enough to return in one response, for upload forms and filters.
 */
class CatalogController extends Controller
{
    /** GET /api/courses: every course with its sections and their teachers. */
    public function courses(): AnonymousResourceCollection
    {
        return CourseResource::collection(
            Course::query()->with(['sections' => fn ($q) => $q->orderBy('name'), 'sections.teacher'])->orderBy('code')->get(),
        );
    }

    /** GET /api/teachers */
    public function teachers(): AnonymousResourceCollection
    {
        return TeacherResource::collection(Teacher::query()->orderBy('name')->get());
    }
}
