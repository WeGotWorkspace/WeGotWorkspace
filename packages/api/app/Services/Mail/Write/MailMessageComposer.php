<?php

declare(strict_types=1);

namespace App\Services\Mail\Write;

use App\Models\MailAccount;
use App\Services\Jmap\Blobs\JmapBlobService;
use App\Services\Mail\Jmap\MailBlobResolver;
use App\Services\Mail\Mime\HtmlText;
use Symfony\Component\Mime\Address;
use Symfony\Component\Mime\Email;
use Symfony\Component\Mime\Header\Headers;
use Symfony\Component\Mime\Part\DataPart;

/**
 * Builds the RFC 5322 message for `Email/set` create (#401) from the JMAP
 * properties the app sends: addresses, subject, threading headers, a text and
 * an HTML body, and attachments from uploaded blobs (or parts of mail already
 * in the account, for forwarding). HTML always gets a plain-text alternative.
 *
 * The From address must be the account's own address: a mailbox sends only as
 * itself. The Bcc header stays in the stored draft; it is removed when sent.
 */
final class MailMessageComposer
{
    public const MAX_ATTACHMENTS_BYTES = 26_214_400;

    private const MAX_RECIPIENTS = 100;

    public function __construct(
        private readonly JmapBlobService $blobs,
        private readonly MailBlobResolver $mailBlobs,
    ) {}

    /** @param  array<string, mixed>  $create */
    public function compose(string $username, MailAccount $account, array $create): string
    {
        $email = new Email;
        $from = $this->addresses($create['from'] ?? null, 'from');
        if ($from === []) {
            $from = [new Address($account->email, $account->display_name)];
        }
        if (count($from) !== 1 || strcasecmp($from[0]->getAddress(), $account->email) !== 0) {
            throw MailSetException::invalid('A message is sent from the account\'s own address.', ['from']);
        }
        $email->from(...$from);
        $recipients = 0;
        foreach (['to' => 'to', 'cc' => 'cc', 'bcc' => 'bcc', 'replyTo' => 'replyTo'] as $property => $method) {
            $list = $this->addresses($create[$property] ?? null, $property);
            if ($property !== 'replyTo') {
                $recipients += count($list);
            }
            if ($list !== []) {
                $email->{$method}(...$list);
            }
        }
        if ($recipients > self::MAX_RECIPIENTS) {
            throw MailSetException::invalid('At most '.self::MAX_RECIPIENTS.' recipients.', ['to']);
        }
        $subject = $create['subject'] ?? '';
        if (! is_string($subject) || mb_strlen($subject) > 1000) {
            throw MailSetException::invalid('subject must be a string.', ['subject']);
        }
        $email->subject(str_replace(["\r", "\n"], ' ', $subject));
        $sentAt = $create['sentAt'] ?? null;
        $date = is_string($sentAt) && strtotime($sentAt) !== false ? new \DateTimeImmutable($sentAt) : new \DateTimeImmutable;
        $email->date($date);
        // The app names the Message-ID of a queued send, so a replay finds the message it made
        // the first time ({@see MailEmailSet::create()}); otherwise the server picks one.
        $own = $this->messageIds($create['messageId'] ?? null, 'messageId');
        if (count($own) > 1) {
            throw MailSetException::invalid('messageId names one message id.', ['messageId']);
        }
        $email->getHeaders()->addIdHeader('Message-ID', $own[0] ?? bin2hex(random_bytes(16)).'@'.$this->domain($account->email));
        foreach (['inReplyTo' => 'In-Reply-To', 'references' => 'References'] as $property => $header) {
            $ids = $this->messageIds($create[$property] ?? null, $property);
            if ($ids !== []) {
                $email->getHeaders()->addIdHeader($header, $ids);
            }
        }

        $values = is_array($create['bodyValues'] ?? null) ? $create['bodyValues'] : [];
        $html = $this->bodyValue($create['htmlBody'] ?? null, $values, 'htmlBody');
        $text = $this->bodyValue($create['textBody'] ?? null, $values, 'textBody');
        if ($html !== null) {
            $email->html($html);
            $email->text($text ?? HtmlText::toText($html));
        } else {
            $email->text($text ?? '');
        }
        $this->attach($username, $account, $email, $create['attachments'] ?? null);

        // Symfony leaves Bcc out of the message; a draft keeps it (sending removes it again).
        $bcc = $email->getBcc();
        $raw = $email->toString();
        if ($bcc !== []) {
            $raw = (new Headers)->addMailboxListHeader('Bcc', $bcc)->toString().$raw;
        }

        return $raw;
    }

