[CmdletBinding()]
param (
  [uri]$PosUrl,

  [string]$PrinterName
)

if (-not $PosUrl) {
  $PosUrl = [uri](Read-Host 'Paste the POS address from the browser address bar')
}
if (-not $PosUrl.IsAbsoluteUri -or ($PosUrl.Scheme -ne 'https' -and -not ($PosUrl.Scheme -eq 'http' -and $PosUrl.IsLoopback)) -or $PosUrl.UserInfo) {
  throw 'Enter the HTTPS address of the WineStore POS, or its local development address.'
}

Add-Type -AssemblyName System.Drawing
$defaultPrinter = [System.Drawing.Printing.PrinterSettings]::new()
if (-not $defaultPrinter.IsValid) {
  throw 'Set the Epson TM-T82 as the Windows default printer in Printers & scanners, then reopen the POS.'
}
$defaultName = $defaultPrinter.PrinterName
if ($PrinterName -and $defaultName -ne $PrinterName) {
  throw "Windows currently defaults to '$defaultName'. Set '$PrinterName' as the default printer, then reopen the POS."
}
if (-not $PrinterName -and $defaultName -notmatch '\bTM[\s-]*T82\b(?![\s-]*(?:I{1,3}L?|IVL?|X)\b)') {
  throw "Windows currently defaults to '$defaultName'. Set the Epson TM-T82 as the default printer. If the Epson queue has a custom name, pass it using -PrinterName."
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

# Start a dedicated browser instance so a running browser cannot absorb the print flags.
$browserName = [System.IO.Path]::GetFileNameWithoutExtension($browser)
$receiptProfile = Join-Path $env:LOCALAPPDATA "WineStore\SilentReceiptPOS\$browserName"
$launchArguments = @(
  ('--user-data-dir="{0}"' -f $receiptProfile),
  '--no-first-run',
  '--kiosk-printing',
  '--use-system-default-printer',
  ('--app="{0}"' -f $PosUrl.AbsoluteUri)
)
Start-Process -FilePath $browser -ArgumentList $launchArguments -WindowStyle Normal -ErrorAction Stop
