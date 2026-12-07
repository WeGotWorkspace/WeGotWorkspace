<?php

declare(strict_types=1);

namespace App\Services\Notify;

/**
 * Copy for `tasks.mentioned`, `docs.mentioned` and `sheets.mentioned` (#2591):
 * "{actor} mentioned you on {label}" with the comment as body. Only people who
 * may read the subject ever get a row, so the label and snippet are theirs to see.
 */
final class ThreadMentionedNotify
{
    public const ACTION = 'mentioned';

    /**
     * @param  array<string, mixed>  $data  actor, summary (the subject label), snippet
     * @return array{title: string, body: string|null}
     */
    public static function formatCopy(string $domain, array $data): array
    {
        $actor = trim((string) ($data['actor'] ?? ''));
        $label = trim((string) ($data['summary'] ?? ''));
        $snippet = isset($data['snippet']) && is_string($data['snippet']) ? trim($data['snippet']) : '';
        $where = $label !== '' ? $label : match ($domain) {
            'sheets' => 'a spreadsheet',
            'tasks' => 'a task',
            default => 'a document',
        };

        return [
            'title' => ($actor !== '' ? $actor : 'Someone').' mentioned you on '.$where,
            'body' => $snippet !== '' ? $snippet : null,
        ];
    }

    public static function dedupeKey(string $domain, string $subjectId): string
    {
        return $domain.'.mentioned:'.trim($subjectId);
    }
}
