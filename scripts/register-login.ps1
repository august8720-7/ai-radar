# Current user only. No elevation, platform credentials, task scheduler or browser launch.
[CmdletBinding()]
param([switch]$Apply)
$ErrorActionPreference='Stop'
$base = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$exe = (Resolve-Path -LiteralPath (Join-Path $base '.venv\Scripts\pythonw.exe')).Path
$launcher = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot 'open-finance.py')).Path
$command = '"{0}" -B -X utf8 "{1}" --no-browser' -f $exe,$launcher
if($command.Length -gt 260){throw 'The application path is too long for Run.'}
$key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$name = 'FinanceRadar'
$previous = (Get-Item -LiteralPath $key).GetValue($name,$null)
if($previous -and $previous -cne $command){throw 'Another startup entry already uses this name. No changes made.'}
if($Apply -and -not $previous){
    New-ItemProperty -LiteralPath $key -Name $name -Value $command -PropertyType String -ErrorAction Stop | Out-Null
}
[PSCustomObject]@{Name=$name;Enabled=((Get-Item -LiteralPath $key).GetValue($name,$null) -ceq $command);Command=$command}
