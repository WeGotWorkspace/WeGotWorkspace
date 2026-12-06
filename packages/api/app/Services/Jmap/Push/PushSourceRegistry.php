<?php

declare(strict_types=1);

namespace App\Services\Jmap\Push;

/**
 * The list of push sources, in id order (Epic #2525). The order of the sources, and of the
 * types inside each, is the order of the types in the event id and the StateChange.
 *
 * The list lives in one place, `WgwServiceProvider`. A new source is one class and one line there.
 */
final class PushSourceRegistry
{
    /** @var list<PushStateSource> */
    private readonly array $sources;

    /** @var array<string, PushStateSource> type => the source that owns it */
    private readonly array $byType;

    /**
     * @param  iterable<PushStateSource>  $sources
     */
    public function __construct(iterable $sources)
    {
        $list = [];
        $byType = [];
        $names = [];
        foreach ($sources as $source) {
            if (isset($names[$source->name()])) {
                throw new \LogicException('Two push sources are called '.$source->name());
            }
            $names[$source->name()] = true;
            foreach ($source->types() as $type) {
                if (isset($byType[$type])) {
                    throw new \LogicException('Push type '.$type.' belongs to two sources');
                }
                $byType[$type] = $source;
            }
            $list[] = $source;
        }
        $this->sources = $list;
        $this->byType = $byType;
    }

    /**
     * @return list<PushStateSource>
     */
    public function sources(): array
    {
        return $this->sources;
    }

    /**
     * Every push type in id order.
     *
     * @return list<string>
     */
    public function types(): array
    {
        return array_keys($this->byType);
    }

    public function sourceOf(string $type): PushStateSource
    {
        return $this->byType[$type] ?? throw new \LogicException('Unknown push type '.$type);
    }

    public function source(string $name): PushStateSource
    {
        foreach ($this->sources as $source) {
            if ($source->name() === $name) {
                return $source;
            }
        }

        throw new \LogicException('Unknown push state source '.$name);
    }
}
