<?php

declare(strict_types=1);

namespace App\Services\Notify;

use App\Models\Notification;
use App\Services\Notify\Sources\AlertDueNotificationSource;
use App\Services\Notify\Sources\CalendarSchedulingNotificationSource;
use App\Services\Notify\Sources\ChatNotificationSource;
use App\Services\Notify\Sources\CollectionSharedNotificationSource;
use App\Services\Notify\Sources\DocsNotificationSource;
use App\Services\Notify\Sources\MeetNotificationSource;
use App\Services\Notify\Sources\TaskMentionNotificationSource;
use App\Services\Notify\Sources\TaskNoticeNotificationSource;
use Illuminate\Contracts\Container\Container;
use Illuminate\Support\Facades\Log;

/**
 * Builds what a notification row shows from its source (#3034). Rows whose
 * kind has a {@see NotificationSource} and whose facts are references are
 * resolved as their reader, in one batch per source and reader; every other
 * row is served from its stored facts, as before. A source that is gone, or
 * that the reader may not see, shows the kind's neutral line and no facts.
 *
 * Scoped per request: {@see prime()} a batch, then read each row with
 * {@see of()}.
 */
final class NotificationViews
{
    /**
     * Each kind that stores references names its source here (#3034).
     *
     * @var list<class-string<NotificationSource>>
     */
    public const SOURCES = [
        AlertDueNotificationSource::class,
        CalendarSchedulingNotificationSource::class,
        ChatNotificationSource::class,
        CollectionSharedNotificationSource::class,
        DocsNotificationSource::class,
        MeetNotificationSource::class,
        TaskMentionNotificationSource::class,
        TaskNoticeNotificationSource::class,
    ];

    /** @var array<string, NotificationSource> by kind */
    private array $sources = [];

    /** @var array<string, NotificationView> by row id and facts hash */
    private array $views = [];

    /**
     * Binds the sources and the views, scoped to one request or job. Called by
     * the app's service provider, and by UpdaterProcessBindings::ensure() when
     * the previous release's updater runs migrations in its own process, where
     * the new provider's bindings were never registered.
     */
    public static function register(Container $app): void
    {
        $app->tag(self::SOURCES, NotificationSource::TAG);
        // Who is from outside is asked once per request or job: the inbox and its views share it.
        $app->scoped(ExternalNotifications::class);
        $app->scoped(self::class, static fn (Container $app): self => new self(
            $app->tagged(NotificationSource::TAG),
            $app->make(ExternalNotifications::class),
        ));
    }

    /**
     * @param  iterable<NotificationSource>  $sources
     */
    public function __construct(
        iterable $sources,
        private readonly ExternalNotifications $external,
    ) {
        foreach ($sources as $source) {
            foreach ($source->kinds() as $kind) {
                $this->sources[$kind] = $source;
            }
        }
    }

    /**
     * Resolves these rows' sources in batches, so the views that {@see of()}
     * then returns cost no further query. Each call starts from the sources
     * as they are now: an instance that outlives a request (a controller kept
     * on its route, a long-running loop) never serves an older view.
     *
     * @param  iterable<Notification>  $rows
     */
    public function prime(iterable $rows): void
    {
        $this->views = [];
        /** @var array<string, array{0: NotificationSource, 1: string, 2: list<Notification>}> $batches */
        $batches = [];
        foreach ($rows as $row) {
            $source = $this->sourceFor($row);
            if ($source === null) {
                continue;
            }
            $reader = (string) $row->principal;
            $batch = spl_object_id($source).' '.$reader;
            $batches[$batch] ??= [$source, $reader, []];
            $batches[$batch][2][] = $row;
        }
        foreach ($batches as [$source, $reader, $batchRows]) {
            $resolved = $this->resolveBatch($source, $reader, $batchRows);
            foreach ($batchRows as $row) {
                $this->views[$this->key($row)] = $this->viewFrom($row, $resolved[(string) $row->id] ?? null);
            }
        }
    }

    public function of(Notification $row): NotificationView
    {
        $key = $this->key($row);
        if (! isset($this->views[$key])) {
            if ($this->sourceFor($row) === null) {
                return $this->stored($row);
            }
            $this->prime([$row]);
        }

        return $this->views[$key];
    }

    /** The source that resolves rows of this kind, if the kind stores references. */
    public function sourceForKind(string $domain, string $action): ?NotificationSource
    {
        return $this->sources[$domain.'.'.$action] ?? null;
    }

    /**
     * @param  list<Notification>  $rows
     * @return array<string, array<string, mixed>|null> by row id, one entry per row
     */
    private function resolveBatch(NotificationSource $source, string $reader, array $rows): array
    {
        try {
            $resolved = $source->resolve($reader, $rows);
        } catch (\Throwable $e) {
            if (count($rows) === 1) {
                $this->logFailure($rows[0], $e);

                return [(string) $rows[0]->id => null];
            }
            // One row must not cost the others their text: try each alone.
            $resolved = [];
            foreach ($rows as $row) {
                $resolved += $this->resolveBatch($source, $reader, [$row]);
            }
        }
        $out = [];
        foreach ($rows as $row) {
            $id = (string) $row->id;
            $facts = $resolved[$id] ?? null;
            $out[$id] = is_array($facts) ? $facts : null;
        }

        return $out;
    }

    /**
     * @param  array<string, mixed>|null  $facts
     */
    private function viewFrom(Notification $row, ?array $facts): NotificationView
    {
        $domain = (string) $row->domain;
        $action = (string) $row->action;
        $neutral = NotificationNeutralTitle::for($domain, $action);
        if ($facts === null) {
            return new NotificationView(null, $neutral, null);
        }
        $copy = NotificationCopyFormatter::format($domain, $action, $facts, $neutral);

        return new NotificationView(
            $this->external->filter((string) $row->principal, $facts),
            $copy['title'],
            $copy['body'],
        );
    }

    private function stored(Notification $row): NotificationView
    {
        $copy = NotificationCopyFormatter::forNotification($row);

        return new NotificationView($this->external->facts($row), $copy['title'], $copy['body']);
    }

    private function sourceFor(Notification $row): ?NotificationSource
    {
        $source = $this->sources[$row->domain.'.'.$row->action] ?? null;
        $data = $row->data;

        return $source !== null && is_array($data) && $data !== [] && $source->handles($data) ? $source : null;
    }

    /** The row id and its facts: a row rewritten since (a supersede) resolves again. */
    private function key(Notification $row): string
    {
        return $row->id.' '.md5((string) json_encode($row->data));
    }

    private function logFailure(Notification $row, \Throwable $e): void
    {
        Log::error('notification_source_failed', [
            'notification' => (string) $row->id,
            'kind' => $row->domain.'.'.$row->action,
            'exception' => $e::class,
            'message' => $e->getMessage(),
        ]);
    }
}
