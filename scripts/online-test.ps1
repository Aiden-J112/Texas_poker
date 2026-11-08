$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent $PSScriptRoot

Write-Output "[online:test] cleaning ports 3000 and 5173..."
& powershell -NoProfile -ExecutionPolicy Bypass -File "$PSScriptRoot/kill-ports.ps1" 3000 5173

$node = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
$serverOutput = [IO.Path]::GetTempFileName()
$serverErrors = [IO.Path]::GetTempFileName()
$serverProcess = $null

try {
  Write-Output "[online:test] starting development server in background..."
  # Run the server entry point in one Node process so cleanup owns the listener.
  $serverProcess = Start-Process -FilePath $node -ArgumentList '--import', 'tsx', 'server/index.ts' `
    -WorkingDirectory $repoRoot -WindowStyle Hidden -PassThru `
    -RedirectStandardOutput $serverOutput -RedirectStandardError $serverErrors

  $timer = [Diagnostics.Stopwatch]::StartNew()
  $ready = $false
  while (-not $serverProcess.HasExited -and $timer.Elapsed.TotalSeconds -lt 20) {
    if (Select-String -LiteralPath $serverOutput -Pattern '^Server listening on http://localhost:3000$' -Quiet) {
      $ready = $true
      break
    }
    Start-Sleep -Milliseconds 200
  }
  if ($serverProcess.HasExited) {
    throw "Development server exited before it was ready."
  }
  if (-not $ready) {
    throw "Development server did not confirm it was listening on port 3000 within 20 seconds."
  }

  Write-Output "[online:test] server is ready, starting dev:online..."
  & cmd.exe /c "npm run dev:online"
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} catch {
  Get-Content -LiteralPath $serverOutput, $serverErrors | Write-Host
  throw
} finally {
  if ($serverProcess -and -not $serverProcess.HasExited) {
    Write-Output "[online:test] stopping background server..."
    $serverProcess.Kill()
    $serverProcess.WaitForExit()
  }
  Remove-Item -LiteralPath $serverOutput, $serverErrors -ErrorAction SilentlyContinue
}
