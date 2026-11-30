<?php

declare(strict_types=1);

namespace App\Http\Controllers\Api\V1\Files;

use App\Exceptions\ApiHttpException;

/**
 * Version history routes under /files/versions (Epic #2399).
 *
 * Chunk 0 contract stubs: every route answers 501 until chunk A2 replaces them.
 * The request and response shapes are in openapi/openapi.json and
 * openapi/schemas/versions/file-versions.json.
 */
final class FileVersionsController
{
    public function index(): never
    {
        $this->notImplemented();
    }

    public function store(): never
    {
        $this->notImplemented();
    }

    public function update(): never
    {
        $this->notImplemented();
    }

    public function content(): never
    {
        $this->notImplemented();
    }

    public function restore(): never
    {
        $this->notImplemented();
    }

    public function storeCheckpoints(): never
    {
        $this->notImplemented();
    }

    private function notImplemented(): never
    {
        throw new ApiHttpException(501, 'Version history is not available yet.', 'not_implemented');
    }
}
