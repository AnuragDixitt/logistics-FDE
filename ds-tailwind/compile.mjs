// Compile ds-tailwind/input.css -> ds-tailwind/ds-styles.css using the repo's
// own Tailwind v4 toolchain (@tailwindcss/postcss + postcss). The output is the
// design-system stylesheet (cfg.cssEntry). Re-run before every package-build so
// utility classes used by newly authored previews are included.
import postcss from "postcss";
import tailwindcss from "@tailwindcss/postcss";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const dir = dirname(fileURLToPath(import.meta.url));
const inputPath = join(dir, "input.css");
const outPath = join(dir, "ds-styles.css");

const css = readFileSync(inputPath, "utf8");
const result = await postcss([tailwindcss()]).process(css, {
  from: inputPath,
  to: outPath,
});
writeFileSync(outPath, result.css);
console.error(`ds-tailwind: wrote ds-styles.css (${(result.css.length / 1024).toFixed(0)} KB)`);
