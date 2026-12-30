<?php

declare(strict_types=1);

namespace App\Mcp\Tools;

final class DriveShareTool extends MemberShareTool
{
    protected string $name = 'drive_share';

    protected string $description = 'Get or set member Drive shares (shareWith). Public links and guest email invites are refused.';

    protected function pathDescription(): string
    {
        return 'Drive path to share';
    }

    protected function assertSharePath(string $path): void
    {
        // Any Drive path: the share command checks ownership.
    }
}
