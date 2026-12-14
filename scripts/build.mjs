import { copyFile, mkdir } from "node:fs/promises";
import { join } from "node:path";

await mkdir("dist", { recursive: true });
for (const file of ["index.html", "styles.css", "app.js", "snow.js", "favicon.svg", "supabase-config.js"]) {
  await copyFile(file, join("dist", file));
}
console.log("Sitio generado en dist.");
