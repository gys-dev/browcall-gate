const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const rootDir = path.resolve(__dirname, '../../..');
const distCliDir = path.join(rootDir, 'dist/apps/interface-cli');
const resourcesOutDir = path.join(rootDir, 'dist/apps/desktop-app-resources/interface-cli');

function runNodeTool(binName, args) {
  const binPath = path.join(rootDir, 'node_modules/.bin', binName);
  execFileSync(binPath, args, { cwd: rootDir, stdio: 'inherit' });
}

function buildBackendAndDesktop() {
  console.log('🔨 Building self-contained backend services (esbuild)...');
  const apps = [
    {
      name: 'gpt-auto-api',
      entry: 'apps/gpt-auto-api/src/main.ts',
      out: 'dist/apps/gpt-auto-api/main.js',
    },
    {
      name: 'mcp-gateway',
      entry: 'apps/mcp-gateway/src/main.ts',
      out: 'dist/apps/mcp-gateway/main.js',
    },
    {
      name: 'local-mcp-bridge',
      entry: 'apps/local-mcp-bridge/src/main.ts',
      out: 'dist/apps/local-mcp-bridge/main.js',
    },
    {
      name: 'interface-cli',
      entry: 'apps/interface-cli/src/main.ts',
      out: 'dist/apps/interface-cli/main.js',
      banner: '#!/usr/bin/env node',
    },
  ];

  for (const app of apps) {
    const args = [
      app.entry,
      '--bundle',
      '--platform=node',
      '--format=cjs',
      `--outfile=${app.out}`,
    ];
    if (app.banner) {
      args.push(`--banner:js=${app.banner}`);
    }
    runNodeTool('esbuild', args);
  }

  console.log('📦 Preparing interface-cli dist...');
  execFileSync(process.execPath, [path.join(rootDir, 'scripts/prepare-cli-dist.js')], {
    cwd: rootDir,
    stdio: 'inherit',
  });

  console.log('🖥️  Building desktop-app (renderer + main + preload)...');
  const distDesktopDir = path.join(rootDir, 'dist/apps/desktop-app');
  if (fs.existsSync(distDesktopDir)) {
    fs.rmSync(distDesktopDir, { recursive: true, force: true });
  }
  runNodeTool('vite', ['build', '--config', 'apps/desktop-app/vite.renderer.config.mts']);
  runNodeTool('esbuild', [
    'apps/desktop-app/src/main/index.ts',
    '--bundle',
    '--platform=node',
    '--format=cjs',
    '--external:electron',
    '--outfile=dist/apps/desktop-app/main.js',
  ]);
  runNodeTool('esbuild', [
    'apps/desktop-app/src/preload/index.ts',
    '--bundle',
    '--platform=node',
    '--format=cjs',
    '--external:electron',
    '--outfile=dist/apps/desktop-app/preload.js',
  ]);

  const appPkg = JSON.parse(
    fs.readFileSync(path.join(rootDir, 'apps/desktop-app/package.json'), 'utf8')
  );
  fs.writeFileSync(
    path.join(rootDir, 'dist/apps/desktop-app/package.json'),
    JSON.stringify(
      {
        name: 'browcall-desktop',
        productName: 'Browcall Desktop',
        version: appPkg.version || '1.0.0',
        description: appPkg.description || 'Browcall Desktop Control Center',
        author: 'Browcall <dev@browcall.local>',
        license: 'MIT',
        main: 'main.js',
      },
      null,
      2
    ),
    'utf8'
  );
}

function copyStandaloneResources() {
  if (fs.existsSync(resourcesOutDir)) {
    fs.rmSync(resourcesOutDir, { recursive: true, force: true });
  }
  fs.mkdirSync(resourcesOutDir, { recursive: true });
  fs.cpSync(distCliDir, resourcesOutDir, { recursive: true });

  console.log(`✅ Standalone desktop resources ready at ${resourcesOutDir}`);
}

buildBackendAndDesktop();
copyStandaloneResources();
