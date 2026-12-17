@extends('mcp.layout')

@section('title', 'Authorize '.$app)
@section('mainClass', 'mcp-shell')

@section('content')
    <header class="mcp-header">
        <h1 class="mcp-title">Authorize {{ $app }}?</h1>
        <p class="mcp-lead">
            The app on <span class="mcp-origin">{{ $label }}</span> gets access to your files in
            <span class="mcp-origin">{{ $workspace }}</span>, signed in as
            <span class="mcp-origin">{{ $username }}</span>.
        </p>
    </header>
    <form method="post" action="{{ \App\Services\Native\NativeClient::AUTHORIZE_PATH }}">
        <input type="hidden" name="request" value="{{ $sealed }}">
        <div class="mcp-card">
            <p class="mcp-warn" role="note">
                <strong class="mcp-warn__title">Did you start this yourself?</strong>
                Authorize it only if you just started this in the app on your own device.
                The device then reads and changes your files until you sign it out.
            </p>
        </div>
        <div class="mcp-actions">
            <button type="submit" name="decision" value="deny" class="mcp-btn mcp-btn--secondary">Deny</button>
            <button type="submit" name="decision" value="allow" class="mcp-btn mcp-btn--primary">Authorize</button>
        </div>
    </form>
    <p class="mcp-lead"><a href="{{ $otherAccount }}">Use another account</a></p>
@endsection
