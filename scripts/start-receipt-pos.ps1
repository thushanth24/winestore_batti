[CmdletBinding()]
param (
  [Parameter(Mandatory = $true)]
  [uri]$PosUrl,

  [string]$PrinterName
)

if (-not $PosUrl.IsAbsoluteUri -or ($PosUrl.Scheme -ne 'https' -and -not ($PosUrl.Scheme -eq 'http' -and $PosUrl.IsLoopback)) -or $PosUrl.UserInfo) {
  throw 'Enter the HTTPS address of the WineStore POS, or its local development address.'
}

$node = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue
if (-not $node) {
  throw 'Install Node.js on this register to run the Epson print bridge.'
}

Add-Type -AssemblyName System.Drawing
$installedPrinters = [System.Drawing.Printing.PrinterSettings]::InstalledPrinters
if ($PrinterName) {
  if ($installedPrinters -notcontains $PrinterName) {
    throw "Windows does not have a printer queue named '$PrinterName'."
  }
} else {
  # The shop's M325A is the original TM-T82. Exclude later TM-T82 variants.
  $epsonPrinters = @($installedPrinters | Where-Object { $_ -match '\bTM[\s-]*T82\b(?![\s-]*(?:I{1,3}L?|IVL?|X)\b)' })
  if ($epsonPrinters.Count -eq 0) {
    throw 'Install the Epson TM-T82 (M325A) in Windows, or enter its Windows queue name using -PrinterName.'
  }
  if ($epsonPrinters.Count -gt 1) {
    throw ('Select one Epson queue with -PrinterName. Detected queues: ' + ($epsonPrinters -join ', '))
  }
  $PrinterName = $epsonPrinters[0]
}

$browser = $null
$browserPaths = @(
  (Join-Path ${env:ProgramFiles(x86)} 'Microsoft\Edge\Application\msedge.exe'),
  (Join-Path $env:ProgramFiles 'Microsoft\Edge\Application\msedge.exe'),
  (Join-Path $env:ProgramFiles 'Google\Chrome\Application\chrome.exe'),
  (Join-Path ${env:ProgramFiles(x86)} 'Google\Chrome\Application\chrome.exe'),
  (Join-Path $env:LOCALAPPDATA 'Google\Chrome\Application\chrome.exe')
)
foreach ($path in $browserPaths) {
  if (Test-Path -LiteralPath $path -PathType Leaf) {
    $browser = $path
    break
  }
}
if (-not $browser) {
  throw 'Microsoft Edge or Google Chrome is required to open the receipt register.'
}

# Keep the register session and local network permission in its own browser profile.
$browserName = [System.IO.Path]::GetFileNameWithoutExtension($browser)
$receiptProfile = Join-Path $env:LOCALAPPDATA "WineStore\ReceiptPOS\$browserName"
$launchArguments = @(
  ('--user-data-dir="{0}"' -f $receiptProfile),
  '--no-first-run',
  ('--app="{0}"' -f $PosUrl.AbsoluteUri)
)
Start-Process -FilePath $browser -ArgumentList $launchArguments -WindowStyle Normal
& $node.Source (Join-Path $PSScriptRoot 'receipt-print-bridge.cjs') $PosUrl.AbsoluteUri $PrinterName
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
