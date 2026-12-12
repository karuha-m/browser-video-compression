// Lab services: static page (1083), throttled TCP link to tusd (1081 -> 1080), link control (1082), tusd hook receiver (1090).
import net from 'node:net';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const PUBLIC = new URL('./public/', import.meta.url).pathname;
const TUSD_PORT = Number(process.env.TUSD_PORT ?? 1080);
const link = { bps: 10e6 / 8, down: false, fromClient: 0, forwarded: 0, sockets: new Set(), cuts: [] };
let nextFree = 0;
const finished = [];

net.createServer((client) => {
  if (link.down) { client.destroy(); return; }
  const upstream = net.connect(TUSD_PORT, '127.0.0.1');
  link.sockets.add(client); link.sockets.add(upstream);
  const drop = () => { client.destroy(); upstream.destroy(); link.sockets.delete(client); link.sockets.delete(upstream); };
  client.on('data', (chunk) => {
    link.fromClient += chunk.length;
    client.pause();
    const now = Date.now();
    const start = Math.max(now, nextFree);
    nextFree = start + (chunk.length / link.bps) * 1000;
    setTimeout(() => {
      if (upstream.destroyed) return;
      upstream.write(chunk);
      link.forwarded += chunk.length;
      if (!client.destroyed) client.resume();
    }, nextFree - now);
  });
  upstream.on('data', (chunk) => client.write(chunk)); // downstream is not throttled (tus responses are tiny)
  client.on('error', drop); upstream.on('error', drop);
  client.on('close', drop); upstream.on('close', drop);
}).listen(1081, '127.0.0.1');

http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/reset') {
    link.bps = Number(u.searchParams.get('mbps') ?? 10) * 1e6 / 8;
    link.fromClient = 0; link.forwarded = 0; link.cuts = []; finished.length = 0; nextFree = 0;
  } else if (u.pathname === '/cut') {
    const ms = Number(u.searchParams.get('ms') ?? 8000);
    link.down = true;
    link.cuts.push({ t: Date.now(), ms, fromClient: link.fromClient });
    for (const s of link.sockets) s.destroy();
    link.sockets.clear();
    setTimeout(() => { link.down = false; }, ms);
  }
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify({ mbps: link.bps * 8 / 1e6, down: link.down, fromClient: link.fromClient, forwarded: link.forwarded, cuts: link.cuts, finished }));
}).listen(1082, '127.0.0.1');

http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    try {
      const hook = JSON.parse(body);
      if (hook.Type === 'post-finish') {
        const up = hook.Event.Upload;
        finished.push({ t: Date.now(), id: up.ID, size: up.Size, path: up.Storage?.Path, name: up.MetaData?.filename });
      }
    } catch {}
    res.setHeader('content-type', 'application/json');
    res.end('{}');
  });
}).listen(1090, '127.0.0.1');

http.createServer((req, res) => {
  const pn = new URL(req.url, 'http://x').pathname;
  const p = path.join(PUBLIC, pn === '/' ? 'index.html' : pn);
  if (!p.startsWith(PUBLIC) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { res.statusCode = 404; return res.end(); }
  res.setHeader('content-type', p.endsWith('.js') ? 'text/javascript' : 'text/html');
  fs.createReadStream(p).pipe(res);
}).listen(1083, '127.0.0.1');
console.log('lab up');
