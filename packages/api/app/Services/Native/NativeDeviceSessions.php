<?php

declare(strict_types=1);

namespace App\Services\Native;

use App\Exceptions\ApiHttpException;
use App\Models\ApiRefreshToken;
use App\Models\NativeAuthCode;
use App\Models\NativeDevice;
use App\Services\Auth\RefreshTokenRepository;
use Illuminate\Support\Carbon;

/** The devices a person signed in with a native client. A device is live while its refresh family is. */
final class NativeDeviceSessions
{
    public function __construct(private readonly RefreshTokenRepository $refreshTokens) {}

    public function register(string $deviceId, string $username, string $clientId, string $label): void
    {
        $now = now()->getTimestamp();
        // A device that was quiet for longer than its refresh token lives can never come back.
        NativeDevice::query()->where('last_used_at', '<', $now - 2 * $this->refreshTokens->refreshTtl())->delete();
        NativeDevice::query()->create([
            'id' => $deviceId,
            'username' => $username,
            'client_id' => $clientId,
            'label' => $label,
            'created_at' => $now,
            'last_used_at' => $now,
        ]);
    }

    /** The device that holds this refresh token, or null when a browser does. */
    public function deviceOf(string $refreshToken): ?NativeDevice
    {
        $family = $this->refreshTokens->familyIdFor($refreshToken);

        return $family === null ? null : NativeDevice::query()->find($family);
    }

    public function used(NativeDevice $device): void
    {
        NativeDevice::query()->whereKey($device->id)->update(['last_used_at' => now()->getTimestamp()]);
    }

    /** @return list<array{id: string, label: string, clientId: string, createdAt: string, lastUsedAt: string, current: bool}> */
    public function listFor(string $username, ?string $currentFamily): array
    {
        $live = ApiRefreshToken::query()
            ->where('username', $username)
            ->where('revoked', 0)
            ->where('expires_at', '>', time())
            ->select('family_id');

        return array_values(NativeDevice::query()
            ->where('username', $username)
            ->whereIn('id', $live)
            ->orderByDesc('last_used_at')
            ->orderBy('id')
            ->get()
            ->map(static fn (NativeDevice $device): array => [
                'id' => $device->id,
                'label' => $device->label,
                'clientId' => $device->client_id,
                'createdAt' => Carbon::createFromTimestampUTC($device->created_at)->toIso8601ZuluString(),
                'lastUsedAt' => Carbon::createFromTimestampUTC($device->last_used_at)->toIso8601ZuluString(),
                'current' => $device->id === $currentFamily,
            ])
            ->all());
    }

    /**
     * Signs one device out at once, its access token included.
     *
     * @throws ApiHttpException 404, the same for an unknown device and one of someone else
     */
    public function revoke(string $username, string $deviceId): void
    {
        $device = NativeDevice::query()->whereKey($deviceId)->where('username', $username)->first();
        if ($device === null) {
            throw new ApiHttpException(404, 'Device not found.', 'not_found');
        }
        // The row stays until the cleanup in register(): it keeps marking these tokens as a device's.
        $this->refreshTokens->revokeFamilyOf($username, $device->id);
    }

    /** Part of a sign-out everywhere: codes that were not used yet go too. */
    public function forgetUser(string $username): void
    {
        NativeAuthCode::query()->where('username', $username)->delete();
    }
}
