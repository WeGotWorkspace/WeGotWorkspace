<?php

declare(strict_types=1);

namespace App\Services\Collab;

use App\Models\AppSetting;
use Illuminate\Support\Facades\Crypt;

/**
 * The ECDSA P-384 pair that signs collaboration tickets (contract C2).
 *
 * The pair is generated on first use and kept in `app_settings`: the private
 * PEM encrypted with the application key, the key id in the clear. Only the
 * public half ever leaves the server, as a JWK carrying its `kid` so clients
 * can cache it. Rotation publishes a new `kid`; tickets signed by the previous
 * one are not revoked — they expire on their own fifteen minutes later.
 */
final class CollabTicketKeyring
{
    public const PRIVATE_PEM_SETTING = 'collab_ticket_private_pem';

    public const KID_SETTING = 'collab_ticket_kid';

    private const COORDINATE_BYTES = 48;

    private const CURVE = 'secp384r1';

    /**
     * Read through to the stored pair on every call. Laravel memoises the
     * resolved controller on the route, so an instance outlives a request and a
     * cached pair here would keep signing with a key that rotation retired.
     *
     * @return array{kid: string, pem: string}
     */
    public function current(): array
    {
        $pair = $this->read();
        if ($pair !== null && $pair['curve'] !== self::CURVE) {
            $this->retire($pair['sealed']);
            $pair = null;
        }
        $pair ??= $this->generate();

        return ['kid' => $pair['kid'], 'pem' => $pair['pem']];
    }

    /**
     * Public half in JWK form, ready for `crypto.subtle.importKey('jwk', …)`.
     *
     * @return array{kty: string, crv: string, x: string, y: string, kid: string, alg: string, use: string}
     */
    public function publicJwk(): array
    {
        $pair = $this->current();
        $key = openssl_pkey_get_private($pair['pem']);
        if ($key === false) {
            throw new \RuntimeException('The stored collaboration ticket key is unreadable.');
        }

        $details = openssl_pkey_get_details($key);
        $curve = is_array($details) ? ($details['ec'] ?? null) : null;
        if (! is_array($curve) || ! is_string($curve['x'] ?? null) || ! is_string($curve['y'] ?? null)) {
            throw new \RuntimeException('The stored collaboration ticket key is not an EC key.');
        }

        return [
            'kty' => 'EC',
            'crv' => 'P-384',
            'x' => CollabTicketCodec::base64UrlEncode($this->coordinate($curve['x'])),
            'y' => CollabTicketCodec::base64UrlEncode($this->coordinate($curve['y'])),
            'kid' => $pair['kid'],
            'alg' => 'ES384',
            'use' => 'sig',
        ];
    }

    /**
     * @return array{kid: string, pem: string}
     */
    public function rotate(): array
    {
        AppSetting::query()
            ->whereIn('name', [self::PRIVATE_PEM_SETTING, self::KID_SETTING])
            ->delete();

        return $this->current();
    }

    /**
     * Installs from before P-384 hold a P-256 pair. Only the request that still
     * finds that exact sealed key removes it, so concurrent requests end up
     * adopting one new pair instead of deleting each other's.
     */
    private function retire(string $sealed): void
    {
        AppSetting::query()->getConnection()->transaction(function () use ($sealed): void {
            $removed = AppSetting::query()
                ->where('name', self::PRIVATE_PEM_SETTING)
                ->where('value', $sealed)
                ->delete();
            if ($removed > 0) {
                AppSetting::query()->where('name', self::KID_SETTING)->delete();
            }
        });
    }

    /**
     * @return array{kid: string, pem: string, sealed: string, curve: string|null}|null
     */
    private function read(): ?array
    {
        $stored = AppSetting::query()
            ->whereIn('name', [self::PRIVATE_PEM_SETTING, self::KID_SETTING])
            ->pluck('value', 'name');
        $kid = trim((string) ($stored[self::KID_SETTING] ?? ''));
        $sealed = trim((string) ($stored[self::PRIVATE_PEM_SETTING] ?? ''));
        if ($kid === '' || $sealed === '') {
            return null;
        }

        try {
            $pem = Crypt::decryptString($sealed);
        } catch (\Throwable) {
            return null;
        }

        $key = openssl_pkey_get_private($pem);
        if ($key === false) {
            return null;
        }
        $details = openssl_pkey_get_details($key);
        $curve = is_array($details) ? ($details['ec']['curve_name'] ?? null) : null;

        return ['kid' => $kid, 'pem' => $pem, 'sealed' => $sealed, 'curve' => is_string($curve) ? $curve : null];
    }

    /**
     * First use on a fresh install. Two concurrent joins can both get here, so
     * the row is only claimed when it is still empty and the loser adopts the
     * pair the winner published rather than signing with an orphan key.
     *
     * @return array{kid: string, pem: string, sealed: string, curve: string|null}
     */
    private function generate(): array
    {
        $resource = openssl_pkey_new([
            'curve_name' => self::CURVE,
            'private_key_type' => OPENSSL_KEYTYPE_EC,
        ]);
        if ($resource === false || ! openssl_pkey_export($resource, $pem)) {
            throw new \RuntimeException('Could not generate a collaboration ticket key.');
        }

        $claim = [
            ['name' => self::KID_SETTING, 'value' => bin2hex(random_bytes(8))],
            ['name' => self::PRIVATE_PEM_SETTING, 'value' => Crypt::encryptString($pem)],
        ];
        AppSetting::query()->insertOrIgnore($claim);

        $published = $this->read();
        if ($published === null || $published['curve'] !== self::CURVE) {
            // A leftover row (a P-256 PEM without its kid, or an unreadable one)
            // blocked the claim: clear what is stored and claim again.
            AppSetting::query()
                ->whereIn('name', [self::PRIVATE_PEM_SETTING, self::KID_SETTING])
                ->delete();
            AppSetting::query()->insertOrIgnore($claim);
            $published = $this->read();
        }
        if ($published === null || $published['curve'] !== self::CURVE) {
            throw new \RuntimeException('Could not store the collaboration ticket key.');
        }

        return $published;
    }

    /** OpenSSL hands back the shortest big-endian form; a JWK coordinate is fixed width. */
    private function coordinate(string $raw): string
    {
        return str_pad($raw, self::COORDINATE_BYTES, "\x00", STR_PAD_LEFT);
    }
}
