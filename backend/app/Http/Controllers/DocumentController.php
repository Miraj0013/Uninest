<?php

namespace App\Http\Controllers;

use App\Enums\DocumentStatus;
use App\Enums\DocumentVisibility;
use App\Enums\MaterialType;
use App\Exceptions\DuplicateDocumentException;
use App\Http\Resources\DocumentResource;
use App\Jobs\IndexDocument;
use App\Models\Document;
use App\Models\Course;
use App\Models\Section;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\UniqueConstraintViolationException;
use App\Rules\PdfSignature;
use App\Services\DocumentStorage;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Http\Resources\Json\AnonymousResourceCollection;
use Illuminate\Http\Response;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Gate;
use Illuminate\Support\Facades\Log;
use Illuminate\Validation\Rule;
use Illuminate\Validation\ValidationException;
use Symfony\Component\HttpFoundation\StreamedResponse;
use Throwable;

/**
 * PDF study materials. Shared materials can be listed, viewed and downloaded by every
 * logged-in student; private ones only by their uploader; only the uploader can re-index
 * or delete (DocumentPolicy). Documents a student may not see answer 404.
 */
class DocumentController extends Controller
{
    public function __construct(private DocumentStorage $storage)
    {
    }

    /** Columns that ?search= looks in. */
    private const SEARCH_COLUMNS = ['title', 'original_name', 'topic'];

    /**
     * GET /api/documents: ?scope=mine (default: your own uploads, shared or private) or
     * ?scope=shared (every shared material, yours included), with optional filters
     * course_id, section_id, teacher_id, material_type and search (title, file name, topic).
     */
    public function index(Request $request): AnonymousResourceCollection
    {
        $filters = $request->validate([
            'scope' => ['nullable', Rule::in(['mine', 'shared'])],
            'course_id' => ['nullable', 'integer'],
            'section_id' => ['nullable', 'integer'],
            'teacher_id' => ['nullable', 'integer'],
            'material_type' => ['nullable', Rule::enum(MaterialType::class)],
            'search' => ['nullable', 'string', 'max:100'],
        ]);

        $query = ($filters['scope'] ?? 'mine') === 'shared'
            ? Document::query()->where('visibility', DocumentVisibility::Shared->value)
            : $request->user()->documents();

        foreach (['course_id', 'section_id', 'teacher_id', 'material_type'] as $column) {
            if (isset($filters[$column])) {
                $query->where($column, $filters[$column]);
            }
        }
        if (filled($filters['search'] ?? null)) {
            $term = '%'.addcslashes(trim($filters['search']), '%_\\').'%';
            $query->where(function ($q) use ($term) {
                foreach (self::SEARCH_COLUMNS as $column) {
                    $q->orWhereRaw("{$column} like ? escape '\\'", [$term]);
                }
            });
        }

        $documents = $query->with(DocumentResource::RELATIONS)
            ->latest()->latest('id')
            ->paginate(config('uninest.documents_per_page'))
            ->withQueryString();

        return DocumentResource::collection($documents);
    }

