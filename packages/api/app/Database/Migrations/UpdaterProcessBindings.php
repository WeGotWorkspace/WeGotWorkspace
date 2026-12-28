<?php

declare(strict_types=1);

namespace App\Database\Migrations;

use App\Dav\Storage\DavPayloadCodec;
use App\Dav\Storage\PlainDavPayloadCodec;
use App\Services\Notify\NotificationViews;
use Illuminate\Contracts\Container\Container;

/**
 * Bindings a migration needs that an older release's service providers never
 * registered.
 *
 * The in-app updater of an older release swaps the files and then runs the
 * new migrations in its own PHP process (see PendingSchemaMigrations). That
 * process booted the old providers: classes load from the new files, but a
 * binding the new providers add is missing, and resolving a service that
 * needs it stops the update. A migration that resolves such a service calls
 * {@see ensure()} first. In a process that booted the current providers it
 * changes nothing.
 *
 * Keep this a class of its own: a class the old process already loaded keeps
 * its old code, and no older release loads this one.
 */
final class UpdaterProcessBindings
{
    public static function ensure(Container $app): void
    {
        // Calendar and card payloads are read through the codec (#3037).
        if (! $app->bound(DavPayloadCodec::class)) {
            $app->singleton(DavPayloadCodec::class, PlainDavPayloadCodec::class);
        }
        // Notification rows are read through their sources (#3034).
        if (! $app->bound(NotificationViews::class)) {
            NotificationViews::register($app);
        }
    }
}
