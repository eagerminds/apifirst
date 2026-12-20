// Serves the built portal (build/portal/dist) on http://localhost:8080, or on PORT: npm start, after
// npm run build. For trying it out on the machine; in production, any static file server.
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../build/portal/dist');
const port = Number(process.env.PORT ?? 8080);
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.yaml': 'application/yaml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.png': 'image/png',
};

if (!existsSync(path.join(root, 'index.html'))) {
  console.error('There is no portal in build/portal/dist: build it first with npm run build.');
  process.exit(1);
}

createServer((request, response) => {
  let file;
  try {
    file = path.join(root, path.normalize(decodeURIComponent(new URL(request.url ?? '/', 'http://localhost').pathname)));
  } catch {
    response.writeHead(400).end();
    return;
  }
  if (file !== root && !file.startsWith(root + path.sep)) {
    response.writeHead(403).end();
    return;
  }
  if (existsSync(file) && statSync(file).isDirectory()) file = path.join(file, 'index.html');
  if (!existsSync(file)) {
    response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('Not found\n');
    return;
  }
  response.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-cache' });
  createReadStream(file).pipe(response);
}).listen(port, () => console.log(`Portal on http://localhost:${port} (Ctrl+C stops it).`));
