import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

const portText = process.env.PORT ?? "4173";
const port = Number(portText);
if (!/^\d+$/.test(portText) || !Number.isInteger(port) || port < 0 || port > 65535) {
  throw new Error("PORT debe ser un número entre 0 y 65535.");
}

const files = new Map([
  ["/", ["index.html", "text/html; charset=utf-8"]],
  ["/index.html", ["index.html", "text/html; charset=utf-8"]],
  ["/styles.css", ["styles.css", "text/css; charset=utf-8"]],
  ["/app.js", ["app.js", "text/javascript; charset=utf-8"]],
  ["/snow.js", ["snow.js", "text/javascript; charset=utf-8"]],
  ["/supabase-config.js", ["supabase-config.js", "text/javascript; charset=utf-8"]],
  ["/favicon.svg", ["favicon.svg", "image/svg+xml"]],
]);

const server = createServer(async (request, response) => {
  const file = files.get(request.url?.split("?")[0]);
  if ((request.method !== "GET" && request.method !== "HEAD") || !file) {
    response.writeHead(404);
    response.end("No encontrado");
    return;
  }
  try {
    const body = await readFile(join("dist", file[0]));
    response.writeHead(200, { "Content-Type": file[1], "Cache-Control": "no-store" });
    response.end(request.method === "HEAD" ? undefined : body);
  } catch (error) {
    console.error("No se pudo leer el archivo:", error);
    response.writeHead(500);
    response.end("No se pudo cargar el archivo");
  }
});

server.listen(port, "127.0.0.1", () => {
  console.log(`Abre http://127.0.0.1:${server.address().port}`);
});
