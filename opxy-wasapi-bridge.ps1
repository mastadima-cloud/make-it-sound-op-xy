$ErrorActionPreference = "Stop"

if (-not [Environment]::OSVersion.Platform.ToString().StartsWith("Win")) {
    throw "The OP-XY WASAPI bridge is Windows-only."
}

$source = Join-Path $PSScriptRoot "opxy-wasapi-bridge.cs"
if (-not (Test-Path -LiteralPath $source)) {
    throw "Bridge source not found: $source"
}

Add-Type -Path $source
$bridge = $null

try {
    $bridge = New-Object OpxyWasapiBridge 47831
    $endpointId = $bridge.EndpointId
    $match = [regex]::Match($endpointId, "\.\{([0-9a-fA-F-]{36})\}$")
    if (-not $match.Success) {
        throw "Could not identify the active Windows recording endpoint."
    }

    $propertiesPath = "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\MMDevices\Audio\Capture\{" + $match.Groups[1].Value + "}\Properties"
    $productName = Get-ItemPropertyValue -LiteralPath $propertiesPath -Name "{b3f8fa53-0004-438e-9003-51a46e139bfc},6" -ErrorAction SilentlyContinue
    if ($productName -ne "OP-XY") {
        throw "The Windows default recording device is '$productName', not OP-XY. Set the OP-XY Line input as the Windows default recording device and restart this helper."
    }

    $bridge.Run()
}
finally {
    if ($bridge) {
        $bridge.Dispose()
    }
}
