const http = require('http');
const net = require('net');
const UPSTREAM_HOST = '100.106.112.44';
const UPSTREAM_PORT = 3400;
const server = http.createServer((req, res) => {
  const headers = { ...req.headers, host: req.headers.host || UPSTREAM_HOST + ':' + UPSTREAM_PORT };
  const upstream = http.request({ hostname: UPSTREAM_HOST, port: UPSTREAM_PORT, method: req.method, path: req.url, headers }, (response) => {
    res.writeHead(response.statusCode || 502, response.statusMessage, response.headers);
    response.pipe(res);
  });
  upstream.on('error', (err) => { if (!res.headersSent) res.writeHead(502, {'content-type':'text/plain'}); res.end('Upstream unavailable: ' + err.message); });
  req.on('aborted', () => upstream.destroy());
  req.pipe(upstream);
});
server.on('upgrade', (req, socket, head) => {
  const upstream = net.connect(UPSTREAM_PORT, UPSTREAM_HOST, () => {
    let raw = 'GET ' + req.url + ' HTTP/' + req.httpVersion + '\r\n';
    for (const [k,v] of Object.entries(req.headers)) raw += k + ': ' + v + '\r\n';
    upstream.write(raw + '\r\n');
    if (head && head.length) upstream.write(head);
    socket.pipe(upstream).pipe(socket);
  });
  upstream.on('error', () => socket.destroy());
  socket.on('error', () => upstream.destroy());
});
server.listen(3400, '127.0.0.1', () => console.log('[Funnel loopback bridge] http://127.0.0.1:3400 -> http://' + UPSTREAM_HOST + ':' + UPSTREAM_PORT));
