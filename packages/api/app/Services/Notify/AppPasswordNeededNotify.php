<?php

declare(strict_types=1);

namespace App\Services\Notify;

/**
 * Words `security.app_password_needed` from its one fact, `deadline` (#3034):
 * `now`, or the `Y-m-d` day from which only app passwords work. The row keeps
 * no copy of its own; this is the text people saw before references.
 */
final class AppPasswordNeededNotify
{
    public const string TITLE = 'Create an app password for your calendar and contacts apps';

    /**
     * @return array{deadline: string}
     */
    public static function eventData(string $deadline): array
    {
        return ['deadline' => $deadline];
    }

    /**
     * @param  array<string, mixed>  $data
     * @return array{title: string, body: string|null}
     */
    public static function formatCopy(array $data): array
    {
        return [
            'title' => self::TITLE,
            'body' => 'A calendar, contacts or files app signs in with your account password. Your workspace accepts only app passwords '
                .self::when($data['deadline'] ?? null).'. Create one in Settings → Security.',
        ];
    }

    private static function when(mixed $deadline): string
    {
        if (NotificationCopyFormatter::isDateOnly($deadline)) {
            $day = \DateTimeImmutable::createFromFormat('!Y-m-d', trim((string) $deadline), new \DateTimeZone('UTC'));
            if ($day !== false) {
                return 'from '.$day->format('j F Y');
            }
        }

        return 'now';
    }
}
