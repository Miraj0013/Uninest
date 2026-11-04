<?php

namespace App\Http\Controllers;

use App\Enums\DocumentStatus;
use App\Exceptions\DuplicateDocumentException;
use App\Http\Resources\DocumentResource;
use App\Jobs\IndexDocument;
use App\Models\Document;
use App\Rules\PdfSignature;
use App\Services\DocumentStorage;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Http\Resources\Json\AnonymousResourceCollection;
use Illuminate\Http\Response;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Gate;
use Illuminate\Support\Facades\Log;
use Symfony\Component\HttpFoundation\StreamedResponse;
use Throwable;

/**
 * A user's own PDF documents. Every route checks ownership (DocumentPolicy);
 * other users' documents answer 404.
 */
class DocumentController extends Controller
{
    public function __construct(private DocumentStorage $storage)
    {
    }

    public function index(Request $request): AnonymousResourceCollection
    {
        $documents = $request->user()->documents()
            ->latest()->latest('id')
            ->paginate(config('uninest.documents_per_page'));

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
        ]);

        try {
            $document = $this->storage->store($request->user(), $data['file'], $data['title'] ?? null);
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

        return (new DocumentResource($document->refresh()))->response()->setStatusCode(201);
    }

    /**
     * POST /api/documents/{document}/reindex: index the stored PDF again.
     * A ready document stays ready (and answerable) until the new index replaces it.
     */
    public function reindex(Document $document): JsonResponse
    {
        Gate::authorize('reindex', $document);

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

        return new DocumentResource($document);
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
