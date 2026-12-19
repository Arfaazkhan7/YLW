$ErrorActionPreference = 'Stop'

# The helper is compiled during Windows builds instead of stored in Git.
# WPF UI Automation imports PresentationNative_cor3.dll. Keep the official
# self-contained runtime files adjacent to the executable; a single-file
# bundle intermittently failed to load that native dependency on this PC.
$dotnet = Join-Path $env:ProgramFiles 'dotnet\dotnet.exe'
if (-not (Test-Path -LiteralPath $dotnet)) {
  throw 'The .NET 8 SDK is required to build the YLW native UI Automation helper. Install Microsoft .NET SDK 8.x and rerun the build.'
}

$project = Join-Path $PSScriptRoot '..\native\YlwUiAutomation\YlwUiAutomation.csproj'
$output = Join-Path $PSScriptRoot '..\native\YlwUiAutomation\publish'
& $dotnet publish $project -c Release -o $output --nologo
if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath (Join-Path $output 'YlwUiAutomation.exe')) -or -not (Test-Path -LiteralPath (Join-Path $output 'PresentationNative_cor3.dll'))) {
  throw 'Native UI Automation helper publish failed.'
}
