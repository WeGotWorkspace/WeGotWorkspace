@extends('mcp.layout')

@section('title', 'Connect device')
@section('mainClass', 'mcp-shell')

@section('content')
    <header class="mcp-header">
        <h1 class="mcp-title">Connect this device?</h1>
        <p class="mcp-lead">
            <span class="mcp-origin">{{ $label }}</span> wants to keep the files of
            <span class="mcp-origin">{{ $workspace }}</span> in sync as
            <span class="mcp-origin">{{ $username }}</span>.
        </p>
    </header>
    <form method="post" action="{{ \App\Services\Native\NativeClient::AUTHORIZE_PATH }}">
        <input type="hidden" name="request" value="{{ $sealed }}">
        <div class="mcp-card">
            <p class="mcp-warn" role="note">
                <strong class="mcp-warn__title">Did you start this yourself?</strong>
                Allow it only if you just chose to sign in in the Files app on your own device.
                The device then reads and changes your files until you sign it out.
            </p>
        </div>
        <div class="mcp-actions">
            <button type="submit" name="decision" value="deny" class="mcp-btn mcp-btn--secondary">Deny</button>
            <button type="submit" name="decision" value="allow" class="mcp-btn mcp-btn--primary">Allow</button>
        </div>
    </form>
    <p class="mcp-lead"><a href="{{ $otherAccount }}">Use another account</a></p>
@endsection
