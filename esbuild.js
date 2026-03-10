const esbuild = require("esbuild");
const watch = process.argv.includes("--watch");

const ctx = esbuild.context({
  entryPoints: ["src/extension.ts"],
  bundle: true,
  outfile: "dist/extension.js",
  external: ["vscode"],
  format: "cjs",
  platform: "node",
  sourcemap: true,
  minify: !watch,
});

ctx.then(async (c) => {
  if (watch) {
    await c.watch();
    console.log("Watching for changes...");
  } else {
    await c.rebuild();
    await c.dispose();
    console.log("Build complete.");
  }
}).catch((err) => {
  console.error(err);
  process.exit(1);
});
