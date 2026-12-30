<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin;

/**
 * One JMAP type of urn:wgw:jmap:admin (#3230): a site-wide list the admin manages, read
 * from the store that already holds it. Its state is a digest of the records
 * ({@see AdminDirectoryStates}), so a change by any path (this capability, a Team admin
 * adding a member, a user editing their own name, the console) moves it without a hook.
 */
interface AdminDirectoryType
{
    /** The JMAP type name, e.g. "AdminUser". */
    public function name(): string;

    /**
     * Every record, in the type's one fixed order, each with a string `id`.
     *
     * @return list<array<string, mixed>>
     */
    public function records(): array;

    /**
     * Properties that are JMAP id sets (`{ id: true }`): sent as a JSON object, also when empty.
     *
     * @return list<string>
     */
    public function idSetProperties(): array;
}
