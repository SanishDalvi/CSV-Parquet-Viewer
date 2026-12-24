const esbuild = require('esbuild');
const fs = require('fs');
const path = require('path');

const production = process.argv.includes('--production');
const watch = process.argv.includes('--watch');

const copyWebviewStylesPlugin = {
  name: 'copy-webview-styles',
  setup(build) {
    build.onEnd(() => {
      const destDir = path.join(__dirname, 'dist', 'webview');
      fs.mkdirSync(destDir, { recursive: true });
      fs.copyFileSync(
        path.join(__dirname, 'src', 'webview', 'styles.css'),
        path.join(destDir, 'styles.css'),
      );
    });
  },
};

async function main() {
  const extCtx = await esbuild.context({
    entryPoints: ['src/extension.ts'],
    bundle: true,
    format: 'cjs',
    minify: production,
    sourcemap: !production,
    sourcesContent: false,
    platform: 'node',
    outfile: 'dist/extension.js',
    external: ['vscode'],
    logLevel: 'info',
  });

  const webCtx = await esbuild.context({
    entryPoints: ['src/webview/main.ts'],
    bundle: true,
    format: 'iife',
    minify: production,
    sourcemap: !production,
    sourcesContent: false,
    platform: 'browser',
    outfile: 'dist/webview/main.js',
    plugins: [copyWebviewStylesPlugin],
    logLevel: 'info',
  });

  if (watch) {
    await Promise.all([extCtx.watch(), webCtx.watch()]);
    console.log('Watching extension host and webview...');
  } else {
    await Promise.all([extCtx.rebuild(), webCtx.rebuild()]);
    await Promise.all([extCtx.dispose(), webCtx.dispose()]);
    console.log(production ? 'Production build complete.' : 'Development build complete.');
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

