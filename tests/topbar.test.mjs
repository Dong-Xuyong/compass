import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

var dir = dirname(fileURLToPath(import.meta.url));
var html = readFileSync(join(dir, "../index.html"), "utf8");
var css = readFileSync(join(dir, "../styles.css"), "utf8");

assert.doesNotMatch(html, /hub-back/);
assert.doesNotMatch(html, /← Hub/);
assert.match(
  html,
  /<h1 class="topbar-title">\s*<a href="\/" aria-label="Back to Hub" title="Back to Hub">Compass<\/a>\s*<\/h1>/
);

assert.doesNotMatch(css, /\.hub-back/);
assert.match(css, /\.topbar-title a\s*\{[^}]*text-decoration:\s*none/s);
assert.match(css, /\.topbar-title a\s*\{[^}]*color:\s*inherit/s);

console.log("topbar tests passed");
