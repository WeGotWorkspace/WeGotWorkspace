<?php

declare(strict_types=1);

namespace App\Services\Rtc;

use App\Models\AppSetting;
use App\Services\Settings\SettingKeys;
use Illuminate\Contracts\Encryption\DecryptException;
use Illuminate\Support\Facades\Crypt;

final class RtcSettingsService
{
    /**
     * Static TURN credentials from installs before the relay request existed.
     * They are no longer honored: without a secret the relay stays off, and
     * admin warns about the leftovers instead of silently relaying.
     */
    private const LEGACY_TURN_USERNAME_KEY = 'rtc_turn_username';

    private const LEGACY_TURN_CREDENTIAL_KEY = 'rtc_turn_credential';

    /**
     * The default cap while "Pass video on in large calls" is off. Without the
     * relay tree the speaker uploads about 0.5 Mbps per viewer: 8 people is about
     * 3.5 Mbps, which most connections carry (#2545, docs/realtime-capacity.md).
     */
    public const DEFAULT_MEET_MAX_PEERS = 8;

    /**
     * The default cap while the relay tree is on: the speaker then uploads about
     * 1.4 Mbps whatever the size. Requests stay the limit: a Team member who joins
     * costs each member about 2 requests in the join minute, a guest about 5.
     */
    public const DEFAULT_MEET_MAX_PEERS_RELAY_TREE = 12;

    public const MIN_MEET_MAX_PEERS = 2;

    public const MAX_MEET_MAX_PEERS = 15;

    public const DEFAULT_MAX_VIDEO_PROFILE = MeetVideoProfile::P720;

    public const DEFAULT_MAX_VIDEO_PROFILE_RELAY = MeetVideoProfile::P360;

    /**
     * Everything a client may know about the relay. Credentials are minted per
     * request by {@see RtcTurnCredentialService} and never appear here.
     *
     * @return array{stunUrls: string, turnAvailable: bool, forceRelay: bool, debug: bool}
     */
    public function publicSettings(): array
    {
        return [
            'stunUrls' => $this->normalizeRtcUrls(AppSetting::getValue(SettingKeys::RTC_STUN_URL, ''), 'stun'),
            'turnAvailable' => $this->turnAvailable(),
            'forceRelay' => $this->forceRelay(),
            'debug' => $this->storedFlag(SettingKeys::RTC_DEBUG_LOGGING),
        ];
    }

    /** Forced relay is only served while a relay is configured, so calls never break. */
    public function forceRelay(): bool
    {
        return $this->storedFlag(SettingKeys::RTC_FORCE_RELAY) && $this->turnAvailable();
    }

    /** Admin switch "Pass video on in large calls" (#2562 relay tree), off by default. */
    public function relayTree(): bool
    {
        return $this->storedFlag(SettingKeys::MEET_RELAY_TREE);
    }

    /** The stored admin value of a boolean RTC switch. */
    public function storedFlag(string $key): bool
    {
        return AppSetting::getValue($key, false) === true;
    }

    /**
     * @return list<string>
     */
    public function turnUrls(): array
    {
        $normalized = $this->normalizeRtcUrls(AppSetting::getValue(SettingKeys::RTC_TURN_URL, ''), 'turn');
        if ($normalized === '') {
            return [];
        }

        return array_map('trim', explode(',', $normalized));
    }

    /**
     * Peers allowed in one meeting room: the one place that resolves the cap.
     * Clamped: below the floor a call is pointless, above the ceiling a full mesh
     * stops being viable. An admin's own value always wins; without one the
     * default follows the relay tree switch, so flipping it changes new joins only.
     */
    public function meetMaxPeers(): int
    {
        return $this->storedMeetMaxPeers() ?? $this->defaultMeetMaxPeers();
    }

    /** The cap a call gets while the admin has not chosen one. */
    public function defaultMeetMaxPeers(): int
    {
        return $this->relayTree() ? self::DEFAULT_MEET_MAX_PEERS_RELAY_TREE : self::DEFAULT_MEET_MAX_PEERS;
    }

