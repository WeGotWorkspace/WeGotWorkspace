<?php

declare(strict_types=1);

namespace App\Services\Notify;

use App\Models\Notification;
use App\Services\Guest\ExternalUserGate;

/**
 * What the bell tells someone from outside (Epic #2840): replies and mentions on files they can
 * read, and a mention in a channel they are on (a Project collaborator's Project channel, Epic
 * #2841; a mention only reaches the channel's roster), nothing else. Their rows never carry a storage path: it names the owner, a Team and the
 * folders above what was shared. The path stays on the stored row, so access checks can still
 * find it; it is left out of what the bell and a push send.
 */
final class ExternalNotifications
{
    /** @var list<string> */
    public const ACTIONS = ['docs.thread_activity', 'docs.mentioned', 'sheets.mentioned', 'chat.mentioned'];

    public function __construct(private readonly ExternalUserGate $gate) {}

    /** False for an event someone from outside never gets. */
    public function allows(string $principal, string $domain, string $action): bool
    {
        return ! $this->gate->isExternal($principal)
            || in_array($domain.'.'.$action, self::ACTIONS, true);
    }

    /** The link to store: by node id, or the app's home, never `?file=<path>`. */
    public function navigate(string $principal, string $navigate): string
    {
        if (! $this->gate->isExternal($principal)) {
            return $navigate;
        }
        $query = parse_url($navigate, PHP_URL_QUERY);
        if (! is_string($query)) {
            return $navigate;
        }
        parse_str($query, $params);
        if (! array_key_exists('file', $params)) {
            return $navigate;
        }

        return (string) (parse_url($navigate, PHP_URL_PATH) ?: '/');
    }

    /**
     * The row's facts as its reader may see them.
     *
     * @return array<string, mixed>|null
     */
    public function facts(Notification $row): ?array
    {
        return $this->filter((string) $row->principal, is_array($row->data) ? $row->data : null);
    }

    /**
     * Facts as `$principal` may see them: without the path for someone from outside.
     *
     * @param  array<string, mixed>|null  $data
     * @return array<string, mixed>|null
     */
    public function filter(string $principal, ?array $data): ?array
    {
        if ($data === null || $data === []) {
            return null;
        }
        if (! $this->gate->isExternal($principal)) {
            return $data;
        }
        unset($data['path']);

        return $data === [] ? null : $data;
    }

    /** A Team slug or Project id names where a file lives: none for someone from outside. */
    public function scope(Notification $row, ?string $value): ?string
    {
        return $this->gate->isExternal((string) $row->principal) ? null : $value;
    }
}
