# Launch the whole demo:
#   * the vision server (new window)
#   * Rhino 8 + Grasshopper with grasshopper/generative_design.ghx (new window),
#     which rebuilds every opening drawn in the viewer, live
#   * the 3D viewer (this window)
# Usage:  .\start.ps1                 (camera 0, with Rhino)
#         .\start.ps1 -Camera 1
#         .\start.ps1 -NoRhino        (web only)
param([int]$Camera = 0, [switch]$NoRhino)
Set-Location $PSScriptRoot

Start-Process -FilePath '.\.venv\Scripts\python.exe' `
  -ArgumentList '-u', 'vision\hand_server.py', '--camera', $Camera `
  -WorkingDirectory $PSScriptRoot

if (-not $NoRhino) {
  $rhino = 'C:\Program Files\Rhino 8\System\Rhino.exe'
  if (Test-Path $rhino) {
    $script = Join-Path $PSScriptRoot 'grasshopper\open_in_rhino.py'
    if ($script -match ' ') { Write-Host 'Note: Rhino /runscript cannot take a path with spaces - open grasshopper\generative_design.ghx by hand.' }
    Start-Process -FilePath $rhino -ArgumentList '/nosplash', "/runscript=`"_-RunPythonScript $script _Enter`""
  } else {
    Write-Host 'Rhino 8 not found - skipping Grasshopper (use -NoRhino to silence this).'
  }
}

Push-Location viewer
npm run dev
Pop-Location
