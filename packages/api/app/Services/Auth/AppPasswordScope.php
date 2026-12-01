<?php

declare(strict_types=1);

namespace App\Services\Auth;

/**
 * What an app password may reach (#2511): a service and, for `carddav`, one
 * address book by id. A sign-in with the account password, or with an app
 * password that has no limit, is {@see self::all()}.
 */
final readonly class AppPasswordScope
{
    public const string ALL = 'all';

    public const string CARDDAV = 'carddav';

    public const string CALDAV = 'caldav';

    public const string FILES = 'files';

    public const string MEET = 'meet';

    /** @var list<string> */
    public const array SERVICES = [self::ALL, self::CARDDAV, self::CALDAV, self::FILES, self::MEET];

    public function __construct(public string $service = self::ALL, public ?string $collection = null) {}

    public static function all(): self
    {
        return new self;
    }

    public function isAll(): bool
    {
        return $this->service === self::ALL;
    }

    /**
     * Meet Basic takes `all` and `meet`; DAV takes everything but `meet`.
     */
    public function allowsMeet(): bool
    {
        return $this->service === self::ALL || $this->service === self::MEET;
    }

    public function allowsDav(): bool
    {
        return $this->service !== self::MEET;
    }
}
