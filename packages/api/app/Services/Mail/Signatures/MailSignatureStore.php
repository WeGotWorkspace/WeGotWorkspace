<?php

declare(strict_types=1);

namespace App\Services\Mail\Signatures;

use App\Models\MailAccount;
use App\Models\MailSignature;
use App\Services\Jmap\JmapAccountStateCodec;
use App\Services\Jmap\JmapPatchObject;
use App\Services\Mail\MailAccountAccess;
use Illuminate\Support\Facades\DB;

/**
 * A user's mail signatures (#401), the JMAP type `MailSignature`: the same on every device, and
 * only ever the user's own, on a Team mailbox too. Ordered by `sortOrder`: the first signature
 * for a mailbox is the one compose starts with.
 *
 * Clients name mailboxes by JMAP account id. That id is new when a mailbox is connected again,
 * so a row keeps the owner instead (`user`, `team:{slug}`) and the store maps it both ways. An
 * owner the user cannot use right now (left the Team, mailbox not connected) stays on the row
 * and comes back with the mailbox; a client never sees it, so an update keeps it.
 *
 * A create may carry `clientId`, the client's own id for it. A second create with the same
 * `clientId` changes nothing and answers with the first one's id: a client that lost the answer
 * to a create (offline, a closed tab) can send it again.
 *
 * @phpstan-type ApiSignature array{id: string, name: string, text: string, sortOrder: int, accountIds: list<string>}
 */
class MailSignatureStore
{
    public const MAX_SIGNATURES = 50;

    public const MAX_NAME = 100;

    public const MAX_TEXT = 10000;

    public const MAX_ACCOUNTS = 50;

    private const ID_PREFIX = 's';

    private const PROPERTIES = ['name', 'text', 'sortOrder', 'accountIds'];

    /** Create only and never read back: the client's own id for a create, so a retry is harmless. */
    private const CLIENT_ID = 'clientId';

    public function __construct(private readonly MailAccountAccess $access) {}

    /**
     * The user's signatures in their order.
     *
     * @return list<ApiSignature>
     */
    public function list(string $username): array
    {
        $owners = $this->ownersByJmapId($username);

        return array_map(fn (MailSignature $row): array => $this->toApi($row, $owners), $this->rows($username));
    }

    /** The JMAP state: each signature's version, which moves when it or its visible mailboxes change. */
    public function state(string $username): string
    {
        return JmapAccountStateCodec::compose($this->versions($username));
    }

    /**
     * Each signature's version, keyed by id, for /changes. Digits only (the state codec's rule):
     * the row's version, then a checksum of the mailboxes the user sees it for.
     *
     * @return array<string, string>
     */
    public function versions(string $username): array
    {
        $owners = $this->ownersByJmapId($username);
        $versions = [];
        foreach ($this->rows($username) as $row) {
            $signature = $this->toApi($row, $owners);
            $versions[$signature['id']] = $row->version.sprintf('%010u', crc32(implode(',', $signature['accountIds'])));
        }

        return $versions;
    }

    /** The signature compose starts with in this mailbox: the user's first that is for it. */
    public function defaultFor(string $username, MailAccount $account): ?MailSignature
    {
        $owner = self::ownerOf($account);
        foreach ($this->rows($username) as $row) {
            if (in_array($owner, self::decodeOwners($row->owners), true)) {
                return $row;
            }
        }

        return null;
    }

    /**
     * Runs one /set against the user's rows, locked, so two devices' writes go one after the other.
     *
     * @template T
     *
     * @param  callable(): T  $work
     * @return T
     */
    public function transaction(string $username, callable $work): mixed
    {
        return DB::connection('wgw')->transaction(static function () use ($username, $work): mixed {
            MailSignature::query()->where('username', $username)->lockForUpdate()->get(['id']);

            return $work();
        });
    }

