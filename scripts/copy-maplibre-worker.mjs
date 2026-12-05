// Copia o worker do MapLibre para /public (o bundler não resolve o worker sozinho).
import fs from "node:fs";
fs.mkdirSync("public/maplibre", { recursive: true });
fs.copyFileSync("node_modules/maplibre-gl/dist/maplibre-gl-worker.mjs", "public/maplibre/maplibre-gl-worker.mjs");
