#!/data/data/com.termux/files/usr/bin/bash
set -e
cd "$(dirname "$0")"
export NO_BROWSER=1
export PYTHONUNBUFFERED=1
echo "BDRIS React Parser চালু হচ্ছে..."
python server.py
