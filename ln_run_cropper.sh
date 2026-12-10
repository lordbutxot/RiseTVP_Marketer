#!/bin/bash
cd "$(dirname "$0")"

echo "========================================"
echo "Running your Python script..."
echo "========================================"

if [ -x ".venv/bin/python" ]; then
    PYTHON=".venv/bin/python"
else
    PYTHON="python3"
fi

"$PYTHON" "website_screenshot_translator_script.py" "$@"
status=$?

read -p "Press Enter to exit..."
exit "$status"