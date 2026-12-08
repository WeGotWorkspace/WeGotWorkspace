<?php

declare(strict_types=1);

namespace App\Services\Federation\Provider;

use InvalidArgumentException;

/**
 * The redirect and logout URIs of a client, from a manual registration or a
 * metadata document: one origin for all of them, no fragments, no user info.
 */
final class ClientUris
{
    public const MAX_REDIRECT_URIS = 10;

    /**
     * @return array{origin: string, redirect_uris: list<string>, post_logout_redirect_uris: list<string>, backchannel_logout_uri: string|null}
     *
     * @throws InvalidArgumentException
     */
    public static function validate(
        mixed $redirectUris,
        mixed $postLogoutRedirectUris,
        mixed $backchannelLogoutUri,
        ?string $expectedOrigin = null,
    ): array {
        $loopback = OriginNormalizer::loopbackHttpAllowed();
        $redirects = self::uriList($redirectUris, 'redirect_uris', 1);
        $origin = $expectedOrigin;
        foreach ($redirects as $uri) {
            $uriOrigin = OriginNormalizer::originOfUri($uri, $loopback);
            if ($uriOrigin === null) {
                throw new InvalidArgumentException('Every redirect URI must be a clean https URL.');
            }
            $origin ??= $uriOrigin;
            if ($uriOrigin !== $origin) {
                throw new InvalidArgumentException('Every redirect URI must be on one origin.');
            }
        }
        $post = $postLogoutRedirectUris === null ? [] : self::uriList($postLogoutRedirectUris, 'post_logout_redirect_uris', 0);
        foreach ($post as $uri) {
            if (OriginNormalizer::originOfUri($uri, $loopback) !== $origin) {
                throw new InvalidArgumentException('Post-logout redirect URIs must be on the same origin as the redirect URIs.');
            }
        }
        $logout = null;
        if ($backchannelLogoutUri !== null && $backchannelLogoutUri !== '') {
            if (! is_string($backchannelLogoutUri) || OriginNormalizer::originOfUri($backchannelLogoutUri, $loopback) !== $origin) {
                throw new InvalidArgumentException('The back-channel logout URI must be on the same origin as the redirect URIs.');
            }
            $logout = $backchannelLogoutUri;
        }
        if ($origin === null) {
            throw new InvalidArgumentException('redirect_uris is required.');
        }

        return [
            'origin' => $origin,
            'redirect_uris' => $redirects,
            'post_logout_redirect_uris' => $post,
            'backchannel_logout_uri' => $logout,
        ];
    }

    /**
     * @return list<string>
     */
    private static function uriList(mixed $value, string $field, int $min): array
    {
        if (! is_array($value) || ! array_is_list($value) || count($value) < $min || count($value) > self::MAX_REDIRECT_URIS) {
            throw new InvalidArgumentException($field.' must be a list of '.$min.' to '.self::MAX_REDIRECT_URIS.' URIs.');
        }
        $out = [];
        foreach ($value as $uri) {
            if (! is_string($uri) || $uri === '' || strlen($uri) > 2048) {
                throw new InvalidArgumentException($field.' must contain URI strings only.');
            }
            $out[] = $uri;
        }

        return array_values(array_unique($out));
    }
}
