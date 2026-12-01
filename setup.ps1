# One-time setup: Python venv + hand model + viewer packages.
# Run from the project root:  powershell -ExecutionPolicy Bypass -File setup.ps1
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

Write-Host '> Python environment (.venv, Python 3.13)' -ForegroundColor Cyan
if (-not (Test-Path .venv)) { py -3.13 -m venv .venv }
.\.venv\Scripts\python -m pip install --upgrade pip -q
.\.venv\Scripts\python -m pip install -r vision\requirements.txt -q

$model = 'vision\models\hand_landmarker.task'
if (-not (Test-Path $model)) {
  Write-Host '> Downloading MediaPipe hand model' -ForegroundColor Cyan
  New-Item -ItemType Directory -Force vision\models | Out-Null
  Invoke-WebRequest -Uri 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/latest/hand_landmarker.task' -OutFile $model
}

Write-Host '> Viewer packages (npm)' -ForegroundColor Cyan
Push-Location viewer
npm install
Pop-Location

Write-Host 'Done. Start everything with:  .\start.ps1' -ForegroundColor Green
