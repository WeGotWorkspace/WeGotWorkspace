<?php

declare(strict_types=1);

namespace App\Dav\Server;

use App\Dav\Storage\DavPayloadCodec;
use Sabre\CalDAV\Backend\PDO as CalPDO;

/**
 * Sabre's CalDAV PDO backend with its data columns behind the storage seam
 * (#3037): `calendarobjects.calendardata` and `schedulingobjects.calendardata`
 * pass through DavPayloadCodec on every read and write.
 *
 * Etag, size and the denormalized columns (component type, occurrences, UID)
 * are still computed from the plain data, as Sabre does. Every service gets
 * this class from WgwCalendarBackendFactory; the DAV server uses
 * WgwCalendarBackend, which extends it.
 */
class WgwCalPdo extends CalPDO
{
    /** True while calendarQuery() runs, whose post-filter reads raw rows. */
    private bool $filteringRawRows = false;

    /**
     * @param  mixed  $calendarId
     * @param  string  $objectUri
     * @return array<string, mixed>|null
     */
    public function getCalendarObject($calendarId, $objectUri)
    {
        $object = parent::getCalendarObject($calendarId, $objectUri);

        return is_array($object) ? $this->loaded($object) : $object;
    }

    /**
     * @param  mixed  $calendarId
     * @param  array<int, string>  $uris
     * @return list<array<string, mixed>>
     */
    public function getMultipleCalendarObjects($calendarId, array $uris)
    {
        return array_values(array_map(
            fn (array $object): array => $this->loaded($object),
            parent::getMultipleCalendarObjects($calendarId, $uris),
        ));
    }

    /**
     * @param  mixed  $calendarId
     * @param  array<string, mixed>  $filters
     * @return list<string>
     */
    public function calendarQuery($calendarId, array $filters)
    {
        $this->filteringRawRows = true;
        try {
            return array_values(parent::calendarQuery($calendarId, $filters));
        } finally {
            $this->filteringRawRows = false;
        }
    }

    /**
     * @param  mixed  $calendarId
     * @param  string  $objectUri
     * @param  string|resource  $calendarData
     * @return string
     */
    public function createCalendarObject($calendarId, $objectUri, $calendarData)
    {
        [$calendarId] = $this->idPair($calendarId);
        $calendarData = self::text($calendarData);
        $extraData = $this->getDenormalizedData($calendarData);

        $stmt = $this->pdo->prepare('INSERT INTO '.$this->calendarObjectTableName.' (calendarid, uri, calendardata, lastmodified, etag, size, componenttype, firstoccurence, lastoccurence, uid) VALUES (:calendarid, :uri, :calendardata, :lastmodified, :etag, :size, :componenttype, :firstoccurence, :lastoccurence, :uid)');
        $stmt->bindValue('calendarid', $calendarId, \PDO::PARAM_INT);
        $stmt->bindValue('uri', $objectUri, \PDO::PARAM_STR);
        $stmt->bindValue('calendardata', $this->codec()->store($calendarData), \PDO::PARAM_LOB);
        $this->bindDenormalized($stmt, $extraData);
        $stmt->execute();
        $this->addChange($calendarId, $objectUri, 1);

        return '"'.$extraData['etag'].'"';
    }

    /**
     * @param  mixed  $calendarId
     * @param  string  $objectUri
     * @param  string|resource  $calendarData
     * @return string
     */
    public function updateCalendarObject($calendarId, $objectUri, $calendarData)
    {
        [$calendarId] = $this->idPair($calendarId);
        $calendarData = self::text($calendarData);
        $extraData = $this->getDenormalizedData($calendarData);

        $stmt = $this->pdo->prepare('UPDATE '.$this->calendarObjectTableName.' SET calendardata = :calendardata, lastmodified = :lastmodified, etag = :etag, size = :size, componenttype = :componenttype, firstoccurence = :firstoccurence, lastoccurence = :lastoccurence, uid = :uid WHERE calendarid = :calendarid AND uri = :uri');
        $stmt->bindValue('calendardata', $this->codec()->store($calendarData), \PDO::PARAM_LOB);
        $this->bindDenormalized($stmt, $extraData);
        $stmt->bindValue('calendarid', $calendarId, \PDO::PARAM_INT);
        $stmt->bindValue('uri', $objectUri, \PDO::PARAM_STR);
        $stmt->execute();
        $this->addChange($calendarId, $objectUri, 2);

        return '"'.$extraData['etag'].'"';
    }

