<?php

declare(strict_types=1);

namespace App\Services\Native;

use App\Exceptions\ApiHttpException;
use Illuminate\Support\Facades\Crypt;
use Throwable;

/**
 * A checked authorization request. Between the page and the decision it travels sealed and
 * bound to the person it was shown to, which also makes it the guard against a forged POST.
 */
final readonly class NativeAuthorizationRequest
{
    private const SEAL_SECONDS = 600;

    private function __construct(
        public string $state,
        public string $codeChallenge,
        public string $label,
    ) {}

    /**
     * @param  array<array-key, mixed>  $query
     *
     * @throws ApiHttpException 400; nothing is sent to an address that was not checked
     */
    public static function fromQuery(array $query): self
    {
        if (($query['client_id'] ?? null) !== NativeClient::ID) {
            throw self::invalid('This app is not known here.');
        }
        if (($query['redirect_uri'] ?? null) !== NativeClient::REDIRECT_URI) {
            throw self::invalid('This app asks to send the answer to an address that is not its own.');
        }
        if (($query['response_type'] ?? null) !== 'code' || ($query['code_challenge_method'] ?? null) !== 'S256') {
            throw self::invalid('response_type must be code and code_challenge_method must be S256.');
        }
        $challenge = $query['code_challenge'] ?? null;
        if (! is_string($challenge) || preg_match('/^[A-Za-z0-9_-]{43}$/D', $challenge) !== 1) {
            throw self::invalid('code_challenge is missing or malformed.');
        }
        $state = $query['state'] ?? null;
        if (! is_string($state) || preg_match('/^[\x21-\x7E]{8,512}$/D', $state) !== 1) {
            throw self::invalid('state is missing or malformed.');
        }
        $label = NativeClient::label($query['device_label'] ?? null);
        if ($label === null) {
            throw self::invalid('device_label is missing.');
        }

        return new self($state, $challenge, $label);
    }

    public function seal(string $username, int $epoch): string
    {
        return Crypt::encryptString(json_encode([
            'use' => 'native-authorize',
            'u' => $username,
            'ep' => $epoch,
            'exp' => now()->getTimestamp() + self::SEAL_SECONDS,
            's' => $this->state,
            'c' => $this->codeChallenge,
            'l' => $this->label,
        ], JSON_THROW_ON_ERROR));
    }

    /**
     * @return array{0: self, 1: int} the request, and the access-token epoch it was shown under
     *
     * @throws ApiHttpException 400
     */
    public static function open(mixed $sealed, string $username): array
    {
        $data = null;
        if (is_string($sealed) && strlen($sealed) <= 8192) {
            try {
                $data = json_decode(Crypt::decryptString($sealed), true, 4, JSON_THROW_ON_ERROR);
            } catch (Throwable) {
                $data = null;
            }
        }
        if (! is_array($data)
            || ($data['use'] ?? null) !== 'native-authorize'
            || ($data['u'] ?? null) !== $username
            || ! is_int($data['exp'] ?? null) || $data['exp'] < now()->getTimestamp()
            || ! is_int($data['ep'] ?? null)
            || ! is_string($data['s'] ?? null) || ! is_string($data['c'] ?? null) || ! is_string($data['l'] ?? null)
        ) {
            throw self::invalid('This page has expired. Start again in the app.');
        }

        return [new self($data['s'], $data['c'], $data['l']), $data['ep']];
    }

    private static function invalid(string $message): ApiHttpException
    {
        return new ApiHttpException(400, $message, 'invalid_request');
    }
}
