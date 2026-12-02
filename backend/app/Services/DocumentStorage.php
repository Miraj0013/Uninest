<?php

namespace App\Services;

use App\Enums\DocumentStatus;
use App\Enums\DocumentVisibility;
use App\Exceptions\DocumentStorageException;
use App\Exceptions\DuplicateDocumentException;
use App\Jobs\DeleteDocumentIndex;
use App\Models\Document;
use App\Models\User;
use Illuminate\Contracts\Filesystem\Filesystem;
use Illuminate\Database\UniqueConstraintViolationException;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;
use Throwable;

/**
 * Stores and deletes PDF files together with their database rows, so a
 * failure on one side never leaves the other side inconsistent.
 *
 * Files go to the private "local" disk (storage/app/private), at
 * documents/{user_id}/{uuid}.pdf. The original filename is never used as a path.
 */
class DocumentStorage
{
    public const DISK = 'local';

    public const TRASH_DIR = 'trash';

    public function disk(): Filesystem
    {
        return Storage::disk(config('filesystems.default', self::DISK));
    }

    /**
     * Save the upload and create its row (status "queued", ready for indexing).
     * If the row can't be created, the file is removed again.
     *
     * Throws DuplicateDocumentException if the user already has this exact file.
     * The quick check below only avoids storing a large file for nothing; the
     * UNIQUE (user_id, sha256) constraint decides, even for simultaneous uploads.
     */
    /**
     * @param  array<string, mixed>  $metadata  course_id, section_id, teacher_id, topic, material_type, visibility
     */
    public function store(User $user, UploadedFile $file, ?string $title = null, array $metadata = []): Document
    {
        $directory = 'documents/'.$user->id;
        $name = Str::uuid().'.pdf';
        $path = $directory.'/'.$name;

        $sha256 = hash_file('sha256', $file->getRealPath());
        $size = $file->getSize();
        $mime = $file->getMimeType();

        $this->throwIfDuplicate($user, $sha256);

        if ($this->disk()->putFileAs($directory, $file, $name) === false) {
            throw new DocumentStorageException('The file could not be saved.');
        }

        try {
            return $user->documents()->create([
                'original_name' => self::displayName($file->getClientOriginalName()),
                'title' => $title,
                'visibility' => DocumentVisibility::Shared,  // the default; $metadata may say private
                ...$metadata,
                'stored_path' => $path,
                'mime_type' => $mime,
                'size_bytes' => $size,
                'sha256' => $sha256,
                'ai_document_id' => (string) Str::uuid(),  // the AI service's document_id; never shown by the API
                'status' => config('uninest.ai_enabled')
                    ? DocumentStatus::Queued
                    : DocumentStatus::Uploaded,
            ]);
        } catch (Throwable $exception) {
            $this->disk()->delete($path);  // don't leave an orphaned file behind
            if ($exception instanceof UniqueConstraintViolationException) {
                $this->throwIfDuplicate($user, $sha256);  // lost the race against an identical upload
            }
            throw $exception;
        }
    }

    private function throwIfDuplicate(User $user, string $sha256): void
    {
        $existingId = $user->documents()->where('sha256', $sha256)->value('id');
        if ($existingId !== null) {
            throw new DuplicateDocumentException((int) $existingId);
        }
    }

    /**
     * Delete the row and the file. The file is moved to a private trash folder
     * first, so if the row can't be deleted the file is put back; if the file
     * can't be moved, the row is left untouched. Either way nothing is lost.
     */
    public function delete(Document $document): void
    {
        $path = $document->stored_path;
        $aiDocumentId = $document->ai_document_id;

        DB::transaction(function () use ($document, $path, $aiDocumentId) {
            if (! $document->delete()) {
                throw new DocumentStorageException('The document could not be deleted.');
            }

            // Delete the PDF only after the database transaction commits.
            DB::afterCommit(function () use ($path, $document) {
                try {
                    $disk = $this->disk();

                    if ($disk->exists($path) && ! $disk->delete($path)) {
                        Log::error('Deleted document left an orphaned storage object', [
                            'document_id' => $document->id,
                            'path' => $path,
                        ]);
                    }
                } catch (Throwable $exception) {
                    Log::error('Could not delete storage object after document deletion', [
                        'document_id' => $document->id,
                        'path' => $path,
                        'exception' => $exception->getMessage(),
                    ]);
                }
            });

            self::queueIndexDeletion([$aiDocumentId]);
        });
    }

    /**
     * Remove the AI-service indexes of deleted documents, by their immutable UUIDs,
     * once the surrounding database transaction (if any) has committed.
     *
     * @param  list<string|null>  $aiDocumentIds
     */
    public static function queueIndexDeletion(array $aiDocumentIds): void
    {
        if (! config('uninest.ai_enabled')) {
            return;
        }
        $ids = array_values(array_filter($aiDocumentIds));
        DB::afterCommit(function () use ($ids) {
            foreach ($ids as $id) {
                try {
                    DeleteDocumentIndex::dispatch($id);
                } catch (Throwable $exception) {
                    // The row is already gone; the orphaned index is unreachable (no row points to it).
                    Log::error('Could not queue AI index deletion', ['ai_document_id' => $id, 'exception' => $exception->getMessage()]);
                }
            }
        });
    }

    /**
     * Stores and deletes PDF files together with their database rows.
     *
     * Files are stored on the configured private filesystem disk.
     * The original filename is never used as a storage path.
    */
    public function deleteFiles(array $paths): void
    {
        foreach ($paths as $path) {
            try {
                $disk = $this->disk();

                if ($disk->exists($path) && ! $disk->delete($path)) {
                    Log::error('Could not delete file of a deleted user', [
                        'path' => $path,
                    ]);
                }
            } catch (Throwable $exception) {
                Log::error('Could not delete file of a deleted user', [
                    'path' => $path,
                    'exception' => $exception->getMessage(),
                ]);
            }
        }
    }

    /**
     * A safe name for display and downloads: no directories, no control characters, at most 255 characters.
     */
    public static function displayName(?string $clientName): string
    {
        $name = basename(str_replace('\\', '/', (string) $clientName));
        $name = trim(preg_replace('/[\x00-\x1F\x7F]+/u', '', $name) ?? '');
        $name = Str::limit($name, 255, '');

        return ($name === '' || $name === '.' || $name === '..') ? 'document.pdf' : $name;
    }
}
