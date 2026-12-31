@echo off
setlocal
cd /d "%~dp0\.."
if "%TEST_RIG_SEED_PASSWORD%"=="" set "TEST_RIG_SEED_PASSWORD=TestRig-Local-Only"
if "%TEST_RIG_PORT%"=="" set "TEST_RIG_PORT=8788"
if "%TEST_RIG_HOST%"=="" set "TEST_RIG_HOST=0.0.0.0"
echo Starting MyOA multi-user test rig on port %TEST_RIG_PORT%
npm run test-rig
endlocal
