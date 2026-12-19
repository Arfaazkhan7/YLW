param([ValidateSet('snapshot', 'play', 'pause', 'toggle')][string]$Action = 'snapshot')

$ErrorActionPreference = 'Stop'
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $managerType = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]
  $propertiesType = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties, Windows.Media.Control, ContentType = WindowsRuntime]
  $asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() |
    Where-Object { $_.Name -eq 'AsTask' -and $_.IsGenericMethodDefinition -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -like 'IAsyncOperation*' } |
    Select-Object -First 1
  if (-not $asTask) { throw 'The Windows Runtime task adapter is unavailable.' }
  function Wait-WinRt([object]$Operation, [type]$ResultType) {
    $task = $asTask.MakeGenericMethod($ResultType).Invoke($null, @($Operation))
    if (-not $task.Wait(3000)) { throw 'Windows media-session operation timed out.' }
    return $task.GetAwaiter().GetResult()
  }
  $manager = Wait-WinRt ($managerType::RequestAsync()) $managerType
  $session = $manager.GetCurrentSession()
  if ($null -eq $session) {
    [pscustomobject]@{ ok = ($Action -eq 'snapshot'); available = $false; message = 'No supported Windows media session is active.' } | ConvertTo-Json -Compress
    exit 0
  }
  $before = $session.GetPlaybackInfo().PlaybackStatus.ToString()
  $accepted = $true
  if ($Action -ne 'snapshot') {
    $operation = switch ($Action) {
      'play' { $session.TryPlayAsync() }
      'pause' { $session.TryPauseAsync() }
      'toggle' { $session.TryTogglePlayPauseAsync() }
    }
    $accepted = [bool](Wait-WinRt $operation ([bool]))
    if ($accepted) {
      for ($attempt = 0; $attempt -lt 12; $attempt++) {
        Start-Sleep -Milliseconds 150
        $observed = $session.GetPlaybackInfo().PlaybackStatus.ToString()
        if (($Action -eq 'play' -and $observed -eq 'Playing') -or
            ($Action -eq 'pause' -and $observed -eq 'Paused') -or
            ($Action -eq 'toggle' -and $observed -ne $before)) { break }
      }
    }
  }
  $status = $session.GetPlaybackInfo().PlaybackStatus.ToString()
  $verified = switch ($Action) {
    'play' { $accepted -and $status -eq 'Playing' }
    'pause' { $accepted -and $status -eq 'Paused' }
    'toggle' { $accepted -and $status -ne $before }
    default { $true }
  }
  $title = ''
  $artist = ''
  try {
    $properties = Wait-WinRt ($session.TryGetMediaPropertiesAsync()) $propertiesType
    if ($null -ne $properties) { $title = [string]$properties.Title; $artist = [string]$properties.Artist }
  } catch { <# Some sessions expose playback state without media metadata. #> }
  [pscustomobject]@{
    ok = [bool]$verified
    available = $true
    application = [string]$session.SourceAppUserModelId
    title = $title
    artist = $artist
    status = $status
    accepted = [bool]$accepted
    message = if ($verified) { 'Windows media session state verified.' } else { 'The media session did not reach the requested state.' }
  } | ConvertTo-Json -Compress
} catch {
  [pscustomobject]@{ ok = $false; available = $false; message = "Windows media session request failed: $($_.Exception.GetBaseException().Message)" } | ConvertTo-Json -Compress
}
