<?php

declare(strict_types=1);

namespace App\Services\Guest;

use App\Exceptions\ApiHttpException;
use App\Models\DriveShare;
use App\Models\DriveShareGrant;
use App\Models\Principal;
use App\Services\Drive\DriveShareChangeRecorder;
use App\Services\Drive\DriveShareGrantWriter;
use App\Services\Drive\DriveShareOwnerReach;
use App\Services\Drive\DriveShareRules;
use App\Services\Identity\EmailAddress;
use App\Services\MailDelivery\InvalidOutboundMessageException;
use App\Services\MailDelivery\MailDeliveryService;
use App\Storage\StoragePaths;
use App\Support\PublicAppUrl;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;

/**
 * Invitations by email to a Drive file or folder for people from outside (Epic #2840 chunk C).
 * The invitation is the pending `email` grant of the share. Its token goes out once: in the
 * mail, or to the inviter when this instance cannot send mail. It is never read back: a resend
 * rotates the token and the expiry.
 */
final class GuestDocumentInvites
{
    public function __construct(
        private DriveShareOwnerReach $ownerReach,
        private DriveShareRules $rules,
        private DriveShareGrantWriter $grantWriter,
        private StoragePaths $paths,
        private GuestInvitePolicy $policy,
        private MailDeliveryService $mailDelivery,
        private GuestInviteMailFactory $mail,
        private GuestIdentities $guests,
        private DriveShareChangeRecorder $shareChanges,
    ) {}

    /**
     * @param  array<string, mixed>  $input
     * @return array{id: string, email: string, access: string, expiresAt: string|null, mailed: bool, inviteLink: string|null, existingAccount: bool}
     */
    public function invite(string $caller, string $shareId, array $input): array
    {
        $email = EmailAddress::normalize($input['email'] ?? null);
        if ($email === null || filter_var($email, FILTER_VALIDATE_EMAIL) === false) {
            throw new ApiHttpException(400, 'Valid email is required.', 'bad_request');
        }
        $access = $this->rules->normalizeAccess((string) ($input['access'] ?? ''));

        [$share, $grant, $token] = DB::connection('wgw')->transaction(function () use ($caller, $shareId, $email, $access): array {
            $share = $this->ownedShare($caller, $shareId);
            if ($this->paths->isNotePath((string) $share->path)) {
                throw new ApiHttpException(400, 'Email invites are not supported for note paths.', 'bad_request');
            }
            $this->policy->assertMayInvite($caller, (string) $share->path, $access);
            $this->rules->assertCommentReviewApplicable((string) $share->path, $access);
            $grant = $this->grantWriter->upsertEmailInviteGrant($share, $email, $access, rotatePending: true);

            return [$share, $grant, $this->issuedToken($grant)];
        });

        return $this->deliver($caller, $share, $grant, $token);
    }

    /**
     * New token and expiry for a pending invitation, sent again.
     *
     * @return array{id: string, email: string, access: string, expiresAt: string|null, mailed: bool, inviteLink: string|null, existingAccount: bool}
     */
    public function resend(string $caller, string $shareId, string $inviteId): array
    {
        [$share, $grant, $token] = DB::connection('wgw')->transaction(function () use ($caller, $shareId, $inviteId): array {
            $share = $this->ownedShare($caller, $shareId);
            $grant = $this->pendingGrant($share, $inviteId);
            $this->policy->assertMayInvite($caller, (string) $share->path, (string) $grant->access);
            $grant->issueInviteToken();
            $grant->save();

            return [$share, $grant, $this->issuedToken($grant)];
        });

        return $this->deliver($caller, $share, $grant, $token);
    }

    /**
     * @return list<array{id: string, email: string, access: string, expiresAt: string|null, expired: bool}>
     */
    public function pending(string $caller, string $shareId): array
    {
        $share = $this->ownedShare($caller, $shareId, lock: false);

        return $this->pendingByShareId([(string) $share->id])[(string) $share->id] ?? [];
    }

    /**
     * The pending invitations of several shares in one read, keyed by share id. The caller
     * has already checked that it owns every one of them (the JMAP `FileShare` owner view).
     *
     * @param  list<string>  $shareIds
     * @return array<string, list<array{id: string, email: string, access: string, expiresAt: string|null, expired: bool}>>
     */
    public function pendingByShareId(array $shareIds): array
    {
        if ($shareIds === []) {
            return [];
        }
        $now = Carbon::now();
        $byShare = [];
        foreach (DriveShareGrant::query()
            ->whereIn('share_id', $shareIds)
            ->where('grantee_type', 'email')
            ->where('status', 'pending')
            ->orderBy('grantee_email')
            ->get() as $grant) {
            $byShare[(string) $grant->share_id][] = [
                'id' => (string) $grant->id,
                'email' => (string) $grant->grantee_email,
                'access' => (string) $grant->access,
                'expiresAt' => $grant->invite_expires_at?->toISOString(),
                'expired' => $grant->invite_expires_at !== null && $grant->invite_expires_at->lessThanOrEqualTo($now),
            ];
        }

        return $byShare;
    }

