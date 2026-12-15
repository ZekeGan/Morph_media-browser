# R-630: installs the built installer silently, starts the installed program, and removes it again. For GitHub's
# throw-away machines: it refuses to run elsewhere, as it would replace a person's own installation.
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true') { throw 'Only for GitHub Actions' }

$version = (Get-Content package.json -Raw | ConvertFrom-Json).version
$setup = ".output/release/morph $version/Morph-Setup-$version.exe"
$folder = Join-Path $env:RUNNER_TEMP 'M orph'
# What the person has recorded must survive all of this.
$kept = Join-Path $env:APPDATA 'morph/kept.txt'
New-Item -ItemType File -Force $kept | Out-Null
# NSIS takes /D last and without quotes, even with spaces.
$install = Start-Process $setup -ArgumentList "/S /D=$folder" -Wait -PassThru
if ($install.ExitCode -ne 0) { throw "The installer ended with $($install.ExitCode)" }
pnpm check:packaged $folder
if ($LASTEXITCODE -ne 0) { throw 'The installed program does not start' }
# Again over itself, as an update does.
$update = Start-Process $setup -ArgumentList "/S /D=$folder" -Wait -PassThru
if ($update.ExitCode -ne 0) { throw "Installing over it ended with $($update.ExitCode)" }

# The uninstaller continues in a copy of itself, so wait for the program to be gone.
Start-Process (Join-Path $folder 'uninstall.exe') -ArgumentList '/S' -Wait
for ($i = 0; $i -lt 60 -and (Test-Path (Join-Path $folder 'Morph.exe')); $i++) { Start-Sleep -Milliseconds 500 }
if (Test-Path (Join-Path $folder 'Morph.exe')) { throw 'The uninstaller left the program' }
if (-not (Test-Path $kept)) { throw 'The data folder was deleted' }
Write-Output 'Installed, started and removed.'
exit 0
