$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent $PSScriptRoot

function Test-PortListening {
  param(
    [Parameter(Mandatory = $true)]
    [int]$Port
  )

  $matches = netstat -ano -p tcp | Select-String ":$Port .*LISTENING"
  return ($null -ne $matches)
}

Write-Output "[online:test] cleaning ports 3000 and 5173..."
& powershell -NoProfile -ExecutionPolicy Bypass -File "$PSScriptRoot/kill-ports.ps1" 3000 5173

Write-Output "[online:test] starting server:dev in background..."
$serverProcess = Start-Process -FilePath "cmd.exe" -ArgumentList "/c","npm run server:dev" -WorkingDirectory $repoRoot -PassThru

try {
  Start-Sleep -Seconds 2
  if (-not (Test-PortListening -Port 3000)) {
    throw "server:dev did not bind to port 3000."
  }

  Write-Output "[online:test] server is ready, starting dev:online..."
  & cmd.exe /c "npm run dev:online"
} finally {
  if ($serverProcess -and -not $serverProcess.HasExited) {
    Write-Output "[online:test] stopping background server..."
    & taskkill /PID $serverProcess.Id /T /F | Out-Null
  }
}
