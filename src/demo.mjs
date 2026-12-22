import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { pcmWav, toneSamples } from "./wav.mjs";

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../fixtures/demo",
);

const types = {
  ".html": "text/html; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".css": "text/css; charset=utf-8",
};

function wavFixtures() {
  const tone = pcmWav({ samples: toneSamples() });
  const silence = pcmWav({ samples: new Array(3200).fill(0) });
  const dc = pcmWav({ samples: new Array(3200).fill(4000) });
  const wide = pcmWav({ samples: toneSamples({ frames: 8000 }) });
  return {
    "/wav/tone.wav": tone,
    "/wav/silence.wav": silence,
    "/wav/dc.wav": dc,
    "/wav/long.wav": wide,
  };
}

export function startDemo() {
  const clips = wavFixtures();
  const server = createServer(async (request, response) => {
    const url = new URL(request.url || "/", "http://127.0.0.1");
    if (url.pathname === "/wav/redirect.wav") {
      response.writeHead(302, { Location: "/wav/tone.wav" });
      response.end();
      return;
    }
    if (url.pathname === "/wav/slow.wav") {
      setTimeout(() => {
        response.writeHead(200, { "Content-Type": "audio/wav" });
        response.end(clips["/wav/tone.wav"]);
      }, 400);
      return;
    }
    if (clips[url.pathname]) {
      response.writeHead(200, { "Content-Type": "audio/wav" });
      response.end(clips[url.pathname]);
      return;
    }
    const name = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
    const file = path.resolve(root, name);
    if (!file.startsWith(root) || name.includes("..")) {
      response.writeHead(404);
      response.end("not found");
      return;
    }
    try {
      const body = await readFile(file);
      response.writeHead(200, {
        "Content-Type": types[path.extname(file)] || "application/octet-stream",
      });
      response.end(body);
    } catch {
      response.writeHead(404);
      response.end("not found");
    }
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      resolve({
        baseUrl: `http://127.0.0.1:${port}`,
        close: () =>
          new Promise((done) => {
            if (typeof server.closeAllConnections === "function") {
              server.closeAllConnections();
            }
            server.close(() => done());
          }),
      });
    });
  });
}
