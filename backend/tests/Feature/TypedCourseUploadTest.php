<?php

namespace Tests\Feature;

use App\Models\Course;
use App\Models\Section;
use App\Models\User;
use App\Services\DocumentStorage;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Queue;
use Illuminate\Support\Facades\Storage;
use Tests\TestCase;

/** Uploading with a course the catalog doesn't have yet, and a section given just by its number. */
class TypedCourseUploadTest extends TestCase
{
    use RefreshDatabase;

    private User $user;

    protected function setUp(): void
    {
        parent::setUp();
        Storage::fake(DocumentStorage::DISK);
        Queue::fake();
        $this->user = User::factory()->create();
    }

    private function upload(array $fields)
    {
        return $this->actingAs($this->user)->post('/api/documents', ['file' => DocumentTest::pdf(), ...$fields], ['Accept' => 'application/json']);
    }

    public function test_a_new_course_and_section_number_are_added_to_the_catalog(): void
    {
        $this->upload(['new_course_code' => ' cse-4101 ', 'new_course_title' => ' Computer Networks ', 'section_number' => 3])
            ->assertCreated()
            ->assertJsonPath('data.course.code', 'CSE 4101')
            ->assertJsonPath('data.course.title', 'Computer Networks')
            ->assertJsonPath('data.section.name', '3');

        $course = Course::query()->where('code', 'CSE 4101')->firstOrFail();
        $this->assertSame(['3'], $course->sections()->pluck('name')->all());
        $this->getJson('/api/courses')->assertJsonFragment(['code' => 'CSE 4101']);
    }

    public function test_a_typed_code_that_already_exists_reuses_the_course_and_its_section(): void
    {
        $course = Course::factory()->create(['code' => 'CSE 2101', 'title' => 'Data Structures']);
        $section = Section::factory()->create(['course_id' => $course->id, 'name' => '2']);

        $this->upload(['new_course_code' => 'cse2101', 'new_course_title' => 'Something else', 'section_number' => 2])
            ->assertCreated()->assertJsonPath('data.course.id', $course->id)->assertJsonPath('data.section.id', $section->id);
        $this->assertSame(1, Course::query()->count());
        $this->assertSame('Data Structures', $course->fresh()->title);  // the typed title doesn't overwrite it
    }

    public function test_an_existing_course_with_a_new_section_number(): void
    {
        $course = Course::factory()->create(['code' => 'MAT 1101']);
        $this->upload(['course_id' => $course->id, 'section_number' => 7])->assertCreated()->assertJsonPath('data.section.name', '7');
        $this->upload(['course_id' => $course->id, 'section_number' => 7, 'title' => 'Second'])->assertCreated();  // reuses it (same file content differs: random PDF)
        $this->assertSame(1, $course->sections()->count());
    }

    public function test_invalid_combinations_are_rejected(): void
    {
        $course = Course::factory()->create();
        $this->upload(['section_number' => 1])->assertStatus(422)->assertJsonValidationErrors('section_number');
        $this->upload(['course_id' => $course->id, 'section_number' => 0])->assertStatus(422)->assertJsonValidationErrors('section_number');
        $this->upload(['course_id' => $course->id, 'section_number' => 'B'])->assertStatus(422)->assertJsonValidationErrors('section_number');
        $this->upload(['new_course_code' => 'CSE 4101'])->assertStatus(422)->assertJsonValidationErrors('new_course_title');
        $this->upload(['new_course_code' => 'Networks!!', 'new_course_title' => 'X'])->assertStatus(422)->assertJsonValidationErrors('new_course_code');
        $this->upload(['course_id' => $course->id, 'new_course_code' => 'CSE 4101', 'new_course_title' => 'X'])
            ->assertStatus(422)->assertJsonValidationErrors('course_id');
        $this->assertSame(1, Course::query()->count());
    }

    public function test_course_codes_are_normalized(): void
    {
        $this->assertSame('CSE 2101', Course::normalizeCode('cse2101'));
        $this->assertSame('EEE 1101L', Course::normalizeCode(' eee - 1101l '));
    }
}
