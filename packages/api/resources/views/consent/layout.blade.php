<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="color-scheme" content="light dark">
    <title>@yield('title') — WeGotWorkspace</title>
    <link rel="stylesheet" href="/fonts/fonts.css">
    @include('consent.partials.styles')
</head>
<body class="consent-page">
    {{-- Mirrors `ConsentPage` in packages/apps/src/consent-page; change both together. --}}
    <header class="consent-header">@include('consent.partials.brand')</header>
    <main class="consent-body">
        <div class="consent-column @yield('columnClass')">
            <div class="consent-card">
                @yield('content')
            </div>
            @yield('below')
        </div>
    </main>
</body>
</html>
