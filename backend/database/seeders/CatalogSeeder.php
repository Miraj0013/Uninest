<?php

namespace Database\Seeders;

use App\Models\Course;
use App\Models\Section;
use App\Models\Teacher;
use Illuminate\Database\Seeder;

/**
 * Sample academic catalog for development and testing. The catalog is admin-managed:
 * edit this seeder (or a real import) and run `php artisan db:seed --class=CatalogSeeder`.
 * Safe to run again: existing entries are matched by course code, teacher initials and
 * section name, and updated instead of duplicated. Teacher names are fictional.
 */
class CatalogSeeder extends Seeder
{
    public const TEACHERS = [
        'FR' => 'Dr. Farhana Rahman',
        'MTH' => 'Md. Tanvir Hasan',
        'NJ' => 'Nusrat Jahan',
        'KI' => 'Dr. Kamrul Islam',
        'SA' => 'Sadia Afrin',
    ];

    /** code => [title, [section => teacher initials]] */
    public const COURSES = [
        'CSE 1101' => ['Structured Programming Language', ['1' => 'MTH', '2' => 'SA']],
        'CSE 2101' => ['Data Structures', ['1' => 'FR', '2' => 'MTH', '3' => 'NJ']],
        'CSE 2201' => ['Design and Analysis of Algorithms', ['1' => 'KI', '2' => 'FR']],
        'CSE 3101' => ['Database Management Systems', ['1' => 'NJ', '2' => 'KI']],
        'MAT 1101' => ['Differential and Integral Calculus', ['1' => 'SA']],
    ];

    public function run(): void
    {
        $teachers = [];
        foreach (self::TEACHERS as $initials => $name) {
            $teachers[$initials] = Teacher::updateOrCreate(['initials' => $initials], ['name' => $name]);
        }

        foreach (self::COURSES as $code => [$title, $sections]) {
            $course = Course::updateOrCreate(['code' => $code], ['title' => $title]);
            foreach ($sections as $name => $initials) {
                Section::updateOrCreate(
                    ['course_id' => $course->id, 'name' => (string) $name],  // PHP turns '1' keys into ints
                    ['teacher_id' => $teachers[$initials]->id],
                );
            }
        }
    }
}
