app(App\Services\Calendars\Availability\AvailabilitySettings::class)->setEnabled(getenv('WHO'), getenv('ON') === '1');
echo getenv('WHO'), ' switch=', getenv('ON'), "\n";
