<?php

namespace App\Enums;

/**
 * Who can see a document. Shared: every logged-in student can browse and download it.
 * Private: only its uploader. New uploads are shared unless the student chooses private;
 * documents uploaded before Milestone 10a were made private by the migration.
 */
enum DocumentVisibility: string
{
    case Shared = 'shared';
    case Private = 'private';
}
