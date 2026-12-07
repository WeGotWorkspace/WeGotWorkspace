use Sabre\CalDAV\Backend\PDO as CalPDO;
use Sabre\DAV\Xml\Element\Sharee;
use Sabre\DAV\Sharing\Plugin as SharingPlugin;
use Illuminate\Support\Facades\DB;
$pdo = DB::connection('wgw')->getPdo();
$row = $pdo->query("select calendarid, id from calendarinstances where principaluri='principals/admin' and uri='default'")->fetch();
$cal = new CalPDO($pdo);
$cal->updateInvites([(int) $row['calendarid'], (int) $row['id']], [new Sharee([
    'href' => 'mailto:sharee@example.test', 'principal' => 'principals/sharee',
    'access' => SharingPlugin::ACCESS_READ, 'properties' => ['{DAV:}displayname' => 'Admin (shared)'],
])]);
echo json_encode($pdo->query("select principaluri, uri, access from calendarinstances where calendarid=".(int)$row['calendarid'])->fetchAll(PDO::FETCH_ASSOC)), "\n";
