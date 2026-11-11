<?php

namespace Tests\Feature;

use App\Models\Course;
use App\Models\Section;
use App\Models\Teacher;
use App\Models\User;
use Database\Seeders\CatalogSeeder;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

/** The read-only academic catalog (Milestone 10a). */
class CatalogTest extends TestCase
{
    use RefreshDatabase;

    public function test_courses_list_their_sections_and_teachers_sorted(): void
    {
        $teacher = Teacher::factory()->create(['name' => 'Dr. Farhana Rahman', 'initials' => 'FR']);
        $course = Course::factory()->create(['code' => 'CSE 2101', 'title' => 'Data Structures']);
        $sectionB = Section::factory()->create(['course_id' => $course->id, 'teacher_id' => null, 'name' => 'B']);
        $sectionA = Section::factory()->create(['course_id' => $course->id, 'teacher_id' => $teacher->id, 'name' => 'A']);
        Course::factory()->create(['code' => 'CSE 1101', 'title' => 'Structured Programming']);
        Sanctum::actingAs(User::factory()->create());

        $response = $this->getJson('/api/courses')->assertOk();

        $this->assertSame(['CSE 1101', 'CSE 2101'], array_column($response->json('data'), 'code'));
        $this->assertSame([
            ['id' => $sectionA->id, 'name' => 'A', 'teacher' => ['id' => $teacher->id, 'name' => 'Dr. Farhana Rahman', 'initials' => 'FR']],
            ['id' => $sectionB->id, 'name' => 'B', 'teacher' => null],
        ], $response->json('data.1.sections'));
        $this->assertSame([], $response->json('data.0.sections'));
    }

    public function test_teachers_are_listed_by_name(): void
    {
        Teacher::factory()->create(['name' => 'Sadia Afrin', 'initials' => 'SA']);
        Teacher::factory()->create(['name' => 'Md. Tanvir Hasan', 'initials' => 'MTH']);
        Sanctum::actingAs(User::factory()->create());

        $this->getJson('/api/teachers')->assertOk()->assertExactJson(['data' => [
            ['id' => 2, 'name' => 'Md. Tanvir Hasan', 'initials' => 'MTH'],
            ['id' => 1, 'name' => 'Sadia Afrin', 'initials' => 'SA'],
        ]]);
    }

    public function test_catalog_needs_login_and_is_read_only(): void
    {
        $this->getJson('/api/courses')->assertUnauthorized();
        $this->getJson('/api/teachers')->assertUnauthorized();

        Sanctum::actingAs(User::factory()->create());
        $this->postJson('/api/courses', ['code' => 'X', 'title' => 'Y'])->assertStatus(405);
        $this->deleteJson('/api/teachers')->assertStatus(405);
    }

    public function test_the_seeder_creates_the_sample_catalog_and_can_run_twice(): void
    {
        $this->seed(CatalogSeeder::class);
        $this->seed(CatalogSeeder::class);

        $this->assertSame(count(CatalogSeeder::COURSES), Course::count());
        $this->assertSame(count(CatalogSeeder::TEACHERS), Teacher::count());
        $sections = array_sum(array_map(fn ($course) => count($course[1]), CatalogSeeder::COURSES));
        $this->assertSame($sections, Section::count());
        $this->assertSame(0, Section::whereNull('teacher_id')->count());
        $this->assertSame('Dr. Farhana Rahman', Section::whereHas('course', fn ($q) => $q->where('code', 'CSE 2101'))
            ->where('name', 'A')->first()->teacher->name);
    }
}