    /** @return list<Address> */
    private function addresses(mixed $list, string $property): array
    {
        if ($list === null) {
            return [];
        }
        if (! is_array($list) || ! array_is_list($list)) {
            throw MailSetException::invalid($property.' must be a list of addresses.', [$property]);
        }
        $out = [];
        foreach ($list as $item) {
            $address = is_array($item) ? ($item['email'] ?? null) : null;
            $name = is_array($item) ? ($item['name'] ?? '') : '';
            if (! is_string($address) || filter_var($address, FILTER_VALIDATE_EMAIL) === false || ! is_string($name)) {
                throw MailSetException::invalid('Not a valid address in '.$property.'.', [$property]);
            }
            $out[] = new Address($address, str_replace(["\r", "\n"], ' ', (string) $name));
        }

        return $out;
    }

    /** @return list<string> */
    private function messageIds(mixed $list, string $property): array
    {
        if ($list === null) {
            return [];
        }
        if (! is_array($list) || ! array_is_list($list) || count($list) > 100) {
            throw MailSetException::invalid($property.' must be a list of message ids.', [$property]);
        }
        $out = [];
        foreach ($list as $id) {
            if (! is_string($id) || preg_match('/^[^\s<>@]{1,200}@[^\s<>@]{1,200}$/', trim($id, '<>')) !== 1) {
                throw MailSetException::invalid('Not a valid message id in '.$property.'.', [$property]);
            }
            $out[] = trim($id, '<>');
        }

        return $out;
    }

    /** @param  array<mixed>  $values */
    private function bodyValue(mixed $parts, array $values, string $property): ?string
    {
        if ($parts === null) {
            return null;
        }
        if (! is_array($parts) || count($parts) !== 1 || ! is_array($parts[0] ?? null)) {
            throw MailSetException::invalid($property.' must have exactly one part.', [$property]);
        }
        $partId = $parts[0]['partId'] ?? null;
        $value = is_string($partId) && is_array($values[$partId] ?? null) ? ($values[$partId]['value'] ?? null) : null;
        if (! is_string($value)) {
            throw MailSetException::invalid($property.' needs a value in bodyValues.', [$property, 'bodyValues']);
        }

        return $value;
    }

    private function attach(string $username, MailAccount $account, Email $email, mixed $attachments): void
    {
        if ($attachments === null) {
            return;
        }
        if (! is_array($attachments) || ! array_is_list($attachments)) {
            throw MailSetException::invalid('attachments must be a list.', ['attachments']);
        }
        $total = 0;
        foreach ($attachments as $attachment) {
            $blobId = is_array($attachment) ? ($attachment['blobId'] ?? null) : null;
            if (! is_string($blobId)) {
                throw MailSetException::invalid('An attachment needs a blobId.', ['attachments']);
            }
            [$bytes, $storedType] = $this->blob($username, $account, $blobId);
            $total += strlen($bytes);
            if ($total > self::MAX_ATTACHMENTS_BYTES) {
                throw new MailSetException('tooLarge', 'Attachments are larger than 25 MB together.', ['attachments']);
            }
            $type = is_string($attachment['type'] ?? null) && preg_match('#^[\w.+-]+/[\w.+-]+$#', $attachment['type']) === 1
                ? $attachment['type'] : $storedType;
            $name = is_string($attachment['name'] ?? null) ? str_replace(["\r", "\n", '"'], ' ', $attachment['name']) : null;
            $part = new DataPart($bytes, $name, $type);
            $cid = $attachment['cid'] ?? null;
            if (($attachment['disposition'] ?? null) === 'inline' && is_string($cid) && str_contains($cid, '@')) {
                $part->asInline()->setContentId(trim($cid, '<>'));
            }
            $email->addPart($part);
        }
    }

    /** @return array{string, string} bytes and media type */
    private function blob(string $username, MailAccount $account, string $blobId): array
    {
        if (str_starts_with($blobId, 'mb-')) {
            $content = $this->mailBlobs->resolve($account, $blobId);
            $stream = $content?->open();
            if ($content !== null && is_resource($stream)) {
                $bytes = stream_get_contents($stream, self::MAX_ATTACHMENTS_BYTES + 1);
                fclose($stream);
                if (is_string($bytes)) {
                    return [$bytes, $content->mediaType];
                }
            }
        } else {
            $stored = $this->blobs->retrieve($username, $blobId);
            if ($stored !== null) {
                return [$stored['contents'], $stored['mediaType']];
            }
        }
        throw MailSetException::invalid('Unknown attachment blob.', ['attachments']);
    }

    private function domain(string $email): string
    {
        $at = strrpos($email, '@');

        return $at === false ? 'wgw.invalid' : substr($email, $at + 1);
    }
}
