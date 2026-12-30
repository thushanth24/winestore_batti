[CmdletBinding()]
param (
  [Parameter(Mandatory = $true)]
  [uri]$PosUrl
)

if (-not $PosUrl.IsAbsoluteUri -or ($PosUrl.Scheme -ne 'https' -and -not ($PosUrl.Scheme -eq 'http' -and $PosUrl.IsLoopback)) -or $PosUrl.UserInfo) {
  throw 'Enter the HTTPS address of the WineStore POS, or its local development address.'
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

# Keep silent printing and saved printer settings in a dedicated register profile.
$browserName = [System.IO.Path]::GetFileNameWithoutExtension($browser)
$receiptProfile = Join-Path $env:LOCALAPPDATA "WineStore\ReceiptPOS\$browserName"
$launchArguments = @(
  ('--user-data-dir="{0}"' -f $receiptProfile),
  '--kiosk-printing',
  '--no-first-run',
  ('--app="{0}"' -f $PosUrl.AbsoluteUri)
)
Start-Process -FilePath $browser -ArgumentList $launchArguments -WindowStyle Normal
