<?php

declare(strict_types=1);

namespace App\Services\Settings;

use App\Exceptions\ApiHttpException;
use App\Models\Principal;
use App\Models\User;
use App\Services\Identity\EmailAddress;
use App\Services\Identity\PrincipalEmailGuard;
use Illuminate\Database\UniqueConstraintViolationException;

final class UserProfileService
{
    public function __construct(private PrincipalEmailGuard $emails) {}

    public function updateProfile(string $username, string $displayName, ?string $email): void
    {
        $principal = Principal::forUsername($username);
        if ($principal === null) {
            throw new ApiHttpException(400, 'No principal row for this user (contacts/calendars may be disabled).', 'bad_request');
        }
        $principal->displayname = $displayName !== '' ? $displayName : null;
        $normalized = EmailAddress::normalize($email);
        try {
            $this->emails->assertAvailable($normalized, $username);
        } catch (\InvalidArgumentException $e) {
            throw new ApiHttpException(400, $e->getMessage(), 'bad_request', ['email']);
        }
        $principal->email = $normalized;
        try {
            $principal->save();
        } catch (UniqueConstraintViolationException) {
            throw new ApiHttpException(400, PrincipalEmailGuard::IN_USE_MESSAGE, 'bad_request', ['email']);
        }
    }

    public function updatePassword(string $username, string $password): void
    {
        if (strlen($password) < 10) {
            throw new ApiHttpException(400, 'Use a password of at least 10 characters.', 'bad_request', ['password']);
        }
        $hash = password_hash($password, PASSWORD_DEFAULT);
        $updated = User::query()->where('username', $username)->update(['digest' => $hash]);
        if ($updated === 0) {
            throw new ApiHttpException(400, 'User not found.', 'bad_request');
        }
    }
}
