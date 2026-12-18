<?php

declare(strict_types=1);

namespace App\Services\Tasks\Conversion;

use Sabre\VObject\Component\VTodo;

/**
 * RELATED-TO ↔ JSCalendar `relatedTo` (RFC 8984 §4.1.3) for tasks (#1415).
 *
 * Each RELATED-TO line is one entry keyed by the related UID; its RELTYPE,
 * lower-cased, is a key of `Relation.relation`. A line without RELTYPE is a
 * parent link (RFC 5545 §3.8.4.5 default). Writing gives one line per relation
 * key, so CHILD, SIBLING and RFC 9253 types round-trip as well as PARENT.
 */
final class TaskRelatedTo
{
    public const PROPERTY = 'RELATED-TO';

    public const MAX_ENTRIES = 64;

    private const RELATION_KEY = '/^[a-z0-9-]{1,64}$/';

    /**
     * @return array<string, array{'@type': string, relation: array<string, true>}>
     */
    public static function fromVtodo(VTodo $todo): array
    {
        $related = [];
        foreach ($todo->select(self::PROPERTY) as $property) {
            $uid = trim((string) $property->getValue());
            if ($uid === '') {
                continue;
            }
            $type = isset($property['RELTYPE']) ? strtolower(trim((string) $property['RELTYPE'])) : '';
            $key = preg_match(self::RELATION_KEY, $type) === 1 ? $type : 'parent';
            $related[$uid] ??= ['@type' => 'Relation', 'relation' => []];
            $related[$uid]['relation'][$key] = true;
        }

        return $related;
    }

    /**
     * @param  array<string, mixed>  $task
     */
    public static function writeToVtodo(VTodo $todo, array $task): void
    {
        $related = $task['relatedTo'] ?? null;
        if (! array_key_exists('relatedTo', $task)) {
            $related = self::legacyParent($task);
        }
        if (! is_array($related)) {
            return;
        }
        $own = is_string($task['uid'] ?? null) ? trim($task['uid']) : '';
        foreach ($related as $uid => $entry) {
            $uid = trim((string) $uid);
            // A link to the task itself is refused before this point; dropped here as a last guard.
            if ($uid === '' || $uid === $own || preg_match('/[\x00-\x1F\x7F]/', $uid) === 1) {
                continue;
            }
            $keys = self::relationKeys($entry);
            if ($keys === []) {
                $todo->add(self::PROPERTY, $uid);

                continue;
            }
            foreach ($keys as $key) {
                $todo->add(self::PROPERTY, $uid, ['RELTYPE' => strtoupper($key)]);
            }
        }
    }

    /**
     * A client cache from before `relatedTo` existed holds the link only as
     * `icsProps['RELATED-TO']`; a write without `relatedTo` keeps it as a parent link.
     *
     * @param  array<string, mixed>  $task
     * @return array<string, array{'@type': string, relation: array<string, true>}>|null
     */
    private static function legacyParent(array $task): ?array
    {
        $props = $task['icsProps'] ?? null;
        if (! is_array($props)) {
            return null;
        }
        foreach ($props as $name => $value) {
            if (is_string($name) && strtoupper($name) === self::PROPERTY && is_string($value) && trim($value) !== '') {
                return [trim($value) => ['@type' => 'Relation', 'relation' => ['parent' => true]]];
            }
        }

        return null;
    }

    /**
     * Why a `relatedTo` value is refused, or null when it is valid. `null` and an
     * empty map clear the links.
     */
    public static function validationError(mixed $value, ?string $ownUid = null): ?string
    {
        if ($value === null) {
            return null;
        }
        if (! is_array($value) || ($value !== [] && array_is_list($value))) {
            return 'relatedTo must be an object keyed by UID.';
        }
        if (count($value) > self::MAX_ENTRIES) {
            return 'relatedTo has more than '.self::MAX_ENTRIES.' entries.';
        }
        foreach ($value as $uid => $entry) {
            $uid = (string) $uid;
            if (trim($uid) === '' || strlen($uid) > 255 || preg_match('/[\x00-\x1F\x7F]/', $uid) === 1) {
                return 'relatedTo keys must be UIDs of 1 to 255 characters.';
            }
            if ($ownUid !== null && $uid === $ownUid) {
                return 'A task cannot be related to itself.';
            }
            if (! is_array($entry) || ($entry !== [] && array_is_list($entry))) {
                return 'Each relatedTo entry must be a Relation object.';
            }
            if (isset($entry['@type']) && $entry['@type'] !== 'Relation') {
                return 'A relatedTo entry @type must be Relation.';
            }
            $relation = $entry['relation'] ?? [];
            if (! is_array($relation) || ($relation !== [] && array_is_list($relation))) {
                return 'Relation.relation must be an object.';
            }
            foreach ($relation as $key => $flag) {
                if (preg_match(self::RELATION_KEY, (string) $key) !== 1 || $flag !== true) {
                    return 'Relation.relation keys must be lower-case relation types set to true.';
                }
            }
        }

        return null;
    }

    /**
     * @return list<string>
     */
    private static function relationKeys(mixed $entry): array
    {
        $relation = is_array($entry) ? ($entry['relation'] ?? null) : null;
        if (! is_array($relation)) {
            return [];
        }
        $keys = [];
        foreach ($relation as $key => $flag) {
            if ($flag === true && preg_match(self::RELATION_KEY, (string) $key) === 1) {
                $keys[] = (string) $key;
            }
        }

        return $keys;
    }
}
