<?php

declare(strict_types=1);

namespace App\Services\Guest;

use App\Models\GuestIdentity;
use App\Models\Principal;
use App\Models\User;
use App\Services\Auth\UserSessionRevoker;
use App\Services\Identity\EmailAddress;
use Illuminate\Database\UniqueConstraintViolationException;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;

/**
 * Invited external guests (Epic #2840): one `gst-` user per email address.
 *
 * A guest is a `users` row with `role: user` and `origin = guest`, an empty password digest and a
 * principal with no email. The address lives in `guest_identities` only, so a guest takes no local
 * email slot and an address never links a guest to a local or federated account, even when a
 * local account uses the same address. Creating a guest never provisions home collections: a
 * guest has no calendar, address book or files folder of their own.
 */
final class GuestIdentities
{
    public const MAX_DISPLAY_NAME_CHARS = 64;

    public function __construct(private UserSessionRevoker $sessions) {}

    public function findByEmail(string $email): ?GuestIdentity
    {
        $normalized = EmailAddress::normalize($email);

        return $normalized === null ? null : GuestIdentity::query()->where('email_normalized', $normalized)->first();
    }

    public function findByUsername(string $username): ?GuestIdentity
    {
        return GuestIdentity::query()->where('username', strtolower(trim($username)))->first();
    }

    /**
     * The guest for this address, created on first use. A second invitation to the same address,
     * from anyone, returns the same guest and leaves the chosen display name as it is.
     */
    public function findOrCreateForInvite(string $email, string $displayName, string $invitedBy): GuestIdentity
    {
        $normalized = EmailAddress::normalize($email);
        if ($normalized === null || filter_var($normalized, FILTER_VALIDATE_EMAIL) === false) {
            throw new \InvalidArgumentException('Enter a valid email address.');
        }

        $existing = GuestIdentity::query()->where('email_normalized', $normalized)->first();
        if ($existing !== null) {
            return $existing;
        }

        try {
            return $this->create($normalized, self::cleanDisplayName($displayName, $normalized), strtolower(trim($invitedBy)));
        } catch (UniqueConstraintViolationException $e) {
            // Two accepts for one address at once: the other request created it.
            return GuestIdentity::query()->where('email_normalized', $normalized)->first() ?? throw $e;
        }
    }

    /** Blocks the guest: no new sign-in link works and every session ends now. */
    public function block(string $username): void
    {
        $identity = $this->findByUsername($username) ?? throw new \InvalidArgumentException('Guest not found.');
        DB::connection('wgw')->transaction(function () use ($identity): void {
            $identity->update(['state' => GuestIdentity::BLOCKED]);
            User::query()->where('username', $identity->username)->update(['enabled' => false]);
        });
        $this->sessions->revokeAll($identity->username);
    }

    public function unblock(string $username): void
    {
        $identity = $this->findByUsername($username) ?? throw new \InvalidArgumentException('Guest not found.');
        DB::connection('wgw')->transaction(function () use ($identity): void {
            $identity->update(['state' => GuestIdentity::ACTIVE]);
            User::query()->where('username', $identity->username)->update(['enabled' => true]);
        });
    }

    /**
     * Ends every session of the guest (for example when their last grant is removed). The account
     * stays, so history and authorship survive; a new sign-in link still works.
     */
    public function revokeSessions(string $username): void
    {
        if ($this->findByUsername($username) !== null) {
            $this->sessions->revokeAll($username);
        }
    }

    /** Plain text, no control characters, at most 64 characters. */
    public static function cleanDisplayName(string $name, string $fallback): string
    {
        $name = trim((string) preg_replace('/[\x00-\x1f\x7f]+/u', ' ', $name));
        $name = trim(mb_substr($name, 0, self::MAX_DISPLAY_NAME_CHARS));

        return $name !== '' ? $name : mb_substr($fallback, 0, self::MAX_DISPLAY_NAME_CHARS);
    }

    private function create(string $email, string $displayName, string $invitedBy): GuestIdentity
    {
        return DB::connection('wgw')->transaction(function () use ($email, $displayName, $invitedBy): GuestIdentity {
            $username = GuestUsername::generate();
            User::query()->create([
                'username' => $username,
                'digesta1' => '',
                'digest' => '',
                'enabled' => true,
                'is_admin' => false,
                'origin' => User::ORIGIN_GUEST,
            ]);
            Principal::query()->create([
                'uri' => 'principals/'.$username,
                'email' => null,
                'displayname' => $displayName,
            ]);

            return GuestIdentity::query()->create([
                'username' => $username,
                'email_normalized' => $email,
                'display_name' => $displayName,
                'invited_by' => $invitedBy,
                'state' => GuestIdentity::ACTIVE,
                'created_at' => Carbon::now(),
            ]);
        });
    }
}
