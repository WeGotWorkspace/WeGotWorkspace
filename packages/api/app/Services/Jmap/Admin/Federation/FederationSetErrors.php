<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin\Federation;

use App\Exceptions\ApiHttpException;

/**
 * The SetError of a refused federation write (#3232). The type follows the HTTP status the REST
 * route answered; `code` keeps the API code, so a client tells, say, a taken address from an
 * unreachable one.
 */
final class FederationSetErrors
{
    /**
     * @return array<string, mixed>
     */
    public static function from(ApiHttpException $e): array
    {
        $status = $e->apiErrorStatus();
        $type = match (true) {
            // RFC 8620 §5.3: a singleton type is never created or destroyed.
            $e->errorCode() === 'singleton' => 'singleton',
            $status === 404 => 'notFound',
            $status === 429 => 'rateLimit',
            $status === 400, $status === 422 => 'invalidProperties',
            $status >= 500 => 'serverFail',
            default => 'forbidden',
        };
        $error = ['type' => $type, 'description' => $e->getMessage(), 'code' => (string) $e->errorCode()];
        if ($type === 'invalidProperties') {
            $error['properties'] = $e->invalidProperties();
        }
        if ($type === 'rateLimit') {
            $error['retryAfter'] = max(1, (int) ($e->apiErrorHeaders()['Retry-After'] ?? 1));
        }

        return $error;
    }
}