    public function store(Request $request): JsonResponse
    {
        $data = $request->validate([
            'file' => [
                'required', 'file',
                'mimetypes:application/pdf',  // detected from the content, not the filename
                'max:'.config('uninest.max_upload_kb'),
                new PdfSignature,
            ],
            'title' => ['nullable', 'string', 'max:255'],
            'course_id' => ['nullable', 'integer', Rule::exists('courses', 'id'), 'prohibits:new_course_code'],
            // A course that isn't in the catalog yet: typed by the student (code + title).
            'new_course_code' => ['nullable', 'string', 'max:20', 'regex:'.Course::CODE_PATTERN, 'required_with:new_course_title'],
            'new_course_title' => ['nullable', 'string', 'max:255', 'required_with:new_course_code'],
            // A section must belong to the chosen course (so it needs a course).
            'section_id' => ['nullable', 'integer', Rule::exists('sections', 'id')->where('course_id', $request->integer('course_id')), 'prohibits:section_number'],
            // Or just its number ("Section 3"), created for the course if it doesn't exist yet.
            'section_number' => ['nullable', 'integer', 'min:1', 'max:99'],
            'teacher_id' => ['nullable', 'integer', Rule::exists('teachers', 'id')],
            'topic' => ['nullable', 'string', 'max:255'],
            'material_type' => ['nullable', Rule::enum(MaterialType::class)],
            'visibility' => ['nullable', Rule::enum(DocumentVisibility::class)],
        ]);
        $data = $this->resolveTypedCatalog($data);
        $metadata = $this->catalogMetadata($data);

        try {
            $document = $this->storage->store($request->user(), $data['file'], $data['title'] ?? null, $metadata);
        } catch (DuplicateDocumentException $exception) {
            return response()->json([
                'message' => $exception->getMessage(),
                'existing_document_id' => $exception->existingDocumentId,
            ], 409);
        } catch (Throwable $exception) {
            Log::error('Document upload failed', ['user_id' => $request->user()->id, 'exception' => $exception->getMessage()]);

            return response()->json(['message' => 'The document could not be saved. Please try again.'], 500);
        }

        $this->queueIndexing($document);

        return (new DocumentResource($document->refresh()->load(DocumentResource::RELATIONS)))
            ->additional(['meta' => ['duplicates_in_course' => $this->sharedDuplicatesInCourse($document)]])
            ->response()->setStatusCode(201);
    }

    /**
     * Turn a typed course (code + title) and a section number into catalog rows, creating them
     * when they don't exist yet. A typed code that matches an existing course (ignoring case and
     * spacing, e.g. "cse2101" = "CSE 2101") reuses that course instead of making a duplicate.
     * A section number needs a course. New sections have no teacher until an admin assigns one.
     */
    private function resolveTypedCatalog(array $data): array
    {
        if (! empty($data['new_course_code'])) {
            $code = Course::normalizeCode($data['new_course_code']);
            $data['course_id'] = $this->firstOrCreateRace(
                fn () => Course::query()->where('code', $code)->first(),
                fn () => Course::query()->create(['code' => $code, 'title' => trim($data['new_course_title'])]),
            )->id;
        }
        if (isset($data['section_number'])) {
            if (empty($data['course_id'])) {
                throw ValidationException::withMessages(['section_number' => 'Choose or add a course first.']);
            }
            $data['section_id'] = $this->firstOrCreateRace(
                fn () => Section::query()->where('course_id', $data['course_id'])->where('name', (string) $data['section_number'])->first(),
                fn () => Section::query()->create(['course_id' => $data['course_id'], 'name' => (string) $data['section_number']]),
            )->id;
        }

        return $data;
    }

    /** Find, else create; if a parallel upload created it in between (unique key), find it again. */
    private function firstOrCreateRace(callable $find, callable $create): Model
    {
        try {
            return $find() ?? $create();
        } catch (UniqueConstraintViolationException) {
            return $find();
        }
    }

    /**
     * The metadata to store. The teacher defaults to the section's teacher; a teacher who
     * does not teach the chosen section is refused. Visibility defaults to shared.
     *
     * @return array<string, mixed>
     */
    private function catalogMetadata(array $data): array
    {
        $teacherId = $data['teacher_id'] ?? null;
        if (isset($data['section_id'])) {
            $sectionTeacher = Section::query()->whereKey($data['section_id'])->value('teacher_id');
            if ($teacherId !== null && $sectionTeacher !== null && (int) $teacherId !== (int) $sectionTeacher) {
                throw ValidationException::withMessages(['teacher_id' => 'This teacher does not teach the selected section.']);
            }
            $teacherId ??= $sectionTeacher;
        }

        return array_filter([
            'course_id' => $data['course_id'] ?? null,
            'section_id' => $data['section_id'] ?? null,
            'teacher_id' => $teacherId,
            'topic' => isset($data['topic']) ? trim($data['topic']) : null,
            'material_type' => $data['material_type'] ?? null,
            'visibility' => $data['visibility'] ?? null,
        ], fn ($value) => $value !== null && $value !== '');
    }

