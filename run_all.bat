@echo off
chcp 65001 >nul
cd /d "%~dp0"

set "PYTHON=%~dp0.venv\Scripts\python.exe"
if not exist "%PYTHON%" (
    echo Project Python environment not found. Run the setup instructions first.
    pause
    exit /b 1
)

echo.
echo ====================================
echo   RISE TVP AUTOMATED WORKFLOW
echo ====================================
echo.

"%PYTHON%" "%~dp0ocr_to_excel.py" --auto %*
set "EXIT_CODE=%ERRORLEVEL%"
if not "%EXIT_CODE%"=="0" (
    echo.
    echo Workflow failed with exit code %EXIT_CODE%.
    pause
    exit /b %EXIT_CODE%
)

pause
