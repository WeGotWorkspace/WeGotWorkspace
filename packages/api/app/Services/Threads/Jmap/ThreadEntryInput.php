<?php

declare(strict_types=1);

namespace App\Services\Threads\Jmap;

use App\Exceptions\ApiHttpException;

/**
 * Checks the properties of a ThreadEntry/set create or update (#3224), with the bounds the REST
 * request classes had (ids up to 26 characters, `changeId` up to 128, `scopeId` and mention ids
 * up to 255, at most 50 mentions, an emoji of 1 to 64 characters). A bad property refuses the
 * one entry with `invalidProperties` naming it.
 */
final class ThreadEntryInput
{
    private const ULID = '/^[0-7][0-9A-HJKMNP-TV-Z]{25}$/';

    private const MAX_MENTIONS = 50;

    /** A creation id that is a ULID is the entry id; any other gets a fresh one. */
    public static function entryId(string $creationId, string $fresh): string
    {
        $upper = strtoupper($creationId);

        return preg_match(self::ULID, $upper) === 1 ? $upper : $fresh;
    }

    /**
     * @param  array<string, mixed>  $object
     * @param  list<string>  $allowed
     */
    public static function only(array $object, array $allowed): void
    {
        $unknown = array_values(array_diff(array_map('strval', array_keys($object)), $allowed));
        if ($unknown !== []) {
            throw self::invalid('These properties cannot be set here.', $unknown);
        }
    }

    /**
     * @param  array<string, mixed>  $object
     */
    public static function string(array $object, string $property, int $max = 0, bool $required = false): ?string
    {
        $value = $object[$property] ?? null;
        if ($value === null) {
            if ($required) {
                throw self::invalid($property.' is required.', [$property]);
            }

            return null;
        }
        if (! is_string($value) || ($max > 0 && mb_strlen($value) > $max)) {
            throw self::invalid($property.' must be a string'.($max > 0 ? ' of at most '.$max.' characters' : '').'.', [$property]);
        }

        return $value;
    }

    /**
     * @param  array<string, mixed>  $object
     */
    public static function nullableInt(array $object, string $property): ?int
    {
        $value = $object[$property] ?? null;
        if ($value !== null && ! is_int($value)) {
            throw self::invalid($property.' must be an integer or null.', [$property]);
        }

        return $value;
    }

    /**
     * @param  array<string, mixed>  $object
     */
    public static function bool(array $object, string $property): bool
    {
        if (! is_bool($object[$property] ?? null)) {
            throw self::invalid($property.' must be a boolean.', [$property]);
        }

        return $object[$property];
    }

    /**
     * @param  array<string, mixed>  $object
     */
    public static function emoji(array $object): string
    {
        $emoji = self::string($object, 'toggleReaction', 64, true) ?? '';
        if ($emoji === '') {
            throw self::invalid('toggleReaction must be an emoji.', ['toggleReaction']);
        }

        return $emoji;
    }

    /**
     * @param  array<string, mixed>  $object
     * @return list<array{id: string, displayName?: string}>
     */
    public static function mentions(array $object): array
    {
        $mentions = $object['mentions'] ?? [];
        if (! is_array($mentions) || ! array_is_list($mentions) || count($mentions) > self::MAX_MENTIONS) {
            throw self::invalid('mentions must be a list of at most '.self::MAX_MENTIONS.' people.', ['mentions']);
        }
        $out = [];
        foreach ($mentions as $mention) {
            if (! is_array($mention)) {
                throw self::invalid('Each mention is an object with an id.', ['mentions']);
            }
            $row = ['id' => self::string($mention, 'id', 255, true) ?? ''];
            $display = self::string($mention, 'displayName', 255);
            if ($display !== null) {
                $row['displayName'] = $display;
            }
            $out[] = $row;
        }

        return $out;
    }

    /**
     * The Docs-only create properties, checked.
     *
     * @param  array<string, mixed>  $create
     * @return array<string, mixed>
     */
    public static function docCreate(array $create): array
    {
        $kind = $create['kind'] ?? 'comment';
        if (! in_array($kind, ['comment', 'suggestion'], true)) {
            throw self::invalid('kind must be comment or suggestion.', ['kind']);
        }

        return [
            'kind' => $kind,
            'changeId' => self::string($create, 'changeId', 128),
            'anchorText' => self::string($create, 'anchorText') ?? '',
            'anchorFrom' => self::nullableInt($create, 'anchorFrom'),
            'anchorTo' => self::nullableInt($create, 'anchorTo'),
            'anchorOccurrence' => self::nullableInt($create, 'anchorOccurrence'),
        ];
    }

    /**
     * The Docs root patch, checked: the shape DocsThreadRepository::patch() takes.
     *
     * @param  array<string, mixed>  $patch
     * @return array{resolved?: bool, archived?: bool, changeId?: string, anchorText?: string|null, anchorFrom?: int|null, anchorTo?: int|null}
     */
    public static function docPatch(array $patch): array
    {
        $out = [];
        foreach (['resolved', 'archived'] as $flag) {
            if (array_key_exists($flag, $patch)) {
                $out[$flag] = self::bool($patch, $flag);
            }
        }
        $changeId = self::string($patch, 'changeId', 128);
        if ($changeId !== null) {
            $out['changeId'] = $changeId;
        }
        if (array_key_exists('anchorText', $patch)) {
            $out['anchorText'] = self::string($patch, 'anchorText');
        }
        foreach (['anchorFrom', 'anchorTo'] as $anchor) {
            if (array_key_exists($anchor, $patch)) {
                $out[$anchor] = self::nullableInt($patch, $anchor);
            }
        }

        return $out;
    }

    /**
     * @param  list<string>  $properties
     */
    public static function invalid(string $message, array $properties): ApiHttpException
    {
        return new ApiHttpException(400, $message, 'invalidProperties', $properties);
    }
}
