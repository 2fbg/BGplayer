# Renders tools/share-image.html to landing/img/share.jpg (1200x630), the picture shown when the site link is shared.
$root = Split-Path $PSScriptRoot -Parent
$html = Join-Path $PSScriptRoot 'share-image.html'
$png  = Join-Path $env:TEMP 'mdx-share.png'
$jpg  = Join-Path $root 'landing\img\share.jpg'
$edge = "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe"
& $edge --headless=new --disable-gpu --hide-scrollbars --force-device-scale-factor=1 --window-size=1200,630 `
  --virtual-time-budget=8000 --allow-file-access-from-files "--screenshot=$png" ([Uri]$html).AbsoluteUri | Out-Null
Start-Sleep -Milliseconds 500
Add-Type -AssemblyName System.Drawing
$img = [System.Drawing.Image]::FromFile($png)
$enc = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' }
$p = New-Object System.Drawing.Imaging.EncoderParameters 1
$p.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter ([System.Drawing.Imaging.Encoder]::Quality), 90L
$img.Save($jpg, $enc, $p); $img.Dispose(); Remove-Item $png
"Saved $jpg"
