<?php

declare(strict_types=1);

namespace App\Services\Auth;

use App\Services\Calendars\CollectionKind;

/**
 * What an app password may reach (#2511): a set of apps, and whose things they may reach:
 * everyone's (`owner` null), the person's own (`personal`), or one Team's (`group-{slug}`).
 * `apps` null means every app, including ones added later: that is a sign-in with the
 * account password, or an app password with no limit. Only such a password signs in to
 * Meet Basic; Meet is not an app a password can be limited to.
 *
 * Calendar, Tasks and Notes are all CalDAV collections; they are told apart by the kind
 * of each collection ({@see CollectionKind}). Drive is the WebDAV files tree. A Team's
 * things are the `team~{slug}~…` collections of the person's home and `files/groups/{slug}`;
 * the person's own are every other collection and `files/users/{person}`.
 */
final readonly class AppPasswordScope
{
    public const string CONTACTS = 'contacts';

    public const string CALENDAR = 'calendar';

    public const string TASKS = 'tasks';

    public const string NOTES = 'notes';

    public const string DRIVE = 'drive';

    /** The owner value for the person's own things; a Team is `group-{slug}`. */
    public const string PERSONAL = 'personal';

    /** @var list<string> */
    public const array APPS = [self::CONTACTS, self::CALENDAR, self::TASKS, self::NOTES, self::DRIVE];

    /** @var list<string>|null */
    public ?array $apps;

    /**
     * @param  list<string>|null  $apps  null for every app
     */
    public function __construct(?array $apps = null, public ?string $owner = null)
    {
        if ($apps !== null) {
            $apps = array_values(array_unique($apps));
            usort($apps, static fn (string $a, string $b): int => self::order($a) <=> self::order($b));
        }
        $this->apps = $apps;
    }

    public static function all(): self
    {
        return new self;
    }

    /**
     * From the stored form: null or empty for every app, otherwise `contacts,calendar`.
     */
    public static function fromStored(?string $apps, ?string $owner): self
    {
        if ($apps === null || trim($apps) === '') {
            return new self(null, $owner);
        }

        return new self(explode(',', $apps), $owner);
    }

    public function stored(): ?string
    {
        return $this->apps === null ? null : implode(',', $this->apps);
    }

    public function isAll(): bool
    {
        return $this->apps === null && $this->owner === null;
    }

    public function has(string $app): bool
    {
        return $this->apps === null || in_array($app, $this->apps, true);
    }

    /** Meet Basic takes only a password with no limit on its apps or owner. */
    public function allowsMeet(): bool
    {
        return $this->isAll();
    }

    /** DAV takes a password with at least one app. */
    public function allowsDav(): bool
    {
        return $this->apps === null || $this->apps !== [];
    }

    /**
     * Whether things of this owner are reachable: `$teamSlug` null is the person's own.
     */
    public function allowsOwner(?string $teamSlug): bool
    {
        if ($this->owner === null) {
            return true;
        }

        return $teamSlug === null
            ? $this->owner === self::PERSONAL
            : $this->owner === 'group-'.$teamSlug;
    }

    /** Contacts is the only app. */
    public function isContactsOnly(): bool
    {
        return $this->apps === [self::CONTACTS];
    }

    /**
     * The kinds of CalDAV collection this scope reaches.
     *
     * @return list<string>
     */
    public function calendarKinds(): array
    {
        $kinds = [];
        if ($this->has(self::CALENDAR)) {
            $kinds[] = CollectionKind::EventCalendar->value;
        }
        if ($this->has(self::TASKS)) {
            $kinds[] = CollectionKind::TaskList->value;
        }
        if ($this->has(self::NOTES)) {
            $kinds[] = CollectionKind::Notebook->value;
        }

        return $kinds;
    }

    /**
     * Valid app ids only, and at least one.
     *
     * @param  array<mixed>  $apps
     */
    public static function knowsApps(array $apps): bool
    {
        foreach ($apps as $app) {
            if (! is_string($app) || ! in_array($app, self::APPS, true)) {
                return false;
            }
        }

        return $apps !== [];
    }

    private static function order(string $app): int
    {
        $at = array_search($app, self::APPS, true);

        return $at === false ? PHP_INT_MAX : $at;
    }
}
