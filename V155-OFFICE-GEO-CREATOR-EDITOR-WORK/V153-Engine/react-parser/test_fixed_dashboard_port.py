from pathlib import Path

source = Path(__file__).with_name('server.py').read_text(encoding='utf-8')
assert "PORT = int(os.environ.get('PORT', '10000' if DEPLOY_MODE else '62529'))" in source
assert "active_port}/index.html?v=337" in source
assert 'will not silently switch ports' in source
bat = Path(__file__).with_name('RUN-LOCAL-WINDOWS.bat').read_text(encoding='utf-8')
assert 'set "PORT=62529"' in bat
assert 'set "HOST=127.0.0.1"' in bat
print('PASS: local Dashboard fixed port 62529, loopback bind, stable v337 URL, conflict is explicit.')