    /**
     * @param  string  $principalUri
     * @param  string  $objectUri
     * @return array<string, mixed>|null
     */
    public function getSchedulingObject($principalUri, $objectUri)
    {
        // Sabre documents an array, but returns null for an unknown URI.
        /** @var array<string, mixed>|null $object */
        $object = parent::getSchedulingObject($principalUri, $objectUri);

        return $object === null ? null : $this->loaded($object);
    }

    /**
     * @param  string  $principalUri
     * @return list<array<string, mixed>>
     */
    public function getSchedulingObjects($principalUri)
    {
        return array_values(array_map(
            fn (array $object): array => $this->loaded($object),
            parent::getSchedulingObjects($principalUri),
        ));
    }

    /**
     * @param  string  $principalUri
     * @param  string  $objectUri
     * @param  string|resource  $objectData
     * @return void
     */
    public function createSchedulingObject($principalUri, $objectUri, $objectData)
    {
        $objectData = self::text($objectData);
        $stmt = $this->pdo->prepare('INSERT INTO '.$this->schedulingObjectTableName.' (principaluri, calendardata, uri, lastmodified, etag, size) VALUES (:principaluri, :calendardata, :uri, :lastmodified, :etag, :size)');
        $stmt->bindValue('principaluri', $principalUri, \PDO::PARAM_STR);
        $stmt->bindValue('calendardata', $this->codec()->store($objectData), \PDO::PARAM_LOB);
        $stmt->bindValue('uri', $objectUri, \PDO::PARAM_STR);
        $stmt->bindValue('lastmodified', time(), \PDO::PARAM_INT);
        $stmt->bindValue('etag', md5($objectData), \PDO::PARAM_STR);
        $stmt->bindValue('size', strlen($objectData), \PDO::PARAM_INT);
        $stmt->execute();
    }

    /**
     * calendarQuery() post-filters rows it read with SQL, so their data is
     * still in stored form; everything else passes loaded objects.
     *
     * @param  array<string, mixed>  $object
     * @param  array<string, mixed>  $filters
     * @return bool
     */
    protected function validateFilterForObject(array $object, array $filters)
    {
        if ($this->filteringRawRows && array_key_exists('calendardata', $object)) {
            $object = $this->loaded($object);
        }

        return parent::validateFilterForObject($object, $filters);
    }

    /**
     * @param  array<string, mixed>  $object
     * @return array<string, mixed>
     */
    private function loaded(array $object): array
    {
        if (array_key_exists('calendardata', $object) && $object['calendardata'] !== null) {
            $object['calendardata'] = $this->codec()->load(self::text($object['calendardata']));
        }

        return $object;
    }

    /**
     * @param  array<string, mixed>  $extraData
     */
    private function bindDenormalized(\PDOStatement $stmt, array $extraData): void
    {
        $stmt->bindValue('lastmodified', time(), \PDO::PARAM_INT);
        $stmt->bindValue('etag', $extraData['etag'], \PDO::PARAM_STR);
        $stmt->bindValue('size', $extraData['size'], \PDO::PARAM_INT);
        $stmt->bindValue('componenttype', $extraData['componentType'], \PDO::PARAM_STR);
        $stmt->bindValue('firstoccurence', $extraData['firstOccurence'], \PDO::PARAM_INT);
        $stmt->bindValue('lastoccurence', $extraData['lastOccurence'], \PDO::PARAM_INT);
        $stmt->bindValue('uid', $extraData['uid'], \PDO::PARAM_STR);
    }

    /**
     * @return array{0: mixed, 1: mixed}
     */
    private function idPair(mixed $calendarId): array
    {
        if (! is_array($calendarId)) {
            throw new \InvalidArgumentException('The value passed to $calendarId is expected to be an array with a calendarId and an instanceId');
        }

        return [$calendarId[0] ?? null, $calendarId[1] ?? null];
    }

    private static function text(mixed $data): string
    {
        if (is_resource($data)) {
            return (string) stream_get_contents($data);
        }

        return is_string($data) ? $data : (string) $data;
    }

    private function codec(): DavPayloadCodec
    {
        return app(DavPayloadCodec::class);
    }
}
