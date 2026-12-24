<?php

declare(strict_types=1);

namespace App\Services\Federation\Provider;

use RuntimeException;

/**
 * An OAuth/OIDC error of the home identity provider. `$redirectUri` is set
 * only once the redirect URI is known to belong to the client; before that the
 * browser must never be sent anywhere.
 */
final class ProviderException extends RuntimeException
{
    public function __construct(
        public readonly string $error,
        string $description,
        public readonly int $status = 400,
        public readonly ?string $redirectUri = null,
        public readonly ?string $state = null,
    ) {
        parent::__construct($description);
    }

    public static function notEnabled(): self
    {
        return new self('not_enabled', 'Workspace sign-in is not enabled on this workspace.', 404);
    }

    public function redirectable(): bool
    {
        return $this->redirectUri !== null;
    }

    public function withRedirect(string $redirectUri, ?string $state): self
    {
        return new self($this->error, $this->getMessage(), $this->status, $redirectUri, $state);
    }

    /**
     * @return array{error: string, error_description: string}
     */
    public function body(): array
    {
        return ['error' => $this->error, 'error_description' => $this->getMessage()];
    }
}
