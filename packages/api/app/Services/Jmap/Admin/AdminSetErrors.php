<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin;

use App\Exceptions\ApiHttpException;

/**
 * SetErrors of the admin types. A refused write keeps the REST error code in `code` and the
 * server's sentence in `description`, so the admin page shows the same message it showed
 * before the move to JMAP (Epic #3216).
 */
final class AdminSetErrors
{
    /**
     * @return array<string, mixed>
     */
    public static function fromApi(ApiHttpException $e): array
    {
        $code = $e->errorCode() ?? 'bad_request';
        $type = match (true) {
            $e->getStatusCode() === 429 => 'rateLimit',
            $e->getStatusCode() === 403 => 'forbidden',
            $e->getStatusCode() === 409 => 'forbidden',
            $e->getStatusCode() >= 500 => 'serverFail',
            default => 'invalidProperties',
        };

        return ['type' => $type, 'description' => $e->getMessage(), 'code' => $code, 'status' => $e->getStatusCode()];
    }

    /**
     * A service's InvalidArgumentException: the request named a value the server refuses.
     *
     * @return array<string, mixed>
     */
    public static function invalid(string $description, string $code = 'bad_request'): array
    {
        return ['type' => 'invalidProperties', 'description' => $description, 'code' => $code, 'status' => 400];
    }

    /**
     * The service cannot run the job now (the REST route answered 503).
     *
     * @return array<string, mixed>
     */
    public static function unavailable(string $description): array
    {
        return ['type' => 'serverFail', 'description' => $description, 'code' => 'unavailable', 'status' => 503];
    }

    /**
     * @param  list<string>  $properties
     * @return array<string, mixed>
     */
    public static function unknownProperties(array $properties): array
    {
        return [
            'type' => 'invalidProperties',
            'description' => 'These properties cannot be set: '.implode(', ', $properties).'.',
            'properties' => $properties,
            'status' => 400,
        ];
    }

    /**
     * @return array<string, mixed>
     */
    public static function singleton(string $type): array
    {
        return ['type' => 'singleton', 'description' => $type.' has one object, `singleton`; it can only be updated.'];
    }

    /**
     * @return array<string, mixed>
     */
    public static function notFound(): array
    {
        return ['type' => 'notFound'];
    }
}