    /** The admin's own choice, clamped, or null when the default applies. */
    public function storedMeetMaxPeers(): ?int
    {
        $value = self::normalizeMeetMaxPeers(AppSetting::getValue(SettingKeys::MEET_MAX_PEERS, ''));

        return $value === '' ? null : (int) $value;
    }

    /** What admin stores: a clamped whole number, or '' for "use the default". */
    public static function normalizeMeetMaxPeers(mixed $raw): string
    {
        if (! is_numeric($raw) || (int) $raw <= 0) {
            return '';
        }

        return (string) max(self::MIN_MEET_MAX_PEERS, min(self::MAX_MEET_MAX_PEERS, (int) $raw));
    }

    /**
     * Highest profile any client on this instance may send. `audio` turns off
     * camera sending for everyone.
     */
    public function maxVideoProfile(): string
    {
        return MeetVideoProfile::normalize(
            AppSetting::getValue(SettingKeys::MEET_MAX_VIDEO_PROFILE, ''),
            self::DEFAULT_MAX_VIDEO_PROFILE
        );
    }

    /**
     * Ceiling for a sender whose selected candidate pair is a relay. Clamped to
     * the instance maximum, so relaying never buys better video than direct.
     */
    public function maxVideoProfileRelay(): string
    {
        $configured = MeetVideoProfile::normalize(
            AppSetting::getValue(SettingKeys::MEET_MAX_VIDEO_PROFILE_RELAY, ''),
            self::DEFAULT_MAX_VIDEO_PROFILE_RELAY
        );

        return MeetVideoProfile::clamp($configured, $this->maxVideoProfile());
    }

    /**
     * The `rtc.limits` block of the Meet join response.
     *
     * @return array{maxVideoProfile: string, maxVideoProfileRelay: string, relayTree: bool}
     */
    public function videoLimits(): array
    {
        return [
            'maxVideoProfile' => $this->maxVideoProfile(),
            'maxVideoProfileRelay' => $this->maxVideoProfileRelay(),
            'relayTree' => $this->relayTree(),
        ];
    }

    public function turnSecret(): string
    {
        $stored = trim((string) AppSetting::getValue(SettingKeys::RTC_TURN_SECRET, ''));
        if ($stored === '') {
            return '';
        }

        try {
            return trim(Crypt::decryptString($stored));
        } catch (DecryptException) {
            // Rows written before the secret was sealed stay readable.
            return $stored;
        }
    }

    /** Ciphertext for `rtc_turn_secret`. Empty stays empty so a clear still clears. */
    public function sealTurnSecret(string $secret): string
    {
        $secret = trim($secret);
        if ($secret === '') {
            return '';
        }

        return Crypt::encryptString($secret);
    }

    public function turnAvailable(): bool
    {
        return $this->turnSecret() !== '' && $this->turnUrls() !== [];
    }

    /** Admin warning: leftover static credentials that no longer do anything. */
    public function legacyStaticCredentialsPresent(): bool
    {
        foreach ([self::LEGACY_TURN_USERNAME_KEY, self::LEGACY_TURN_CREDENTIAL_KEY] as $key) {
            if (trim((string) AppSetting::getValue($key, '')) !== '') {
                return true;
            }
        }

        return false;
    }

    public function forgetLegacyStaticCredentials(): void
    {
        AppSetting::query()
            ->whereIn('name', [self::LEGACY_TURN_USERNAME_KEY, self::LEGACY_TURN_CREDENTIAL_KEY])
            ->delete();
    }

    private function normalizeRtcUrls(mixed $value, string $defaultScheme): string
    {
        if (! is_string($value)) {
            return '';
        }
        $parts = array_filter(
            array_map(
                static fn (string $piece): string => self::normalizeRtcUrl($piece, $defaultScheme),
                preg_split('/[\r\n,]+/', $value) ?: []
            ),
            static fn (string $piece): bool => $piece !== ''
        );

        return implode(', ', $parts);
    }

    private static function normalizeRtcUrl(string $value, string $defaultScheme): string
    {
        $trimmed = trim($value);
        if ($trimmed === '') {
            return '';
        }
        if (preg_match('/^(stun|stuns|turn|turns):/i', $trimmed) === 1) {
            return $trimmed;
        }

        return $defaultScheme.':'.$trimmed;
    }
}
