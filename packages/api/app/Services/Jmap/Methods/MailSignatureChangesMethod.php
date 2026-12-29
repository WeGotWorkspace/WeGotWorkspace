<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Jmap\JmapAccountStateCodec;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodException;
use App\Services\Jmap\Methods\Concerns\ValidatesChangesArguments;
use App\Services\Mail\Signatures\MailSignatureStore;

/**
 * MailSignature/changes (urn:wgw:jmap:mail-signatures, #401): a diff of two states, each a map of
 * signature id to version. A mailbox connected again or a Team left moves the version of the
 * signatures for it, so they read as `updated`. `hasMoreChanges` is false: a user has at most
 * {@see MailSignatureStore::MAX_SIGNATURES}.
 */
final class MailSignatureChangesMethod implements JmapMethodInterface
{
    use ValidatesChangesArguments;

    public function __construct(private readonly MailSignatureStore $signatures) {}

    public static function name(): string
    {
        return 'MailSignature/changes';
    }

    public static function capability(): string
    {
        return JmapCapabilities::MAIL_SIGNATURES;
    }

    public function requiresAccountId(): bool
    {
        return true;
    }

    public function handle(string $username, array $args): array
    {
        $sinceState = $this->sinceState($args);
        $before = JmapAccountStateCodec::decompose($sinceState);
        if ($before === null) {
            throw new JmapMethodException('cannotCalculateChanges', 'Sync state is invalid or expired.');
        }
        $now = $this->signatures->versions($username);

        $created = [];
        $updated = [];
        foreach ($now as $id => $version) {
            if (! array_key_exists($id, $before)) {
                $created[] = (string) $id;
            } elseif ($before[$id] !== $version) {
                $updated[] = (string) $id;
            }
        }
        $destroyed = array_map('strval', array_keys(array_diff_key($before, $now)));

        return [
            'accountId' => $username,
            'oldState' => $sinceState,
            'newState' => JmapAccountStateCodec::compose($now),
            'hasMoreChanges' => false,
            'created' => $created,
            'updated' => $updated,
            'destroyed' => $destroyed,
        ];
    }
}