    /** @return string the new id, or the id of the signature this create's `clientId` already made */
    public function create(string $username, mixed $properties): string
    {
        if (! is_array($properties) || ($properties !== [] && array_is_list($properties))) {
            throw new MailSignatureSetError('invalidProperties', 'A MailSignature is an object.');
        }
        $clientId = self::clientId($properties);
        unset($properties[self::CLIENT_ID]);
        if ($clientId !== null) {
            $made = MailSignature::query()->where('username', $username)->where('client_id', $clientId)->first();
            if ($made !== null) {
                return self::ID_PREFIX.$made->id;
            }
        }
        if (MailSignature::query()->where('username', $username)->count() >= self::MAX_SIGNATURES) {
            throw new MailSignatureSetError('overQuota', 'At most '.self::MAX_SIGNATURES.' signatures.');
        }
        $owners = $this->ownersByJmapId($username);
        $valid = self::validate([
            'name' => $properties['name'] ?? null,
            'text' => $properties['text'] ?? null,
            'sortOrder' => $properties['sortOrder'] ?? ((int) MailSignature::query()->where('username', $username)->max('sort_order')) + 1,
            'accountIds' => $properties['accountIds'] ?? [],
        ], array_keys($properties));
        $now = time();
        $row = MailSignature::query()->create([
            'username' => $username,
            'client_id' => $clientId,
            'name' => $valid['name'],
            'text' => $valid['text'],
            'sort_order' => $valid['sortOrder'],
            'owners' => self::encodeOwners(self::ownersFor($valid['accountIds'], $owners)),
            'version' => 1,
            'created_at' => $now,
            'updated_at' => $now,
        ]);

        return self::ID_PREFIX.$row->id;
    }

    public function update(string $username, string $id, mixed $patch): void
    {
        $row = $this->row($username, $id);
        if (! is_array($patch) || ($patch !== [] && array_is_list($patch))) {
            throw new MailSignatureSetError('invalidPatch', 'The update must be a PatchObject.');
        }
        $owners = $this->ownersByJmapId($username);
        $before = $this->toApi($row, $owners);
        try {
            $after = JmapPatchObject::apply($before, $patch);
        } catch (\Throwable $e) {
            throw new MailSignatureSetError('invalidPatch', $e->getMessage());
        }
        $touched = array_values(array_unique(array_map(static fn (string|int $path): string => explode('/', (string) $path)[0], array_keys($patch))));
        $valid = self::validate($after, $touched);

        $visible = array_flip($owners);
        $hidden = array_values(array_filter(self::decodeOwners($row->owners), static fn (string $owner): bool => ! isset($visible[$owner])));
        $row->name = $valid['name'];
        $row->text = $valid['text'];
        $row->sort_order = $valid['sortOrder'];
        $row->owners = self::encodeOwners(array_values(array_unique([...self::ownersFor($valid['accountIds'], $owners), ...$hidden])));
        $row->version++;
        $row->updated_at = time();
        $row->save();
    }

    public function destroy(string $username, string $id): void
    {
        $this->row($username, $id)->delete();
    }

    /** @param  array<string|int, mixed>  $properties */
    private static function clientId(array $properties): ?string
    {
        if (! array_key_exists(self::CLIENT_ID, $properties)) {
            return null;
        }
        $clientId = $properties[self::CLIENT_ID];
        if (! is_string($clientId) || preg_match('/^[A-Za-z0-9_-]{1,64}$/', $clientId) !== 1) {
            throw new MailSignatureSetError('invalidProperties', 'clientId has 1 to 64 letters, digits, - or _.', [self::CLIENT_ID]);
        }

        return $clientId;
    }

    /** @return list<MailSignature> */
    private function rows(string $username): array
    {
        return array_values(MailSignature::query()->where('username', $username)->orderBy('sort_order')->orderBy('id')->get()->all());
    }

    private function row(string $username, string $id): MailSignature
    {
        $rowId = str_starts_with($id, self::ID_PREFIX) ? substr($id, strlen(self::ID_PREFIX)) : '';
        $row = ctype_digit($rowId) && strlen($rowId) <= 18
            ? MailSignature::query()->where('username', $username)->where('id', (int) $rowId)->first()
            : null;
        if ($row === null) {
            throw new MailSignatureSetError('notFound', 'No such MailSignature.');
        }

        return $row;
    }

