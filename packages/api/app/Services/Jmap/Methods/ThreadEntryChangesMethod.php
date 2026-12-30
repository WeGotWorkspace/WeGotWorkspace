<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Exceptions\ApiHttpException;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodException;
use App\Services\Jmap\Methods\Concerns\ValidatesChangesArguments;
use App\Services\Threads\Jmap\ThreadEntryAccountState;

/**
 * ThreadEntry/changes (#3224): every entry changed in a place the user can read
 * ({@see ThreadEntryAccountState}), paged with `hasMoreChanges`. A place that
 * became readable replays as `created`.
 */
final class ThreadEntryChangesMethod implements JmapMethodInterface
{
    use ValidatesChangesArguments;

    public function __construct(private readonly ThreadEntryAccountState $state) {}

    public static function name(): string
    {
        return 'ThreadEntry/changes';
    }

    public static function capability(): string
    {
        return JmapCapabilities::THREADS;
    }

    public function requiresAccountId(): bool
    {
        return true;
    }

    public function handle(string $username, array $args): array
    {
        $since = $this->sinceState($args);
        $maxChanges = $args['maxChanges'] ?? null;
        try {
            $changes = $this->state->changes($username, $since, is_int($maxChanges) ? $maxChanges : null);
        } catch (ApiHttpException $exception) {
            throw new JmapMethodException('cannotCalculateChanges', $exception->getMessage());
        }

        return ['accountId' => $username] + $changes;
    }
}
