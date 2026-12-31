<?php

declare(strict_types=1);

namespace App\Http\Support;

use App\Exceptions\ApiHttpException;
use App\Exceptions\RealtimeApiException;
use App\Services\Collab\CollabExternalWrite;
use App\Services\Collab\Log\CollabLogProblem;
use App\Services\Collab\Log\CollabUpdateLog;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

/**
 * HTTP plumbing the collab log routes share (#2446): the client marker
 * header, the body cap checked on `Content-Length` before the body is read,
 * the framed load answer, and one problem-details shape for every refusal.
 */
final class CollabLogHttp
{
    /** A new client names its epoch here; a request without it is an old client. */
    public const EPOCH_HEADER = 'X-Wgw-Collab-Epoch';

    /** Largest frame header plus the length prefix. */
    private const FRAME_OVERHEAD = 65_537;

    public static function isLogClient(Request $request): bool
    {
        return trim((string) $request->headers->get(self::EPOCH_HEADER, '')) !== '';
    }

    /**
     * Refuse a body over `$maxParts` (Yjs plus text caps) from its declared
     * length, before the body is read into a string.
     */
    public static function assertDeclaredLength(Request $request, int $maxParts, string $code): void
    {
        $declared = $request->headers->get('Content-Length');
        if (is_numeric($declared) && (int) $declared > $maxParts + self::FRAME_OVERHEAD) {
            throw new CollabLogProblem(413, $code);
        }
    }

    /** Append bodies: one update plus the largest text part (Sheets). */
    public static function maxAppendParts(): int
    {
        return CollabUpdateLog::MAX_UPDATE_BYTES + 8_388_608;
    }

    /**
     * Run a log route; refusals of the shared collab code become problem details.
     *
     * @template T
     *
     * @param  callable(): T  $route
     * @return T
     */
    public static function run(callable $route): mixed
    {
        try {
            return $route();
        } catch (RealtimeApiException|ApiHttpException $e) {
            throw CollabLogProblem::from($e);
        }
    }

    /**
     * A framed load: `304` while `If-None-Match` names the document tag,
     * except while the document is flagged as written outside: an outside
     * text write does not move the document tag, so a `304` would hide it.
     *
     * @param  array<string, string>  $extraHeaders
     */
    public static function frame(Request $request, string $body, string $etag, bool $externalWrite, array $extraHeaders = []): Response
    {
        $headers = [
            'Content-Type' => 'application/octet-stream',
            'ETag' => $etag,
            'X-Content-Type-Options' => 'nosniff',
            ...$extraHeaders,
        ];
        if ($externalWrite) {
            $headers[CollabExternalWrite::HEADER] = '1';

            return response($body, 200, $headers);
        }
        $ifNoneMatch = trim((string) $request->headers->get('If-None-Match', ''));
        if ($ifNoneMatch !== '' && OptimisticConcurrency::ifMatchSatisfied($ifNoneMatch, $etag)) {
            return response('', 304, ['ETag' => $etag, ...$extraHeaders]);
        }

        return response($body, 200, $headers);
    }

    /**
     * The text-fields log load names the text its state was written from (#2208),
     * the same `X-Wgw-Content-Tag` the legacy `format=yjs` read sends.
     *
     * @return array<string, string>
     */
    public static function stateContentTagHeader(?string $tag): array
    {
        return $tag === null ? [] : [CollabExternalWrite::CONTENT_TAG_HEADER => $tag];
    }

    public static function archive(string $body): Response
    {
        return response($body, 200, [
            'Content-Type' => 'application/octet-stream',
            'X-Content-Type-Options' => 'nosniff',
        ]);
    }

    public static function epochQuery(Request $request): string
    {
        $epoch = $request->query('epoch');
        if (! is_string($epoch) || preg_match('/^e(0|[0-9a-f]{16})$/', $epoch) !== 1) {
            throw new CollabLogProblem(400, 'bad_request', 'epoch must be an epoch id.');
        }

        return $epoch;
    }
}
