<?php

namespace App\Enums;

/** What kind of study material a document is (Milestone 10a). */
enum MaterialType: string
{
    case Slides = 'slides';
    case LectureNotes = 'lecture_notes';
    case Handout = 'handout';
    case StudyGuide = 'study_guide';
    case Other = 'other';
}
