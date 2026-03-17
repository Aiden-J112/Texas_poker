param(
  [Parameter(Mandatory = $true, ValueFromRemainingArguments = $true)]
  [int[]]$Ports
)

$ErrorActionPreference = 'Stop'

function Get-PortFromLocalAddress {
  param(
    [Parameter(Mandatory = $true)]
    [string]$LocalAddress
  )

  $separatorIndex = $LocalAddress.LastIndexOf(':')
  if ($separatorIndex -lt 0) {
    return $null
  }

  $portText = $LocalAddress.Substring($separatorIndex + 1)
  $portValue = 0
  if ([int]::TryParse($portText, [ref]$portValue)) {
    return $portValue
  }

  return $null
}

foreach ($port in $Ports) {
  $portPids = New-Object System.Collections.Generic.HashSet[int]
  $netstatLines = netstat -ano -p tcp

  foreach ($line in $netstatLines) {
    if ($line -notmatch '^\s*TCP\s+') {
      continue
    }

    $parts = $line.Trim() -split '\s+'
    if ($parts.Length -lt 5) {
      continue
    }

    $localAddress = $parts[1]
    $state = $parts[3]
    $pidText = $parts[4]
    if ($state -ne 'LISTENING') {
      continue
    }

    $localPort = Get-PortFromLocalAddress -LocalAddress $localAddress
    if ($localPort -ne $port) {
      continue
    }

    $targetPid = 0
    if ([int]::TryParse($pidText, [ref]$targetPid)) {
      [void]$portPids.Add($targetPid)
    }
  }

  if ($portPids.Count -eq 0) {
    Write-Output "[kill-port] port $port is already free"
    continue
  }

  $killed = 0

  foreach ($targetPid in $portPids) {
    try {
      Stop-Process -Id $targetPid -Force -ErrorAction Stop
      $killed += 1
    } catch {
      Write-Output "[kill-port] failed to kill pid $targetPid on port $port"
    }
  }

  if ($killed -gt 0) {
    Write-Output "[kill-port] cleared port $port, killed $killed process(es)"
  } else {
    Write-Output "[kill-port] found listeners on port $port, but none were killed"
  }
}
