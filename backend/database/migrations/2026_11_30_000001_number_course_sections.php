<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\DB;

/**
 * Sections are numbered at our university (Section 1, 2, 3… per intake), not lettered.
 * Rename the seeded single-letter sections A, B, C… to 1, 2, 3… — only when that number isn't
 * already used in the same course. Documents keep pointing at the same section rows.
 */
return new class extends Migration
{
    public function up(): void
    {
        foreach (DB::table('sections')->get(['id', 'course_id', 'name']) as $section) {
            if (! preg_match('/^[A-Z]$/', $section->name)) {
                continue;
            }
            $number = (string) (ord($section->name) - ord('A') + 1);
            $taken = DB::table('sections')->where('course_id', $section->course_id)->where('name', $number)->exists();
            if (! $taken) {
                DB::table('sections')->where('id', $section->id)->update(['name' => $number]);
            }
        }
    }

    public function down(): void
    {
        foreach (DB::table('sections')->get(['id', 'course_id', 'name']) as $section) {
            if (! preg_match('/^[1-9]$/', $section->name)) {
                continue;
            }
            $letter = chr(ord('A') + (int) $section->name - 1);
            if (! DB::table('sections')->where('course_id', $section->course_id)->where('name', $letter)->exists()) {
                DB::table('sections')->where('id', $section->id)->update(['name' => $letter]);
            }
        }
    }
};
