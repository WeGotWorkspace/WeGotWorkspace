<?php

declare(strict_types=1);

namespace App\Http\Controllers\Api\V1\Contacts;

use App\Http\Middleware\AuthenticateWgwApi;
use App\Http\Requests\Api\V1\ContactArchivePrepareRequest;
use App\Http\Requests\Api\V1\ContactArchiveStepRequest;
use App\Services\Contacts\AppleArchive\ContactsArchiveImporter;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

/**
 * Apple Contacts archive (.abbu zip) import. The zip arrives through the
 * regular JMAP blob upload; these routes unpack it, list its sources and
 * convert one source into vCards through the existing vCard import.
 */
final class ContactArchiveImportController
{
    public function __construct(private readonly ContactsArchiveImporter $importer) {}

    public function prepare(ContactArchivePrepareRequest $request): JsonResponse
    {
        return response()->json($this->importer->prepare($this->username($request), $request->blobId()), 201);
    }

    public function step(ContactArchiveStepRequest $request, string $archiveId): JsonResponse
    {
        return response()->json($this->importer->step(
            $this->username($request),
            $archiveId,
            $request->sourceId(),
            $request->addressBookId(),
            $request->cursor(),
        ));
    }

    public function destroy(Request $request, string $archiveId): JsonResponse
    {
        $this->importer->discard($this->username($request), $archiveId);

        return response()->json(null, 204);
    }

    private function username(Request $request): string
    {
        $principal = $request->attributes->get(AuthenticateWgwApi::PRINCIPAL_ATTRIBUTE);

        return (string) $principal['username'];
    }
}
