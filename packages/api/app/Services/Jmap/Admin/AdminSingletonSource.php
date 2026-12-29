<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin;

/**
 * One install-wide admin object with the id `singleton` (like RFC 8621 VacationResponse):
 * AdminSettings, AdminSecurityPolicy, AdminStorage. Its state is a digest of the object, so
 * any write that changes what `/get` returns moves the state and rings the push type.
 */
interface AdminSingletonSource
{
    public const SINGLETON_ID = 'singleton';

    /** The JMAP type name. */
    public function type(): string;

    /**
     * The object without its id.
     *
     * @return array<string, mixed>
     */
    public function read(): array;
}
