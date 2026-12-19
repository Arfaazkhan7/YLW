$ErrorActionPreference = 'Stop'

# The helper is deliberately compiled during Windows builds instead of stored
# in Git: the self-contained .NET runtime is roughly 154 MB. electron-builder
# then copies the resulting single executable into resources/native.
$dotnet = Join-Path $env:ProgramFiles 'dotnet\dotnet.exe'
if (-not (Test-Path -LiteralPath $dotnet)) {
  throw 'The .NET 8 SDK is required to build the YLW native UI Automation helper. Install Microsoft .NET SDK 8.x and rerun the build.'
}

$project = Join-Path $PSScriptRoot '..\native\YlwUiAutomation\YlwUiAutomation.csproj'
$output = Join-Path $PSScriptRoot '..\native\YlwUiAutomation\publish'
& $dotnet publish $project -c Release -o $output --nologo
if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath (Join-Path $output 'YlwUiAutomation.exe'))) {
  throw 'Native UI Automation helper publish failed.'
}
