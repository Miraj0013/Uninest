<?php

namespace App\Models;

use Database\Factories\CourseFactory;
use Illuminate\Database\Eloquent\Attributes\Fillable;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\HasMany;

/** A course in the academic catalog (seeded, or added by a student while uploading). */
#[Fillable(['code', 'title'])]
class Course extends Model
{
    /** @use HasFactory<CourseFactory> */
    use HasFactory;

    /** Letters, optional space or dash, digits, optional letter: "CSE 2101", "cse-2101", "EEE1101L". */
    public const CODE_PATTERN = '/^\s*[A-Za-z]{2,8}\s*-?\s*\d{2,5}[A-Za-z]?\s*$/';

    /** "cse-2101" / " Cse2101 " → "CSE 2101" (the catalog's spelling), so typed codes match existing courses. */
    public static function normalizeCode(string $code): string
    {
        preg_match('/^\s*([A-Za-z]+)\s*-?\s*(\d+[A-Za-z]?)\s*$/', $code, $m);

        return $m ? strtoupper($m[1]).' '.strtoupper($m[2]) : strtoupper(trim($code));
    }

    /** @return HasMany<Section, $this> */
    public function sections(): HasMany
    {
        return $this->hasMany(Section::class);
    }
}
