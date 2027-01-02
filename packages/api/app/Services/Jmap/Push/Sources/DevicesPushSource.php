<?php

declare(strict_types=1);

namespace App\Services\Jmap\Push\Sources;

use App\Services\Jmap\AccountSecurity\AccountSecurityStates;
use App\Services\Jmap\AccountSecurity\DeviceType;

/** Device (#3229): see {@see AccountSecurityPushSource}. */
final class DevicesPushSource extends AccountSecurityPushSource
{
    public function __construct(DeviceType $type, AccountSecurityStates $states)
    {
        parent::__construct($type, $states);
    }

    public function types(): array
    {
        return ['Device'];
    }

    public function name(): string
    {
        return 'devices';
    }

    public function stateSource(): string
    {
        return "a digest of the user's live native devices, without when they were last used";
    }

    public function note(): string
    {
        return "the user's signed-in native devices; the client reads the list again";
    }
}
