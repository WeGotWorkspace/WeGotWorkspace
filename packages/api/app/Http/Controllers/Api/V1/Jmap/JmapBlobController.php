<?php

declare(strict_types=1);

namespace App\Http\Controllers\Api\V1\Jmap;

use App\Http\Middleware\AuthenticateWgwApi;
use App\Http\Support\JmapProblem;
use App\Http\Support\JmapUploadContentType;
use App\Http\Support\RangeResponder;
use App\Http\Support\WgwOversizedPost;
use App\Services\Jmap\Assembly\BlobClaimService;
use App\Services\Jmap\Blobs\BlobTooLargeException;
use App\Services\Jmap\Blobs\JmapBlobMaintenance;
use App\Services\Jmap\Blobs\JmapBlobService;
use App\Services\Jmap\Blobs\JmapDownloadBlobResolver;
use App\Services\Jmap\Blobs\PartMismatchException;
use App\Services\Jmap\Blobs\StorageFullException;
use App\Services\Jmap\Guest\GuestUploadBudget;
use App\Services\Jmap\Guest\GuestUploadGate;
use App\Services\Mail\Jmap\MailBlobResolver;
use App\Services\Mail\Jmap\MailJmapAccounts;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

/**
 * JMAP blob upload/download (RFC 8620 §6, #438), replacing the 501 stubs.
 *
 * Download serves blobIds from ALL stores that surface ids through the
 * envelope: the envelope store (JmapBlobService, `jb-…`), the contacts REST
 * blob store (ContactBlobService, UUID-shaped), and drive file content via
 * node-derived `fnb-…` ids (FileNodeBlobResolver, #450) — every blobId the
 * envelope surfaces must be downloadable through the Session's downloadUrl.
 * Downloads stream with single-range support (RangeResponder, #1500).
 *
 * `uploadGuest` is the upload URL of a guest upload account (#1715): the
 * gate re-checks the share, a Content-Length is required, and the share's
 * byte budget is charged before the body is read.
 */
final class JmapBlobController
{
    public function __construct(
        private readonly JmapBlobService $blobs,
        private readonly JmapDownloadBlobResolver $downloads,
        private readonly RangeResponder $ranges,
        private readonly BlobClaimService $claims,
        private readonly JmapBlobMaintenance $maintenance,
        private readonly GuestUploadGate $guestGate,
        private readonly GuestUploadBudget $guestBudget,
        private readonly MailJmapAccounts $mailAccounts,
        private readonly MailBlobResolver $mailBlobs,
    ) {}

    public function upload(Request $request, string $accountId): JsonResponse
    {
        $username = $this->username($request);
        if ($accountId !== $username) {
            // An attachment for a mail account (#401) is kept with the caller's own blobs:
            // only they can name it in Email/set, and it is collected like any upload.
            if (! $this->mailAccounts->accepts($username, $accountId)) {
                return $this->notFoundProblem('Account not found.');
            }

            return $this->store($request, $username, null, $accountId);
        }

        return $this->store($request, $username, null);
    }

    public function uploadGuest(Request $request, string $accountId): JsonResponse
    {
        $account = $this->guestGate->open($request->attributes->get(AuthenticateWgwApi::PRINCIPAL_ATTRIBUTE));
        if ($accountId !== $account->accountId) {
            return $this->notFoundProblem('Account not found.');
        }
        if (WgwOversizedPost::declaredContentLength($request) === null) {
            return response()
                ->json(['type' => 'about:blank', 'status' => 411, 'detail' => 'Guest uploads need a Content-Length.'], 411)
                ->header('Content-Type', 'application/problem+json');
        }

        return $this->store(
            $request,
            $account->accountId,
            fn (int $contentLength) => $this->guestBudget->charge($account, $contentLength),
        );
    }

