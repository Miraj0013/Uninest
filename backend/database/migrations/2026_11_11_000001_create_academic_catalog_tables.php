<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Milestone 10a: the academic catalog (courses, teachers, sections).
 *
 * Admin-managed for now: filled by Database\Seeders\CatalogSeeder, read-only through the API.
 * A section belongs to one course and is taught by one teacher (nullable until assigned).
 */
return new class extends Migration
{
    public function up(): void
    {
        Schema::create('courses', function (Blueprint $table) {
            $table->id();
            $table->string('code')->unique();   // e.g. "CSE 2101"
            $table->string('title');
            $table->timestamps();
        });

        Schema::create('teachers', function (Blueprint $table) {
            $table->id();
            $table->string('name');
            $table->string('initials', 16)->unique();  // short code as used in class routines, e.g. "FR"
            $table->timestamps();
        });

        Schema::create('sections', function (Blueprint $table) {
            $table->id();
            $table->foreignId('course_id')->constrained()->cascadeOnDelete();
            $table->foreignId('teacher_id')->nullable()->constrained()->nullOnDelete();
            $table->string('name', 32);         // e.g. "A"
            $table->timestamps();
            $table->unique(['course_id', 'name']);
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('sections');
        Schema::dropIfExists('teachers');
        Schema::dropIfExists('courses');
    }
};
