<?php

declare(strict_types=1);

namespace App\Http\Middleware;

use App\Http\Support\JmapUploadContentType;
use App\Services\Versions\VersionLimits;
use Closure;
use Illuminate\Foundation\Http\Middleware\ConvertEmptyStringsToNull;
use Illuminate\Foundation\Http\Middleware\TrimStrings;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

/**
 * The checkpoint upload's body cap before parsing (Epic #2399, spec § API,
 * `CHECKPOINT_MAX_BODY_BYTES`). A declared `Content-Length` over the cap, or
 * a body that passes it while read, is 413 `payload_too_large` before any
 * JSON is decoded. The controller parses the capped copy in
 * {@see BODY_ATTRIBUTE}.
 *
 * `Request::capture()` decodes any `application/json` body, so `index.php`
 * hides the JSON type for this route first
 * ({@see JmapUploadContentType::mask()}). TrimStrings and
 * ConvertEmptyStringsToNull are global, so {@see register()} makes them skip
 * this route. As for `CspReportBodyLimit`, the SAPI still buffers up to
 * `post_max_size` first.
 */
final class VersionCheckpointBodyLimit
{
    public const BODY_ATTRIBUTE = 'version_checkpoint_body';

    public const ROUTE = 'api/v1/files/versions/checkpoints';

    public static function register(): void
    {
        $skip = static fn (Request $request): bool => $request->is(self::ROUTE);
        TrimStrings::skipWhen($skip);
        ConvertEmptyStringsToNull::skipWhen($skip);
    }

    /**
     * @param  Closure(Request): Response  $next
     */
    public function handle(Request $request, Closure $next): Response
    {
        $declared = $request->headers->get('Content-Length');
        if (is_string($declared) && preg_match('/^[0-9]+$/', $declared) === 1) {
            $digits = ltrim($declared, '0');
            if (strlen($digits) > 10 || (int) $digits > VersionLimits::CHECKPOINT_MAX_BODY_BYTES) {
                return self::tooLarge();
            }
        }
        $resource = $request->getContent(true);
        if (! is_resource($resource)) {
            return self::tooLarge();
        }
        $body = stream_get_contents($resource, VersionLimits::CHECKPOINT_MAX_BODY_BYTES + 1);
        if (! is_string($body) || strlen($body) > VersionLimits::CHECKPOINT_MAX_BODY_BYTES) {
            return self::tooLarge();
        }
        $request->attributes->set(self::BODY_ATTRIBUTE, $body);

        return $next($request);
    }

    private static function tooLarge(): JsonResponse
    {
        return response()->json([
            'error' => 'The checkpoint upload is larger than '.VersionLimits::CHECKPOINT_MAX_BODY_BYTES.' bytes. Send smaller batches.',
            'code' => 'payload_too_large',
        ], 413);
    }
}
