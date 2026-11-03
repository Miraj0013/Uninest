<?php

namespace App\Http\Controllers;

use App\Http\Resources\DocumentResource;
use App\Models\Document;
use App\Rules\PdfSignature;
use App\Services\DocumentStorage;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Http\Resources\Json\AnonymousResourceCollection;
use Illuminate\Http\Response;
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
        } catch (Throwable $exception) {
            Log::error('Document upload failed', ['user_id' => $request->user()->id, 'exception' => $exception->getMessage()]);

            return response()->json(['message' => 'The document could not be saved. Please try again.'], 500);
        }

        return (new DocumentResource($document))->response()->setStatusCode(201);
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
}
