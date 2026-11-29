# Build-time only. The packaged GUI helper runs on the Windows .NET Framework.
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path -LiteralPath $csc -PathType Leaf)) { throw 'The Windows x64 .NET Framework compiler could not be found.' }
$target = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\bin\win32-x64'))
[void][IO.Directory]::CreateDirectory($target)
$exe = Join-Path $target 'CaptureWindow.exe'
& $csc /nologo /platform:x64 /target:winexe /optimize+ /debug- /warn:4 /warnaserror+ /codepage:65001 /utf8output /reference:System.dll /reference:System.Drawing.dll /reference:System.Windows.Forms.dll /reference:System.Web.Extensions.dll "/out:$exe" (Join-Path $PSScriptRoot 'CaptureWindow.cs') (Join-Path $PSScriptRoot 'Raster.cs')
if ($LASTEXITCODE -ne 0) { throw "CaptureWindow compile failed ($LASTEXITCODE)" }
Get-Item -LiteralPath $exe | Select-Object FullName,Length
