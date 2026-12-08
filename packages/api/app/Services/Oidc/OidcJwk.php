<?php

declare(strict_types=1);

namespace App\Services\Oidc;

/**
 * Turns a JSON Web Key into a PEM public key, for RSA (2048 bits or more) and
 * EC P-256 only. Anything else, or a key OpenSSL does not accept (a point that
 * is not on the curve, for one), yields null.
 */
final class OidcJwk
{
    public const TYPE_RSA = 'RSA';

    public const TYPE_EC = 'EC';

    /** DER prefix of a P-256 SubjectPublicKeyInfo up to the uncompressed point marker. */
    private const EC_P256_SPKI_PREFIX = '3059301306072a8648ce3d020106082a8648ce3d030107034200';

    /**
     * @param  array<mixed>  $jwk
     * @return array{kid: string, type: string, pem: string}|null
     */
    public static function parse(array $jwk): ?array
    {
        $kid = $jwk['kid'] ?? null;
        $kty = $jwk['kty'] ?? null;
        if (! is_string($kid) || $kid === '' || strlen($kid) > 255 || ! is_string($kty)) {
            return null;
        }
        if (isset($jwk['use']) && $jwk['use'] !== 'sig') {
            return null;
        }
        $der = match ($kty) {
            self::TYPE_RSA => self::rsaDer($jwk),
            self::TYPE_EC => self::ecDer($jwk),
            default => null,
        };
        if ($der === null) {
            return null;
        }
        $pem = "-----BEGIN PUBLIC KEY-----\n".chunk_split(base64_encode($der), 64, "\n")."-----END PUBLIC KEY-----\n";
        if (openssl_pkey_get_public($pem) === false) {
            return null;
        }

        return ['kid' => $kid, 'type' => $kty, 'pem' => $pem];
    }

    /**
     * @param  array<mixed>  $jwk
     */
    private static function rsaDer(array $jwk): ?string
    {
        $n = self::b64($jwk['n'] ?? null);
        $e = self::b64($jwk['e'] ?? null);
        if ($n === null || $e === null || strlen(ltrim($n, "\0")) < 256 || strlen($e) > 8) {
            return null;
        }
        $rsaKey = self::seq(self::int($n).self::int($e));
        $algorithm = self::seq("\x06\x09\x2a\x86\x48\x86\xf7\x0d\x01\x01\x01\x05\x00");

        return self::seq($algorithm."\x03".self::len(strlen($rsaKey) + 1)."\x00".$rsaKey);
    }

    /**
     * @param  array<mixed>  $jwk
     */
    private static function ecDer(array $jwk): ?string
    {
        if (($jwk['crv'] ?? null) !== 'P-256') {
            return null;
        }
        $x = self::b64($jwk['x'] ?? null);
        $y = self::b64($jwk['y'] ?? null);
        if ($x === null || $y === null || strlen($x) !== 32 || strlen($y) !== 32) {
            return null;
        }

        return (string) hex2bin(self::EC_P256_SPKI_PREFIX)."\x04".$x.$y;
    }

    private static function b64(mixed $value): ?string
    {
        if (! is_string($value) || $value === '' || preg_match('/^[A-Za-z0-9_-]+$/', $value) !== 1) {
            return null;
        }
        $decoded = base64_decode(strtr($value, '-_', '+/'), true);

        return $decoded === false || $decoded === '' ? null : $decoded;
    }

    private static function int(string $bytes): string
    {
        $bytes = ltrim($bytes, "\0");
        if ($bytes === '' || (ord($bytes[0]) & 0x80) !== 0) {
            $bytes = "\0".$bytes;
        }

        return "\x02".self::len(strlen($bytes)).$bytes;
    }

    private static function seq(string $content): string
    {
        return "\x30".self::len(strlen($content)).$content;
    }

    private static function len(int $length): string
    {
        if ($length < 0x80) {
            return chr($length);
        }
        $bytes = ltrim(pack('N', $length), "\0");

        return chr(0x80 | strlen($bytes)).$bytes;
    }
}
