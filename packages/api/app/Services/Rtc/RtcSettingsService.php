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
     * People per call while "Pass video on in large calls" is off. Measured on a
     * release build (plain mesh, a Galaxy A06 as one of the people): 12 holds with
     * room to spare, 13 and 14 passed too, so 12 it is until phone round 3 and the
     * slow call screen at 13 or more are done (docs/realtime-capacity.md).
     */
    public const MEET_MAX_PEERS_WITHOUT_RELAY_TREE = 12;

    /**
     * People per call while the relay tree is on: the speaker then uploads about
     * 1.4 Mbps whatever the size. Not measured above 12, so the same as without it. Requests stay the limit: a Team member who joins
     * costs each member about 2 requests in the join minute, a guest about 5.
     */
    public const MEET_MAX_PEERS_WITH_RELAY_TREE = 12;

    public const DEFAULT_MAX_VIDEO_PROFILE = MeetVideoProfile::P720;

    public const DEFAULT_MAX_VIDEO_PROFILE_RELAY = MeetVideoProfile::P360;

    public function __construct(private MeetVideoFramesGate $videoFrames) {}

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

    /**
     * Whether the relay tree runs: the admin switch, or a build that serves video
     * frames (#2630), which tests the tree without the switch until #2640.
     */
    public function effectiveRelayTree(): bool
    {
        return $this->relayTree() || $this->videoFrames();
    }

    /** Video passed on as encoded frames: decided by the build, see {@see MeetVideoFramesGate}. */
    public function videoFrames(): bool
    {
        return $this->videoFrames->enabled();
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
     * The server serves min(choice, the cap for the relay tree on or off). Both
     * caps are 12 for now, so a stored choice reads as 12 and admin shows no
     * choice. No choice means the highest the switch allows. Changes reach new
     * joins only.
     */
    public function meetMaxPeers(): int
    {
        $limit = $this->meetMaxPeersLimit();

        return min($this->storedMeetMaxPeers() ?? $limit, $limit);
    }

    /** The most people a call may hold while the relay tree runs or not. */
    public function meetMaxPeersLimit(): int
    {
        return $this->effectiveRelayTree() ? self::MEET_MAX_PEERS_WITH_RELAY_TREE : self::MEET_MAX_PEERS_WITHOUT_RELAY_TREE;
    }

    /** The admin's choice (one of the two caps), or null while none is stored. */
    public function storedMeetMaxPeers(): ?int
    {
        $value = self::normalizeMeetMaxPeers(AppSetting::getValue(SettingKeys::MEET_MAX_PEERS, ''));

        return $value === '' ? null : (int) $value;
    }

    /**
     * What admin stores: one of the two caps, or '' for "no choice". Other values
     * snap: up to the cap without the relay tree becomes that cap, anything above
     * becomes the cap with it. While both caps are 12 everything becomes 12.
     */
    public static function normalizeMeetMaxPeers(mixed $raw): string
    {
        if (! is_numeric($raw) || (int) $raw <= 0) {
            return '';
        }

        return (int) $raw <= self::MEET_MAX_PEERS_WITHOUT_RELAY_TREE
            ? (string) self::MEET_MAX_PEERS_WITHOUT_RELAY_TREE
            : (string) self::MEET_MAX_PEERS_WITH_RELAY_TREE;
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
     * @return array{maxVideoProfile: string, maxVideoProfileRelay: string, relayTree: bool, videoFrames: bool}
     */
    public function videoLimits(): array
    {
        return [
            'maxVideoProfile' => $this->maxVideoProfile(),
            'maxVideoProfileRelay' => $this->maxVideoProfileRelay(),
            'relayTree' => $this->effectiveRelayTree(),
            'videoFrames' => $this->videoFrames(),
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
