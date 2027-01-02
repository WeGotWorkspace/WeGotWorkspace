<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin\Federation;

use App\Services\Jmap\Admin\AdminDirectoryType;

/**
 * A federation type of urn:wgw:jmap:admin (#3232): an admin type ({@see AdminDirectoryType})
 * whose `Foo/query` may filter by equality on some properties.
 */
interface FederationType extends AdminDirectoryType
{
    /**
     * Filter conditions `Foo/query` takes: each is a property the record must equal.
     *
     * @return list<string>
     */
    public function filterConditions(): array;
}
