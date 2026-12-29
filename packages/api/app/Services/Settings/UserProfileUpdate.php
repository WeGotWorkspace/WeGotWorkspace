<?php

declare(strict_types=1);

namespace App\Services\Settings;

use App\Exceptions\ApiHttpException;
use App\Models\Principal;
use App\Services\Auth\CurrentPasswordCheck;
use App\Services\Auth\UserSessionRevoker;
use App\Services\Guest\ExternalUserGate;
use App\Services\Identity\EmailAddress;
use Illuminate\Support\Facades\Validator;

/**
 * A change to the signed-in user's own profile (`UserSettings/set`, #3221): display name,
 * email and password. Changing the email or the password asks for the current password,
 * on the web sign-in rate limit; a new password signs out every session.
 */
final class UserProfileUpdate
{
    /** The writable properties of a `UserSettings` update and their limits. */
    public const RULES = [
        'displayName' => ['sometimes', 'string', 'max:255'],
        'email' => ['sometimes', 'nullable', 'string', 'max:255'],
        'password' => ['sometimes', 'nullable', 'string', 'min:10', 'max:4096'],
        'currentPassword' => ['required_with:password,email', 'string', 'max:4096'],
    ];

    public function __construct(
        private readonly UserProfileService $profiles,
        private readonly CurrentPasswordCheck $currentPassword,
        private readonly UserSessionRevoker $sessions,
        private readonly ExternalUserGate $external,
    ) {}

    /**
     * @param  array<string, mixed>  $input
     *
     * @throws ApiHttpException 400 invalidProperties, 403 for an invited guest or a wrong
     *                          current password, 429 past the sign-in rate limit
     */
    public function apply(string $username, array $input, string $ip): void
    {
        $this->external->assertNotExternal($username, 'profile settings');

        $unknown = array_values(array_diff(array_map('strval', array_keys($input)), array_keys(self::RULES)));
        if ($unknown !== []) {
            throw new ApiHttpException(400, 'These properties cannot be changed.', 'invalidProperties', $unknown);
        }
        $validator = Validator::make($input, self::RULES);
        if ($validator->fails()) {
            throw new ApiHttpException(
                400,
                (string) $validator->errors()->first(),
                'invalidProperties',
                array_map('strval', array_keys($validator->errors()->toArray())),
            );
        }
        /** @var array<string, mixed> $validated */
        $validated = $validator->validated();

        $current = Principal::forUsername($username);
        $currentEmail = $current?->email;
        if (array_key_exists('displayName', $validated)) {
            $displayName = trim((string) $validated['displayName']);
        } else {
            $displayName = trim((string) ($current->displayname ?? ''));
        }
        $emailProvided = array_key_exists('email', $validated);
        $nextEmail = $emailProvided
            ? EmailAddress::normalize($validated['email'] ?? null)
            : EmailAddress::normalize($currentEmail);
        $password = isset($validated['password']) && is_string($validated['password']) && $validated['password'] !== ''
            ? $validated['password']
            : null;
        $emailChanged = $emailProvided && EmailAddress::normalize($currentEmail) !== $nextEmail;

        if ($password !== null || $emailChanged) {
            // TODO(2fa-step-up): replace currentPassword with the step-up token (2FA plan §6).
            $this->currentPassword->assert($username, $validated['currentPassword'] ?? null, $ip);
        }

        $this->profiles->updateProfile($username, $displayName, $nextEmail);

        if ($password !== null) {
            $this->profiles->updatePassword($username, $password);
            $this->sessions->revokeAll($username);
        }
    }
}
