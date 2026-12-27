<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

/**
 * Turns the REST task list (TaskListRepository) into the draft-ietf-jmap-tasks-07 §3
 * TaskList: the five -07 rights instead of the REST 8-property rights, and `wgw:`
 * vendor fields for what the app needs and -07 lacks (Epic #3170, spec decision 4).
 *
 * The REST flags fully determine the -07 rights: `mayWrite` is REST `mayWriteAll`,
 * `mayUpdatePrivate` follows it, and `mayShare`/`mayDelete` carry over. `mayDelete`
 * keeps the REST meaning: a sharee may "delete" (dismiss) their copy of the list.
 */
final class TaskListRightsMapper
{
    /** REST fields that move to a `wgw:` vendor field. */
    private const VENDOR_FIELDS = ['role', 'scope', 'groupSlug', 'projectId', 'isSharee'];

    /**
     * @param  array<string, mixed>  $list  REST-shaped task list
     * @return array<string, mixed>
     */
    public static function toJmap(array $list): array
    {
        $rest = is_array($list['myRights'] ?? null) ? $list['myRights'] : [];
        $shareWith = $list['shareWith'] ?? null;
        $mapped = null;
        if (is_array($shareWith)) {
            $mapped = [];
            foreach ($shareWith as $id => $rights) {
                $mapped[(string) $id] = self::shareeRights(is_array($rights) ? $rights : []);
            }
        }

        $taskList = [
            'id' => (string) ($list['id'] ?? ''),
            'name' => $list['name'] ?? null,
            'description' => $list['description'] ?? null,
            'color' => $list['color'] ?? null,
            'sortOrder' => (int) ($list['sortOrder'] ?? 0),
            'isSubscribed' => (bool) ($list['isSubscribed'] ?? true),
            // There is no per-user visibility yet: every list the user holds is shown.
            'isVisible' => true,
            'isDefault' => (bool) ($list['isDefault'] ?? false),
            'timeZone' => null,
            // There are no default alerts yet.
            'defaultAlertsWithTime' => null,
            'defaultAlertsWithoutTime' => null,
            'shareWith' => $mapped,
            'myRights' => self::rights($rest),
        ];
        foreach (self::VENDOR_FIELDS as $field) {
            $taskList['wgw:'.$field] = $list[$field] ?? null;
        }
        // A Project list follows its Project's name and color (#817 B1).
        $taskList['wgw:mayRename'] = (bool) ($rest['mayRename'] ?? true);

        return $taskList;
    }

    /**
     * The -07 TaskRights of the caller, from the REST `myRights`.
     *
     * @param  array<string, mixed>  $rest
     * @return array{mayReadItems: bool, mayWrite: bool, mayUpdatePrivate: bool, mayShare: bool, mayDelete: bool}
     */
    public static function rights(array $rest): array
    {
        $mayWrite = (bool) ($rest['mayWrite'] ?? $rest['mayWriteAll'] ?? false);

        return [
            'mayReadItems' => (bool) ($rest['mayReadItems'] ?? true),
            'mayWrite' => $mayWrite,
            'mayUpdatePrivate' => (bool) ($rest['mayUpdatePrivate'] ?? $mayWrite),
            'mayShare' => (bool) ($rest['mayShare'] ?? false),
            'mayDelete' => (bool) ($rest['mayDelete'] ?? false),
        ];
    }

    /**
     * A sharee's grant (REST `{mayRead, mayWrite, mayShare, mayDelete}`) as -07 TaskRights.
     *
     * @param  array<string, mixed>  $grant
     * @return array{mayReadItems: bool, mayWrite: bool, mayUpdatePrivate: bool, mayShare: bool, mayDelete: bool}
     */
    private static function shareeRights(array $grant): array
    {
        $mayWrite = (bool) ($grant['mayWrite'] ?? $grant['mayWriteAll'] ?? false);

        return [
            'mayReadItems' => (bool) ($grant['mayRead'] ?? $grant['mayReadItems'] ?? true),
            'mayWrite' => $mayWrite,
            'mayUpdatePrivate' => $mayWrite,
            'mayShare' => (bool) ($grant['mayShare'] ?? false),
            'mayDelete' => (bool) ($grant['mayDelete'] ?? false),
        ];
    }
}
