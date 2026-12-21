$ErrorActionPreference = 'Stop'
$exe = $env:YLW_VOICE_EXECUTABLE
$model = $env:YLW_VOICE_MODEL
if (-not (Test-Path -LiteralPath $exe -PathType Leaf) -or -not (Test-Path -LiteralPath $model -PathType Leaf)) { throw 'Whisper executable or model is not configured.' }
Add-Type -AssemblyName System.Speech
$folder = Join-Path $env:TEMP ('ylw-whisper-sapi-' + $PID)
New-Item -ItemType Directory -Force -Path $folder | Out-Null
$wav = Join-Path $folder 'sapi.wav'
$prefix = Join-Path $folder 'transcript'
try {
  $synth = [System.Speech.Synthesis.SpeechSynthesizer]::new()
  $voice = $synth.GetInstalledVoices() | Where-Object { $_.VoiceInfo.Culture.Name -eq 'en-US' } | Select-Object -First 1
  if (-not $voice) { throw 'No installed en-US Windows speech synthesis voice is available.' }
  $synth.SelectVoice($voice.VoiceInfo.Name)
  $synth.SetOutputToWaveFile($wav)
  $synth.Speak('Open calculator')
  $synth.Dispose()
  $previousErrorPreference = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  & $exe -m $model -f $wav -t 2 -l en -nt -otxt -of $prefix 2>$null | Out-Null
  $exitCode = $LASTEXITCODE
  $ErrorActionPreference = $previousErrorPreference
  if ($exitCode -ne 0) { throw "Whisper CLI exited with code $exitCode." }
  $transcript = [System.IO.File]::ReadAllText($prefix + '.txt').Trim()
  if ($transcript -notmatch 'calculator') { throw "Unexpected English transcript: $transcript" }
  Write-Output "Whisper English SAPI-to-text regression: passed ($transcript)"
} finally {
  Remove-Item -LiteralPath $folder -Recurse -Force -ErrorAction SilentlyContinue
}
