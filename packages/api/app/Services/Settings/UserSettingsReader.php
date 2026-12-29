<?php

declare(strict_types=1);

namespace App\Services\Settings;

use App\Models\User;
use App\Services\Projects\ProjectCollaboratorGrants;

/**
 * The signed-in user's `UserSettings` object (urn:wgw:jmap:settings, #3221): profile, Teams,
 * roles and account flags in one singleton, read by `UserSettings/get` and by the push source
 * of the same type. The state is a digest of the object itself, so every change to what the
 * user can read moves it, whoever made the change (a profile save, an admin, a Team join).
 */
final class UserSettingsReader
{
    /** RFC 8621 §8 names a per-account singleton object this way (VacationResponse). */
    public const SINGLETON_ID = 'singleton';

    public function __construct(
        private readonly SettingsStateService $settings,
        private readonly ProjectCollaboratorGrants $collaborations,
    ) {}

    /**
     * @return array<string, mixed>
     */
    public function forUsername(string $username): array
    {
        $state = $this->settings->forUsername($username);
        $origin = (string) (User::query()->where('username', $username)->value('origin') ?? User::ORIGIN_LOCAL);

        return [
            'id' => self::SINGLETON_ID,
            'username' => $state['user']['username'],
            'displayName' => $state['user']['displayName'],
            'email' => $state['user']['email'],
            'origin' => $origin,
            // A guest who works on a Project keeps an offline copy of it on this device (#2841).
            'projectCollaborator' => $origin === User::ORIGIN_GUEST
                && $this->collaborations->projectIdsOf($username) !== [],
            'groups' => $state['groups'],
            'isAdmin' => $state['isAdmin'],
            'logoutUrl' => $state['logoutUrl'],
            'mcpEnabled' => $state['mcpEnabled'],
            'mfa' => $state['mfa'],
        ];
    }

    /**
     * The state over what the user owns. `logoutUrl` is left out: it is derived from the request
     * (host, or the browser origin on the API-only dev host), so two hostnames for one server
     * would otherwise give one object two states.
     *
     * @param  array<string, mixed>  $object  from {@see forUsername()}
     */
    public static function stateOf(array $object): string
    {
        unset($object['logoutUrl']);

        return substr(hash('sha256', (string) json_encode($object)), 0, 16);
    }

    public function state(string $username): string
    {
        return self::stateOf($this->forUsername($username));
    }
}
