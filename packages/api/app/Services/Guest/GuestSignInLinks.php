<?php

declare(strict_types=1);

namespace App\Services\Guest;

use App\Exceptions\ApiHttpException;
use App\Models\GuestIdentity;
use App\Models\GuestSignInLink;
use App\Models\User;
use App\Services\Auth\AuthTokenService;
use App\Services\Identity\EmailAddress;
use App\Services\MailDelivery\InvalidOutboundMessageException;
use App\Services\MailDelivery\MailDeliveryConfig;
use App\Services\MailDelivery\MailDeliveryService;
use App\Services\MailDelivery\OutboundMessage;
use App\Support\PublicAppUrl;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;

use function Illuminate\Support\defer;

/**
 * Email sign-in links for invited guests (Epic #2840). A guest has no password: they type their
 * address on the guest page and get a link that signs in once, within 15 minutes.
 *
 * The request always answers the same, whether or not the address belongs to a guest, and looks
 * up `guest_identities` only, never local accounts. One indexed lookup runs before the response
 * to decide the rate-limit exemption; the second lookup and the mail run after it (`defer`).
 */
final class GuestSignInLinks
{
    public const int TTL_SECONDS = 15 * 60;

    private const string INVALID = 'This sign-in link is invalid or has expired.';

    /** Skip reasons that need an admin; the others come from what the caller typed. */
    private const array MISCONFIGURED_REASONS = ['cannot_submit', 'no_public_url'];

    public function __construct(
        private GuestSignInRateLimiter $limiter,
        private MailDeliveryService $mailDelivery,
        private GuestSignInMailFactory $mail,
        private AuthTokenService $tokens,
    ) {}

    public function request(string $email, string $ip): void
    {
        $normalized = EmailAddress::normalize($email) ?? '';
        $identity = $normalized === '' ? null : GuestIdentity::query()->where('email_normalized', $normalized)->first();
        $ownersAddress = $identity !== null
            && $identity->last_sign_in_ip_hash !== null
            && hash_equals($identity->last_sign_in_ip_hash, GuestSignInRateLimiter::hashKey($ip));
        if (! $this->limiter->allow($normalized, $ip, $ownersAddress)) {
            throw new ApiHttpException(429, 'Too many sign-in link requests. Please try again later.', 'throttled');
        }

        defer(fn () => $this->deliver($normalized));
    }

    /**
     * A fresh link for a guest; returns the token once. It replaces the guest's earlier links, so
     * a forwarded or stolen mail stops working once a new one is sent.
     */
    public function issue(string $username): string
    {
        return DB::connection('wgw')->transaction(function () use ($username): string {
            GuestSignInLink::query()->where('username', $username)->delete();

            return $this->insertLink($username)[0];
        });
    }

    /**
     * Signs in with a link: single use, unexpired, and only for an active guest.
     *
     * @return array{access_token: string, refresh_token: string, token_type: string, expires_in: int, refresh_expires_in: int, role: 'guest'|'user'|'admin', username: string}
     */
    public function consume(string $token, string $ip): array
    {
        $hash = hash('sha256', trim($token));
        $now = Carbon::now();
        // One conditional update: of two requests with the same link, one signs in.
        $claimed = GuestSignInLink::query()
            ->where('token_hash', $hash)
            ->whereNull('used_at')
            ->where('expires_at', '>', $now)
            ->update(['used_at' => $now]);
        if ($claimed !== 1) {
            throw new ApiHttpException(400, self::INVALID, 'bad_request');
        }

        $username = (string) GuestSignInLink::query()->where('token_hash', $hash)->value('username');
        $identity = GuestIdentity::query()->where('username', $username)->first();
        $user = User::query()->where('username', $username)->first();
        if ($identity === null || ! $identity->isActive() || $user === null || ! $user->isGuest() || ! $user->isEnabled()) {
            throw new ApiHttpException(400, self::INVALID, 'bad_request');
        }

        $identity->update([
            'last_sign_in_at' => $now,
            'last_sign_in_ip_hash' => GuestSignInRateLimiter::hashKey($ip),
        ]);

        return $this->tokens->issueForUsername($username);
    }

    private function deliver(string $email): void
    {
        $identity = $email === '' ? null : GuestIdentity::query()->where('email_normalized', $email)->first();
        $user = $identity === null ? null : User::query()->where('username', $identity->username)->first();
        if ($identity === null || ! $identity->isActive() || $user === null || ! $user->isEnabled()) {
            $this->logSkipped('unknown_or_blocked');

            return;
        }

        $config = $this->mailDelivery->loadConfig();
        if (! (bool) ($this->mailDelivery->adminState()['capability']['canSubmit'] ?? false)) {
            $this->logSkipped('cannot_submit');

            return;
        }
        if (! PublicAppUrl::isConfigured()) {
            $this->logSkipped('no_public_url');

            return;
        }

        $from = $config->effectiveFrom();
        $to = $identity->email_normalized;
        $this->mailNewLink(
            $identity->username,
            $config,
            fn (string $token): OutboundMessage => $this->mail->message($from, $to, $token),
            'guest-sign-in',
        );
    }

    /**
     * Mails a fresh link and returns whether the mail was accepted. The guest's earlier links stay
     * valid until then: an accepted mail replaces them (as {@see issue()} does), while a refused
     * recipient or a failed transport removes only the new link, so a guest who still holds a
     * working link keeps it. Logs `{event}.delivery`, or `{event}.skipped` for a bad recipient.
     *
     * @param  \Closure(string): OutboundMessage  $message  builds the mail around the token
     */
    public function mailNewLink(string $username, MailDeliveryConfig $config, \Closure $message, string $event): bool
    {
        [$token, $hash] = $this->insertLink($username);
        try {
            $result = $this->mailDelivery->send($message($token), $config);
        } catch (InvalidOutboundMessageException) {
            GuestSignInLink::query()->where('token_hash', $hash)->delete();
            Log::warning($event.'.skipped', ['reason' => 'invalid_recipient']);

            return false;
        }

        Log::info($event.'.delivery', $result->toArray());
        if (! $result->accepted) {
            GuestSignInLink::query()->where('token_hash', $hash)->delete();

            return false;
        }
        // Retire the earlier links only while this one is still there: when an overlapping accepted
        // send already replaced it, that send's link is the survivor and must not be deleted.
        DB::connection('wgw')->transaction(function () use ($username, $hash): void {
            $rows = GuestSignInLink::query()->where('username', $username)->lockForUpdate()->pluck('token_hash');
            if ($rows->contains($hash)) {
                GuestSignInLink::query()->where('username', $username)->where('token_hash', '!=', $hash)->delete();
            }
        });

        return true;
    }

    /** @return array{string, string} the token and its hash */
    private function insertLink(string $username): array
    {
        $token = bin2hex(random_bytes(32));
        $hash = hash('sha256', $token);
        GuestSignInLink::query()->create([
            'token_hash' => $hash,
            'username' => $username,
            'created_at' => Carbon::now(),
            'expires_at' => Carbon::now()->addSeconds(self::TTL_SECONDS),
        ]);

        return [$token, $hash];
    }

    private function logSkipped(string $reason): void
    {
        $level = in_array($reason, self::MISCONFIGURED_REASONS, true) ? 'error' : 'warning';
        Log::log($level, 'guest-sign-in.skipped', ['reason' => $reason]);
    }
}
