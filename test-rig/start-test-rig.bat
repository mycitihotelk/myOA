@echo off
setlocal
cd /d "%~dp0\.."
if "%TEST_RIG_SEED_PASSWORD%"=="" set "TEST_RIG_SEED_PASSWORD=TestRig-Local-Only"
if "%TEST_RIG_PORT%"=="" set "TEST_RIG_PORT=8788"
if "%TEST_RIG_HOST%"=="" set "TEST_RIG_HOST=0.0.0.0"
where node >nul 2>&1
if errorlevel 1 (
  echo Node.js 22 or newer is required. Run test-rig\Install-MyOA-Test-Rig.bat or install from https://nodejs.org/
  pause
  exit /b 1
)
echo Starting MyOA multi-user test rig on port %TEST_RIG_PORT%
node "%~dp0launch.mjs" %*
set "RIG_EXIT=%ERRORLEVEL%"
if not "%RIG_EXIT%"=="0" (
  echo Test rig exited with code %RIG_EXIT%
  pause
)
endlocal
exit /b %RIG_EXIT%
