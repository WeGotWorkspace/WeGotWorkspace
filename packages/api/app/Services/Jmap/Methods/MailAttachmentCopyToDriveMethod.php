<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodException;
use App\Services\Jmap\Methods\Concerns\ServesMailAccounts;
use App\Services\Mail\Attachments\MailAttachmentToDrive;
use App\Services\Mail\Jmap\MailJmapAccounts;

/**
 * MailAttachment/copyToDrive (WGW, #401): saves an attachment of a message in the caller's
 * Drive, on the server. Arguments: `accountId` (the mail account), `blobId` (the attachment's
 * `mb-` blob), `name`, and `parentId` (a Drive folder in the mailbox owner's tree; null for
 * "Mail attachments"). Answers `{accountId, fileNodeId, name, parentId}`; `name` is the one
 * Drive gave when the folder already had that name.
 */
final class MailAttachmentCopyToDriveMethod implements JmapForeignAccountMethodInterface, JmapMethodInterface
{
    use ServesMailAccounts;

    public function __construct(
        private readonly MailJmapAccounts $mailAccounts,
        private readonly MailAttachmentToDrive $toDrive,
    ) {}

    public static function name(): string
    {
        return 'MailAttachment/copyToDrive';
    }

    public static function capability(): string
    {
        // Under the mail capability Mail already uses; the WGW account capability is per account.
        return JmapCapabilities::MAIL_IETF;
    }

    public function requiresAccountId(): bool
    {
        return true;
    }

    public function handle(string $username, array $args): array
    {
        $account = $this->mailAccounts->account($username, $args);
        $blobId = $args['blobId'] ?? null;
        $name = $args['name'] ?? null;
        $parentId = $args['parentId'] ?? null;
        if (! is_string($blobId) || ! is_string($name) || trim($name) === '' || ($parentId !== null && ! is_string($parentId))) {
            throw new JmapMethodException('invalidArguments', 'blobId and name are strings; parentId is a string or null.');
        }

        return ['accountId' => $args['accountId']] + $this->toDrive->save($username, $account, $blobId, $name, $parentId);
    }
}