    /**
     * IDs of other students' SHARED copies of the same file in the same course, so the
     * uploader can be warned. Private copies are never revealed. Same-student duplicates
     * are already refused (409).
     *
     * @return list<int>
     */
    private function sharedDuplicatesInCourse(Document $document): array
    {
        if ($document->course_id === null) {
            return [];
        }

        return Document::query()
            ->where('course_id', $document->course_id)
            ->where('sha256', $document->sha256)
            ->where('visibility', DocumentVisibility::Shared->value)
            ->whereKeyNot($document->id)
            ->orderBy('id')->limit(5)->pluck('id')->all();
    }

    /**
     * POST /api/documents/{document}/reindex: index the stored PDF again.
     * A ready document stays ready (and answerable) until the new index replaces it.
     */
    public function reindex(Document $document): JsonResponse
    {
        Gate::authorize('reindex', $document);

        if (! config('uninest.ai_enabled')) {
            return response()->json([
                'message' => 'AI indexing is temporarily unavailable.',
            ], 503);
        }

        // Conditional updates: two simultaneous requests can't both start a re-index.
        // A queued/indexing state older than stale_indexing_seconds is stuck and may be restarted.
        $stale = now()->subSeconds(config('uninest.stale_indexing_seconds'));
        $query = Document::query()->whereKey($document->id);
        $started = $document->status === DocumentStatus::Ready
            ? $query->where('status', DocumentStatus::Ready->value)
                ->where(fn ($q) => $q->whereNull('reindex_state')->orWhere('updated_at', '<', $stale))
                ->update(['reindex_state' => 'queued'])
            : $query->where(fn ($q) => $q
                ->whereIn('status', [DocumentStatus::Uploaded->value, DocumentStatus::Failed->value])
                ->orWhere(fn ($q) => $q->whereIn('status', [DocumentStatus::Queued->value, DocumentStatus::Indexing->value])
                    ->where('updated_at', '<', $stale)))
                ->update(['status' => DocumentStatus::Queued->value]);

        if ($started === 0) {
            return response()->json(['message' => 'Indexing is already in progress.'], 409);
        }

        if (! $this->queueIndexing($document->refresh())) {
            return response()->json(['message' => 'Indexing could not be started. Please try again.'], 503);
        }

        return (new DocumentResource($document->refresh()))->response()->setStatusCode(202);
    }

    public function show(Document $document): DocumentResource
    {
        Gate::authorize('view', $document);

        return new DocumentResource($document->load(DocumentResource::RELATIONS));
    }

    public function download(Document $document): StreamedResponse|JsonResponse
    {
        Gate::authorize('download', $document);

        if (! $this->storage->disk()->exists($document->stored_path)) {
            Log::error('Document file missing', ['document_id' => $document->id]);

            return response()->json(['message' => 'The file for this document is missing.'], 404);
        }

        return $this->storage->disk()->download($document->stored_path, $document->original_name, [
            'Content-Type' => 'application/pdf',
            'X-Content-Type-Options' => 'nosniff',
        ]);
    }

    public function destroy(Document $document): Response|JsonResponse
    {
        Gate::authorize('delete', $document);

        try {
            $this->storage->delete($document);
        } catch (Throwable $exception) {
            Log::error('Document delete failed', ['document_id' => $document->id, 'exception' => $exception->getMessage()]);

            return response()->json(['message' => 'The document could not be deleted. Nothing was removed.'], 500);
        }

        return response()->noContent();
    }

    /**
     * Queue the indexing job once the row is committed. If the queue can't take it,
     * undo the "queued" state so the user can retry with /reindex. Returns false then.
     */
    private function queueIndexing(Document $document): bool
    {
        if (! config('uninest.ai_enabled')) {
            return true;
        }
        $queued = true;
        DB::afterCommit(function () use ($document, &$queued) {
            try {
                IndexDocument::dispatch($document->id, $document->ai_document_id);
            } catch (Throwable $exception) {
                $queued = false;
                Log::error('Could not queue indexing', ['document_id' => $document->id, 'exception' => $exception->getMessage()]);
                $query = Document::query()->whereKey($document->id);
                $document->status === DocumentStatus::Ready
                    ? $query->update(['reindex_state' => null])
                    : $query->where('status', DocumentStatus::Queued->value)->update(['status' => DocumentStatus::Uploaded->value]);
            }
        });

        return $queued;
    }
}
