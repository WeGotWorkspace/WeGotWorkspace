<?php

declare(strict_types=1);

namespace App\Dav\Server;

use App\Services\Contacts\VCardValueParameterRepair;
use Sabre\CardDAV\IAddressBook;
use Sabre\CardDAV\ICard;
use Sabre\DAV\ICollection;
use Sabre\DAV\INode;
use Sabre\DAV\Server;
use Sabre\DAV\ServerPlugin;

/**
 * Repairs vCard input that VObject cannot parse, before the CardDAV plugin
 * validates the body (priority 100). See {@see VCardValueParameterRepair}: a
 * Google birthday without a year made every such PUT a 500.
 *
 * The body is marked modified only when it changed, so Sabre then sends no ETag
 * and the client reads the stored copy back.
 */
final class VCardRepairPlugin extends ServerPlugin
{
    private const PRIORITY = 90;

    public function initialize(Server $server): void
    {
        $server->on('beforeWriteContent', [$this, 'beforeWriteContent'], self::PRIORITY);
        $server->on('beforeCreateFile', [$this, 'beforeCreateFile'], self::PRIORITY);
    }

    public function getPluginName(): string
    {
        return 'wgw-vcard-repair';
    }

    /**
     * @param  string|resource|null  $data
     */
    public function beforeWriteContent(string $path, INode $node, mixed &$data, bool &$modified): void
    {
        if ($node instanceof ICard) {
            $this->repair($data, $modified);
        }
    }

    /**
     * @param  string|resource|null  $data
     */
    public function beforeCreateFile(string $path, mixed &$data, ICollection $parent, bool &$modified): bool
    {
        if ($parent instanceof IAddressBook) {
            $this->repair($data, $modified);
        }

        return true;
    }

    /**
     * @param  string|resource|null  $data
     */
    private function repair(mixed &$data, bool &$modified): void
    {
        if (is_resource($data)) {
            $data = (string) stream_get_contents($data);
        }
        if (! is_string($data)) {
            return;
        }
        $repaired = VCardValueParameterRepair::repair($data);
        if ($repaired !== $data) {
            $data = $repaired;
            $modified = true;
        }
    }
}
