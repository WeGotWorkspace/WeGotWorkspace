<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Methods\Concerns\ValidatesSetArguments;
use App\Services\Mail\Signatures\MailSignatureSetError;
use App\Services\Mail\Signatures\MailSignatureStore;

/**
 * MailSignature/set (urn:wgw:jmap:mail-signatures, #401): create, update and destroy the
 * caller's own signatures. Writable: `name` (1–100 characters), `text` (plain text, 1–10000),
 * `sortOrder` (from 0; a new one goes last when absent) and `accountIds`, of which ids the caller
 * cannot use are dropped. At most 50 signatures (`overQuota`). `ifInState` guards against a save
 * from another device (`stateMismatch`); the whole call runs with the caller's rows locked.
 */
final class MailSignatureSetMethod implements JmapMethodInterface
{
    use ValidatesSetArguments;

    public function __construct(private readonly MailSignatureStore $signatures) {}

    public static function name(): string
    {
        return 'MailSignature/set';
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
        return $this->signatures->transaction($username, function () use ($username, $args): array {
            $oldState = $this->signatures->state($username);
            $this->guardIfInState($args, $oldState);
            [$create, $update, $destroy] = $this->setOperations($args);

            $created = [];
            $notCreated = [];
            foreach ($create as $creationId => $properties) {
                try {
                    $created[(string) $creationId] = ['id' => $this->signatures->create($username, $properties)];
                } catch (MailSignatureSetError $e) {
                    $notCreated[(string) $creationId] = $e->toSetError();
                }
            }
            $updated = [];
            $notUpdated = [];
            foreach ($update as $id => $patch) {
                try {
                    $this->signatures->update($username, (string) $id, $patch);
                    $updated[(string) $id] = null;
                } catch (MailSignatureSetError $e) {
                    $notUpdated[(string) $id] = $e->toSetError();
                }
            }
            $destroyed = [];
            $notDestroyed = [];
            foreach ($destroy as $id) {
                $id = is_scalar($id) ? (string) $id : '';
                try {
                    $this->signatures->destroy($username, $id);
                    $destroyed[] = $id;
                } catch (MailSignatureSetError $e) {
                    $notDestroyed[$id] = $e->toSetError();
                }
            }

            return [
                'accountId' => $username,
                'oldState' => $oldState,
                'newState' => $this->signatures->state($username),
                'created' => (object) $created,
                'updated' => (object) $updated,
                'destroyed' => $destroyed,
                'notCreated' => (object) $notCreated,
                'notUpdated' => (object) $notUpdated,
                'notDestroyed' => (object) $notDestroyed,
            ];
        });
    }
}
