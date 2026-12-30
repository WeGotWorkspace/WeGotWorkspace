<?php

declare(strict_types=1);

namespace App\Services\Jmap\Push\Sources;

use App\Services\Jmap\AccountSecurity\AccountSecurityStates;
use App\Services\Jmap\AccountSecurity\AppPasswordType;

/** AppPassword (#3229): see {@see AccountSecurityPushSource}. */
final class AppPasswordsPushSource extends AccountSecurityPushSource
{
    public function __construct(AppPasswordType $type, AccountSecurityStates $states)
    {
        parent::__construct($type, $states);
    }

    public function types(): array
    {
        return ['AppPassword'];
    }

    public function name(): string
    {
        return 'apppasswords';
    }

    public function stateSource(): string
    {
        return "a digest of the user's active app passwords, without when they were last used";
    }

    public function note(): string
    {
        return "the user's app passwords; Settings → Security reads the list again";
    }
}
