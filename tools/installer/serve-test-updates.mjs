// For a CI machine only: hands out what build-test-updates.mjs made.
//   node tools/installer/serve-test-updates.mjs <folder> <port>
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
const [folder, port] = process.argv.slice(2);
http.createServer((request, response) => {
  const file = path.join(folder, path.normalize(new URL(request.url, "http://localhost").pathname));
  fs.stat(file, (error, info) => {
    if (error || !info.isFile()) { response.writeHead(404).end(); return; }
    response.writeHead(200, { "Content-Length": info.size });
    fs.createReadStream(file).pipe(response);
  });
}).listen(Number(port), "localhost");
