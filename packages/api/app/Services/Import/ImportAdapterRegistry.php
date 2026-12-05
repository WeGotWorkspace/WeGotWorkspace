<?php

declare(strict_types=1);

namespace App\Services\Import;

use App\Services\Import\Adapters\VcardImportAdapter;

/**
 * The import formats Import/set accepts. Slice 2 appends the ICS adapters here.
 */
final class ImportAdapterRegistry
{
    /** @var list<class-string<ImportFormatAdapter>> */
    public const ADAPTERS = [
        VcardImportAdapter::class,
    ];

    /**
     * The `kind` values, without building the adapters.
     *
     * @return list<string>
     */
    public static function kindNames(): array
    {
        return ['vcard'];
    }

    /** @var array<string, ImportFormatAdapter> */
    private array $byKind = [];

    /**
     * @param  list<ImportFormatAdapter>  $adapters
     */
    public function __construct(array $adapters)
    {
        foreach ($adapters as $adapter) {
            $this->byKind[$adapter->kind()] = $adapter;
        }
    }

    public function for(string $kind): ?ImportFormatAdapter
    {
        return $this->byKind[$kind] ?? null;
    }

    /**
     * @return list<string>
     */
    public function kinds(): array
    {
        return array_keys($this->byKind);
    }
}