    /**
     * @param  array<string, string>  $owners  JMAP account id => owner
     * @return ApiSignature
     */
    private function toApi(MailSignature $row, array $owners): array
    {
        $jmapIds = array_flip($owners);
        $accountIds = [];
        foreach (self::decodeOwners($row->owners) as $owner) {
            if (isset($jmapIds[$owner])) {
                $accountIds[] = (string) $jmapIds[$owner];
            }
        }

        return [
            'id' => self::ID_PREFIX.$row->id,
            'name' => $row->name,
            'text' => $row->text,
            'sortOrder' => $row->sort_order,
            'accountIds' => $accountIds,
        ];
    }

    /** @return array<string, string> JMAP account id => owner, for the mailboxes the user uses */
    private function ownersByJmapId(string $username): array
    {
        $owners = [];
        foreach ($this->access->usableAccounts($username) as $entry) {
            $owners[$entry['account']->jmap_id] = self::ownerOf($entry['account']);
        }

        return $owners;
    }

    private static function ownerOf(MailAccount $account): string
    {
        return $account->owner_type === MailAccount::OWNER_TEAM ? 'team:'.$account->owner_id : 'user';
    }

    /**
     * Account ids the user cannot use are dropped.
     *
     * @param  list<string>  $accountIds
     * @param  array<string, string>  $owners
     * @return list<string>
     */
    private static function ownersFor(array $accountIds, array $owners): array
    {
        $out = [];
        foreach ($accountIds as $accountId) {
            if (isset($owners[$accountId])) {
                $out[] = $owners[$accountId];
            }
        }

        return array_values(array_unique($out));
    }

    /**
     * @param  array<string, mixed>  $object
     * @param  list<string|int>  $given  the properties the client sent; unknown ones are refused
     * @return array{name: string, text: string, sortOrder: int, accountIds: list<string>}
     */
    private static function validate(array $object, array $given): array
    {
        $unknown = array_values(array_filter(
            array_map('strval', $given),
            static fn (string $property): bool => ! in_array($property, self::PROPERTIES, true),
        ));
        if ($unknown !== []) {
            throw new MailSignatureSetError('invalidProperties', 'Unknown properties.', $unknown);
        }
        $name = is_string($object['name'] ?? null) ? trim($object['name']) : '';
        if ($name === '' || ! mb_check_encoding($name, 'UTF-8') || mb_strlen($name) > self::MAX_NAME) {
            throw new MailSignatureSetError('invalidProperties', 'A name has 1 to '.self::MAX_NAME.' characters.', ['name']);
        }
        $text = $object['text'] ?? null;
        if (! is_string($text) || trim($text) === '' || ! mb_check_encoding($text, 'UTF-8') || mb_strlen($text) > self::MAX_TEXT) {
            throw new MailSignatureSetError('invalidProperties', 'A text has 1 to '.self::MAX_TEXT.' characters.', ['text']);
        }
        $sortOrder = $object['sortOrder'] ?? null;
        if (! is_int($sortOrder) || $sortOrder < 0 || $sortOrder > 2147483647) {
            throw new MailSignatureSetError('invalidProperties', 'sortOrder is a whole number from 0.', ['sortOrder']);
        }
        $accountIds = $object['accountIds'] ?? null;
        if (! is_array($accountIds) || ! array_is_list($accountIds) || count($accountIds) > self::MAX_ACCOUNTS
            || array_filter($accountIds, static fn (mixed $id): bool => ! is_string($id) || $id === '' || strlen($id) > 64) !== []) {
            throw new MailSignatureSetError('invalidProperties', 'accountIds is a list of mail account ids.', ['accountIds']);
        }

        /** @var list<string> $accountIds */
        return ['name' => $name, 'text' => $text, 'sortOrder' => $sortOrder, 'accountIds' => array_values(array_unique($accountIds))];
    }

    /** @return list<string> */
    private static function decodeOwners(string $json): array
    {
        $owners = json_decode($json, true);

        return is_array($owners) ? array_values(array_filter($owners, 'is_string')) : [];
    }

    /** @param  list<string>  $owners */
    private static function encodeOwners(array $owners): string
    {
        return (string) json_encode($owners, JSON_UNESCAPED_SLASHES);
    }
}
