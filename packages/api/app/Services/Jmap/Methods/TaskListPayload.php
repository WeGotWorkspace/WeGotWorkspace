<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Exceptions\ApiHttpException;

/**
 * Translates a -07 TaskList create or PatchObject into the REST payload of
 * TaskListRepository (Epic #3170).
 *
 * Writable: `name`, `description`, `color`, `sortOrder`, `shareWith`, and on update
 * `isSubscribed`, plus the vendor `wgw:groupSlug` (the owning Team; a change moves
 * the owner). Properties this server fixes are accepted only with the value it
 * would return (`isVisible: true`, `timeZone: null`, no default alerts); any other
 * property is `invalidProperties`.
 *
 * `shareWith` replaces the whole map: sharees left out are revoked. A
 * `shareWith/<id>` pointer sets or (with null) revokes one sharee. Rights are the
 * -07 TaskRights; `mayWrite` decides read or read-write, as on REST.
 */
final class TaskListPayload
{
    private const WRITABLE = ['name', 'description', 'color', 'sortOrder', 'shareWith'];

    /** Fixed properties, accepted only with this value. */
    private const FIXED = [
        'isVisible' => true,
        'timeZone' => null,
        'defaultAlertsWithTime' => null,
        'defaultAlertsWithoutTime' => null,
    ];

    /**
     * @return array{0: array<string, mixed>, 1: array<string, mixed>|null} REST create payload, and the shareWith to set after it
     */
    public static function forCreate(mixed $payload): array
    {
        if (! is_array($payload) || ($payload !== [] && array_is_list($payload))) {
            throw new ApiHttpException(400, 'TaskList create entry must be an object.', 'invalidProperties');
        }
        $rest = [];
        $invalid = [];
        $shareWith = null;
        foreach ($payload as $key => $value) {
            $key = (string) $key;
            if ($key === 'shareWith') {
                if ($value !== null) {
                    $shareWith = self::shareMap($value);
                }
            } elseif (in_array($key, self::WRITABLE, true)) {
                $rest[$key] = $value;
            } elseif ($key === 'wgw:groupSlug') {
                $rest['groupSlug'] = $value;
            } elseif ($key === 'isSubscribed') {
                if ($value !== true) {
                    $invalid[] = $key;
                }
            } elseif (! self::isFixedValue($key, $value)) {
                $invalid[] = $key;
            }
        }
        self::refuse($invalid);

        return [$rest, $shareWith];
    }

    /**
     * @param  array<string, mixed>  $current  the -07 TaskList before the patch
     * @return array<string, mixed> REST update payload
     */
    public static function forUpdate(mixed $patch, array $current): array
    {
        if (! is_array($patch) || ($patch !== [] && array_is_list($patch))) {
            throw new ApiHttpException(400, 'TaskList update entry must be an object.', 'invalidProperties');
        }
        $rest = [];
        $invalid = [];
        foreach ($patch as $key => $value) {
            $key = (string) $key;
            if (str_starts_with($key, 'shareWith/')) {
                $id = self::pointerSegment(substr($key, strlen('shareWith/')));
                if ($id === null || ($value !== null && ! is_array($value))) {
                    $invalid[] = $key;

                    continue;
                }
                $rest['shareWith'] = [...(is_array($rest['shareWith'] ?? null) ? $rest['shareWith'] : []), $id => $value];
            } elseif ($key === 'shareWith') {
                $rest['shareWith'] = $value === null ? null : self::replacingShareMap($value, $current);
            } elseif (in_array($key, self::WRITABLE, true) || $key === 'isSubscribed') {
                $rest[$key] = $value;
            } elseif ($key === 'wgw:groupSlug') {
                $rest['groupSlug'] = $value;
            } elseif (! self::isFixedValue($key, $value) && ($current[$key] ?? null) !== $value) {
                // A client may send back a server-set property unchanged.
                $invalid[] = $key;
            }
        }
        self::refuse($invalid);

        return $rest;
    }

    /**
     * @return array<string, mixed>
     */
    private static function shareMap(mixed $value): array
    {
        if (! is_array($value) || ($value !== [] && array_is_list($value))) {
            throw new ApiHttpException(400, 'shareWith must be an object or null.', 'invalidProperties', ['shareWith']);
        }

        return $value;
    }

    /**
     * @param  array<string, mixed>  $current
     * @return array<string, mixed>
     */
    private static function replacingShareMap(mixed $value, array $current): array
    {
        $next = self::shareMap($value);
        $existing = is_array($current['shareWith'] ?? null) ? $current['shareWith'] : [];
        foreach (array_keys($existing) as $id) {
            if (! array_key_exists($id, $next)) {
                $next[(string) $id] = null;
            }
        }

        return $next;
    }

    /** One RFC 6901 segment (`~1` is `/`, `~0` is `~`); null for a deeper pointer. */
    private static function pointerSegment(string $segment): ?string
    {
        if ($segment === '' || str_contains($segment, '/')) {
            return null;
        }

        return str_replace(['~1', '~0'], ['/', '~'], $segment);
    }

    private static function isFixedValue(string $key, mixed $value): bool
    {
        return array_key_exists($key, self::FIXED) && self::FIXED[$key] === $value;
    }

    /** @param  list<string>  $invalid */
    private static function refuse(array $invalid): void
    {
        if ($invalid !== []) {
            throw new ApiHttpException(400, 'Unknown or server-set TaskList properties.', 'invalidProperties', $invalid);
        }
    }
}
