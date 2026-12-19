import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const home = join(dirname(fileURLToPath(import.meta.url)), "..");
const port = 20_000 + Math.floor(Math.random() * 20_000);
let server;

before(async () => {
  const state = mkdtempSync(join(tmpdir(), "capisce-server-"));
  server = spawn(process.execPath, [join(home, "src/server.mjs"), state], {
    env: { ...process.env, PORT: String(port) },
    stdio: ["ignore", "pipe", "inherit"],
  });
  await new Promise((resolve) => server.stdout.once("data", resolve));
});

after(() => server.kill());

function send(method, path, headers = {}, body = undefined) {
  return new Promise((resolve, reject) => {
    const outgoing = request({ host: "127.0.0.1", port, method, path, headers }, (response) => {
      let text = "";
      response.on("data", (chunk) => (text += chunk));
      response.on("end", () => resolve({ status: response.statusCode, text }));
    });
    outgoing.on("error", reject);
    outgoing.end(body);
  });
}

const NOTE = JSON.stringify({ text: "a note" });

test("an agent or curl on this machine can read and write", async () => {
  const created = await send("POST", "/api/notes", { host: `localhost:${port}` }, NOTE);
  assert.equal(created.status, 201);
  const listed = await send("GET", "/api/notes", { host: `127.0.0.1:${port}` });
  assert.equal(listed.status, 200);
  assert.match(listed.text, /a note/);
});

test("the page itself can write", async () => {
  const headers = { host: `localhost:${port}`, origin: `http://localhost:${port}`, "sec-fetch-site": "same-origin" };
  assert.equal((await send("POST", "/api/notes", headers, NOTE)).status, 201);
});

test("another site cannot write, even with a body that needs no preflight", async () => {
  const headers = {
    host: `localhost:${port}`,
    origin: "https://attacker.example",
    "sec-fetch-site": "cross-site",
    "content-type": "text/plain",
  };
  assert.equal((await send("POST", "/api/notes", headers, NOTE)).status, 403);
  assert.equal((await send("POST", "/api/comments/x/replies", headers, "{}")).status, 403);
  assert.equal((await send("POST", "/api/notes", { host: `localhost:${port}`, origin: "null" }, NOTE)).status, 403);
});

test("a page that rebinds its domain to this machine cannot read", async () => {
  const listed = await send("GET", "/api/notes", { host: `attacker.example:${port}` });
  assert.equal(listed.status, 403);
  assert.doesNotMatch(listed.text, /a note/);
});
