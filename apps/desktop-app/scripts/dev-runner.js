const { spawn } = require('child_process');
const path = require('path');
const http = require('http');

const rootDir = path.resolve(__dirname, '../../..');
const viteBin = path.join(rootDir, 'node_modules/.bin/vite');
const esbuildBin = path.join(rootDir, 'node_modules/.bin/esbuild');
const electronBin = path.join(rootDir, 'node_modules/.bin/electron');

function runOnce(cmd, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd: rootDir, stdio: 'inherit' });
    child.on('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${cmd} ${args.join(' ')} exited with code ${code}`));
    });
  });
}

function waitForServer(url, retries = 60) {
  return new Promise((resolve, reject) => {
    let attempts = 0;
    const check = () => {
      attempts += 1;
      const req = http.get(url, (res) => {
        res.resume();
        resolve();
      });
      req.on('error', () => {
        if (attempts >= retries) {
          reject(new Error(`Timed out waiting for ${url}`));
        } else {
          setTimeout(check, 250);
        }
      });
    };
    check();
  });
}

async function start() {
  console.log('[desktop-app] Building main & preload bundles...');
  await runOnce(esbuildBin, [
    'apps/desktop-app/src/main/index.ts',
    '--bundle',
    '--platform=node',
    '--format=cjs',
    '--external:electron',
    '--sourcemap',
    '--outfile=dist/apps/desktop-app/main.js',
  ]);
  await runOnce(esbuildBin, [
    'apps/desktop-app/src/preload/index.ts',
    '--bundle',
    '--platform=node',
    '--format=cjs',
    '--external:electron',
    '--sourcemap',
    '--outfile=dist/apps/desktop-app/preload.js',
  ]);

  console.log('[desktop-app] Starting Vite renderer dev server...');
  const viteProc = spawn(
    viteBin,
    ['--config', 'apps/desktop-app/vite.renderer.config.mts'],
    { cwd: rootDir, stdio: 'inherit' }
  );

  const devUrl = 'http://127.0.0.1:4310';
  await waitForServer(devUrl);

  console.log('[desktop-app] Launching Electron...');
  const electronEnv = {
    ...process.env,
    VITE_DEV_SERVER_URL: devUrl,
    NODE_ENV: 'development',
    BROWCALL_DEV: '1',
  };
  delete electronEnv.ELECTRON_RUN_AS_NODE;

  const electronProc = spawn(electronBin, ['dist/apps/desktop-app/main.js'], {
    cwd: rootDir,
    stdio: 'inherit',
    env: electronEnv,
  });

  const cleanup = () => {
    try {
      viteProc.kill('SIGTERM');
    } catch {
      // ignore
    }
    try {
      electronProc.kill('SIGTERM');
    } catch {
      // ignore
    }
  };

  process.on('SIGINT', cleanup);
  process.on('SIGTERM', cleanup);

  electronProc.on('exit', (code) => {
    cleanup();
    process.exit(code || 0);
  });
}

start().catch((err) => {
  console.error('[desktop-app] Dev runner failed:', err);
  process.exit(1);
});
