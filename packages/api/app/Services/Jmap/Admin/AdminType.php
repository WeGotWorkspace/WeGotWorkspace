<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin;

/**
 * One JMAP type of urn:wgw:jmap:admin (Epic #3216): an organization-wide list read from the
 * store that already holds it. Nothing is copied. The state is a digest of the records
 * ({@see AdminStates}), so a change by any path (a JMAP write, a sign-in, an expiry) moves it
 * without a hook in that path.
 */
interface AdminType
{
    /** The JMAP type name, e.g. "FederationPartner". */
    public function name(): string;

    /**
     * Every record, in list order, each with a string `id`.
     *
     * @return list<array<string, mixed>>
     */
    public function records(): array;

    /**
     * Filter conditions `Foo/query` takes: each is a property the record must equal.
     *
     * @return list<string>
     */
    public function filterConditions(): array;
}
