<?php

declare(strict_types=1);

namespace App\Services\GoogleMigration\Google;

use Sabre\VObject\Component\VCalendar;

/** Google Tasks and Keep items as iCalendar (#2930). Fixed UIDs so a re-run overwrites. */
final class GoogleItemConverter
{
    public const PRODID = '-//WeGotWorkspace//Google Workspace move//EN';

    /**
     * @param  array<string, mixed>  $task
     */
    public static function taskToIcs(array $task): string
    {
        $cal = new VCalendar(['PRODID' => self::PRODID]);
        $updated = self::utc((string) ($task['updated'] ?? 'now'));
        $props = [
            'UID' => 'google-task-'.$task['id'],
            'DTSTAMP' => $updated,
            'LAST-MODIFIED' => $updated,
            'SUMMARY' => (string) ($task['title'] ?? ''),
            'STATUS' => ($task['status'] ?? '') === 'completed' ? 'COMPLETED' : 'NEEDS-ACTION',
        ];
        $todo = $cal->add('VTODO', $props);
        if (is_string($task['notes'] ?? null) && $task['notes'] !== '') {
            $todo->add('DESCRIPTION', $task['notes']);
        }
        if (is_string($task['due'] ?? null)) {
            // Google keeps only the date of a due time.
            $todo->add('DUE', new \DateTimeImmutable(substr($task['due'], 0, 10)), ['VALUE' => 'DATE']);
        }
        if (is_string($task['completed'] ?? null)) {
            $todo->add('COMPLETED', self::utc($task['completed']));
        }
        if (is_string($task['parent'] ?? null)) {
            $todo->add('RELATED-TO', 'google-task-'.$task['parent'], ['RELTYPE' => 'PARENT']);
        }
        if (is_string($task['position'] ?? null) && ctype_digit($task['position'])) {
            $todo->add('X-APPLE-SORT-ORDER', (string) (int) ltrim($task['position'], '0'));
        }
        foreach ((array) ($task['links'] ?? []) as $link) {
            if (is_array($link) && is_string($link['link'] ?? null)) {
                $todo->add('URL', $link['link']);
            }
        }

        return $cal->serialize();
    }

    /**
     * Keep note as a VJOURNAL note; checklists become Markdown task lines.
     *
     * @param  array<string, mixed>  $note
     */
    public static function keepToIcs(array $note): string
    {
        $id = self::keepId($note);
        $cal = new VCalendar(['PRODID' => self::PRODID]);
        $journal = $cal->add('VJOURNAL', [
            'UID' => 'google-keep-'.$id,
            'DTSTAMP' => self::utc((string) ($note['updateTime'] ?? $note['createTime'] ?? 'now')),
            'CREATED' => self::utc((string) ($note['createTime'] ?? 'now')),
            'DESCRIPTION' => self::keepMarkdown($note),
            'CATEGORIES' => 'google-keep',
        ]);
        if (is_string($note['title'] ?? null) && $note['title'] !== '') {
            $journal->add('SUMMARY', $note['title']);
        }

        return $cal->serialize();
    }

    /**
     * @param  array<string, mixed>  $note
     */
    public static function keepId(array $note): string
    {
        $name = (string) ($note['name'] ?? '');

        return str_contains($name, '/') ? substr($name, strpos($name, '/') + 1) : $name;
    }

    /**
     * @param  array<string, mixed>  $note
     */
    public static function keepMarkdown(array $note): string
    {
        if (is_string($note['body']['text']['text'] ?? null)) {
            return $note['body']['text']['text'];
        }
        $items = $note['body']['list']['listItems'] ?? null;

        return is_array($items) ? implode("\n", self::checklist($items, 0)) : '';
    }

    /**
     * @param  array<mixed>  $items
     * @return list<string>
     */
    private static function checklist(array $items, int $depth): array
    {
        $lines = [];
        foreach ($items as $item) {
            if (! is_array($item)) {
                continue;
            }
            $lines[] = str_repeat('  ', $depth).'- ['.(($item['checked'] ?? false) ? 'x' : ' ').'] '.($item['text']['text'] ?? '');
            array_push($lines, ...self::checklist((array) ($item['childListItems'] ?? []), $depth + 1));
        }

        return $lines;
    }

    private static function utc(string $iso): \DateTimeImmutable
    {
        try {
            return (new \DateTimeImmutable($iso))->setTimezone(new \DateTimeZone('UTC'));
        } catch (\Exception) {
            return new \DateTimeImmutable('now', new \DateTimeZone('UTC'));
        }
    }
}