    /**
     * @param  (\Closure(int): void)|null  $beforeRead  runs after the size checks, before a byte is read
     */
    private function store(Request $request, string $username, ?\Closure $beforeRead, ?string $responseAccountId = null): JsonResponse
    {
        $declaredLength = $this->declaredPartLength($request);
        $declaredSha256 = $this->declaredPartSha256($request);
        if ($declaredLength === false || $declaredSha256 === false) {
            return JmapProblem::badRequest('Wgw-Part-Length must be a byte count and Wgw-Part-Sha256 64 hex characters.');
        }

        $max = JmapBlobService::maxSizeUpload();
        $contentLength = WgwOversizedPost::declaredContentLength($request);
        if (($contentLength !== null && $contentLength > $max) || ($declaredLength !== null && $declaredLength > $max)) {
            // RFC 8620 §6.1: over-limit uploads get the `limit` problem type
            // with limit: maxSizeUpload — before a byte is read.
            return JmapProblem::limit('maxSizeUpload', 'The file is larger than maxSizeUpload.');
        }

        $mediaType = (string) ($request->server->get(JmapUploadContentType::SERVER_KEY)
            ?? $request->header('Content-Type', 'application/octet-stream'));
        // Strip parameters (e.g. "; charset=…") — the type is echoed back
        // and stored as the blob's media type.
        $mediaType = trim(explode(';', $mediaType, 2)[0]);

        // PHP empties an oversized POST body and the front-controller guard
        // only sees it through Content-Length: an empty body with any sign
        // of a discard is the `limit` problem, never an empty part.
        $emptyMeansDiscarded = WgwOversizedPost::emptyBodyLooksDiscarded($request)
            || WgwOversizedPost::phpWarnedPostTooLarge()
            || ($contentLength !== null && $contentLength > 0)
            || ($declaredLength !== null && $declaredLength > 0);

        if ($beforeRead !== null) {
            $beforeRead($contentLength ?? 0);
        }

        $body = $request->getContent(true);
        try {
            $stored = $this->blobs->storeStream($username, $mediaType, $body, $declaredLength, $declaredSha256, $emptyMeansDiscarded);
        } catch (BlobTooLargeException $e) {
            return JmapProblem::limit('maxSizeUpload', $e->getMessage());
        } catch (PartMismatchException $e) {
            return JmapProblem::partMismatch($e->details);
        } catch (StorageFullException) {
            return JmapProblem::insufficientStorage();
        } finally {
            if (is_resource($body)) {
                fclose($body);
            }
        }

        $assemblyId = $request->header('Wgw-Assembly-Id');
        if (is_string($assemblyId) && $assemblyId !== '') {
            $this->claims->claim($username, $assemblyId, $stored['blobId']);
        }
        $this->maintenance->maybeRun();

        return response()->json([
            'accountId' => $responseAccountId ?? $username,
            'blobId' => $stored['blobId'],
            'type' => $stored['type'],
            'size' => $stored['size'],
        ], 201);
    }

    /**
     * null = header absent; false = present but malformed.
     */
    private function declaredPartLength(Request $request): int|false|null
    {
        $raw = $request->header('Wgw-Part-Length');
        if (! is_string($raw) || $raw === '') {
            return null;
        }

        return ctype_digit($raw) && strlen($raw) <= 18 ? (int) $raw : false;
    }

    private function declaredPartSha256(Request $request): string|false|null
    {
        $raw = $request->header('Wgw-Part-Sha256');
        if (! is_string($raw) || $raw === '') {
            return null;
        }

        return preg_match('/^[0-9a-fA-F]{64}$/', $raw) === 1 ? strtolower($raw) : false;
    }

    public function download(Request $request, string $accountId, string $blobId, string $name): Response
    {
        $username = $this->username($request);
        if ($accountId !== $username) {
            // A mail account the caller may use (#401): `mb-` blobs stream from IMAP.
            $mailAccount = $this->mailAccounts->accepts($username, $accountId)
                ? $this->mailAccounts->account($username, ['accountId' => $accountId])
                : null;
            if ($mailAccount === null) {
                return $this->notFoundProblem('Account not found.');
            }
            // An upload to this account is the caller's own blob.
            $blob = $this->mailBlobs->resolve($mailAccount, $blobId) ?? $this->downloads->resolve($username, $blobId);
        } else {
            $blob = $this->downloads->resolve($username, $blobId);
        }
        $stream = $blob?->open();
        if ($blob === null || $stream === null) {
            return $this->notFoundProblem('Blob not found.');
        }

        $type = $request->query('type');
        $contentType = is_string($type) && $type !== ''
            ? $this->sanitizeHeaderValue($type)
            : $blob->mediaType;

        $headers = [
            'Content-Type' => $contentType,
            'Content-Disposition' => 'attachment; filename="'.$this->sanitizeHeaderValue($name).'"',
            // A final id is content-addressed and cached for good; a
            // hash-pending FileNode's provisional id must be revalidated.
            'Cache-Control' => $blob->immutable ? 'private, immutable, max-age=31536000' : 'private, no-cache',
        ];
        $etag = $blob->etag($blobId);
        if ($etag !== null) {
            $headers['ETag'] = $etag;
        }

        return $this->ranges->respond($request, $stream, $headers);
    }

    private function username(Request $request): string
    {
        $principal = $request->attributes->get(AuthenticateWgwApi::PRINCIPAL_ATTRIBUTE);

        return (string) $principal['username'];
    }

    private function notFoundProblem(string $detail): JsonResponse
    {
        return response()
            ->json(['type' => 'about:blank', 'status' => 404, 'detail' => $detail], 404)
            ->header('Content-Type', 'application/problem+json');
    }

    private function sanitizeHeaderValue(string $value): string
    {
        return str_replace(["\r", "\n", '"'], '', $value);
    }
}