    private function ownedShare(string $caller, string $shareId, bool $lock = true): DriveShare
    {
        $query = DriveShare::query()
            ->where('id', $shareId)
            ->where('owner_username', strtolower($caller))
            ->whereNull('revoked_at');
        if ($lock) {
            $query->lockForUpdate();
        }
        /** @var DriveShare|null $share */
        $share = $query->first();
        if ($share === null || ! $this->ownerReach->ownerReachesShare($share)) {
            throw new ApiHttpException(404, 'Share not found.', 'not_found');
        }

        return $share;
    }

    private function pendingGrant(DriveShare $share, string $inviteId): DriveShareGrant
    {
        /** @var DriveShareGrant|null $grant */
        $grant = DriveShareGrant::query()
            ->where('id', $inviteId)
            ->where('share_id', $share->id)
            ->where('grantee_type', 'email')
            ->where('status', 'pending')
            ->lockForUpdate()
            ->first();

        return $grant ?? throw new ApiHttpException(404, 'Invite not found.', 'not_found');
    }

    private function issuedToken(DriveShareGrant $grant): string
    {
        $token = $grant->displayedInviteToken();
        if (! is_string($token) || $token === '') {
            throw new ApiHttpException(500, 'Invite token could not be issued.', 'server_error');
        }

        return $token;
    }

    /**
     * Mails the invitation, or hands the link to the inviter when this instance cannot send
     * mail. A mailed token is never returned: only the invited address should hold it.
     *
     * @return array{id: string, email: string, access: string, expiresAt: string|null, mailed: bool, inviteLink: string|null, existingAccount: bool}
     */
    private function deliver(string $caller, DriveShare $share, DriveShareGrant $grant, string $token): array
    {
        $email = (string) $grant->grantee_email;
        $mailed = $this->send($caller, $share, $email, $token);
        $existing = ! $mailed ? $this->guests->findByEmail($email) : null;
        if ($existing !== null && $existing->isActive()) {
            // No mail: a link would sign in as this existing guest. Give them the share instead
            // and hand the inviter nothing.
            $this->activateForExistingGuest($share, $grant, $existing->username);

            return $this->result($grant, $email, false, null, true);
        }
        if (! $mailed) {
            $grant->invite_link_handed = true;
            $grant->save();
        }

        return $this->result($grant, $email, $mailed, $mailed ? null : GuestInviteMailFactory::link($token), false);
    }

    private function activateForExistingGuest(DriveShare $share, DriveShareGrant $grant, string $username): void
    {
        DB::connection('wgw')->transaction(function () use ($share, $grant, $username): void {
            $grant->activateFor($username);
            $this->shareChanges->record((string) $share->path);
        });
    }

    /**
     * @return array{id: string, email: string, access: string, expiresAt: string|null, mailed: bool, inviteLink: string|null, existingAccount: bool}
     */
    private function result(DriveShareGrant $grant, string $email, bool $mailed, ?string $link, bool $existingAccount): array
    {
        return [
            'id' => (string) $grant->id,
            'email' => $email,
            'access' => (string) $grant->access,
            'expiresAt' => $grant->invite_expires_at?->toISOString(),
            'mailed' => $mailed,
            'inviteLink' => $link,
            'existingAccount' => $existingAccount,
        ];
    }

    private function send(string $caller, DriveShare $share, string $email, string $token): bool
    {
        if (! (bool) ($this->mailDelivery->adminState()['capability']['canSubmit'] ?? false) || ! PublicAppUrl::isConfigured()) {
            return false;
        }
        $config = $this->mailDelivery->loadConfig();
        $inviter = trim((string) (Principal::forUsername($caller)->displayname ?? ''));
        $itemName = basename((string) $share->path);
        try {
            $result = $this->mailDelivery->send(
                $this->mail->message($config->effectiveFrom(), $email, $inviter !== '' ? $inviter : $caller, $itemName, $token),
                $config,
            );
        } catch (InvalidOutboundMessageException) {
            Log::warning('guest-invite.skipped', ['reason' => 'invalid_recipient']);

            return false;
        }
        Log::log($result->accepted ? 'info' : 'error', 'guest-invite.delivery', $result->toArray());

        // A failed send falls back to the link, so the inviter can still pass it on.
        return $result->accepted;
    }
}
