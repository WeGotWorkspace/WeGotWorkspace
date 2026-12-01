<?php

declare(strict_types=1);

namespace App\Dav\Auth;

use App\Services\Auth\AppPasswordScope;

/**
 * The scope of the sign-in the DAV server is answering (#2511). One instance per
 * server, so it lives and dies with the request: the auth backend writes it where
 * the password is matched, and the scope plugin and the address book home read it.
 * Nothing is set until someone is signed in, and a reader treats "not set" as no
 * access, never as `all`.
 */
final class RequestAppPasswordScope
{
    private ?AppPasswordScope $scope = null;

    public function set(AppPasswordScope $scope): void
    {
        $this->scope = $scope;
    }

    public function reset(): void
    {
        $this->scope = null;
    }

    public function get(): ?AppPasswordScope
    {
        return $this->scope;
    }
}
