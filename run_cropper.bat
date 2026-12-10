@echo off
cd /d "%~dp0"
echo ========================================
echo Running your Python script...
echo ========================================

set "PYTHON=%~dp0.venv\Scripts\python.exe"
if not exist "%PYTHON%" set "PYTHON=python"
"%PYTHON%" "%~dp0website_screenshot_translator_script.py" %*
set "STATUS=%ERRORLEVEL%"

pause
exit /b %STATUS%