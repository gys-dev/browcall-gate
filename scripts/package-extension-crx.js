const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const rootDir = path.resolve(__dirname, '..');
const extDistDir = path.join(rootDir, 'dist/apps/extension');
const manifestPath = path.join(extDistDir, 'manifest.json');
const outDir = path.join(rootDir, 'dist/installers/extension');
const defaultPemPath = path.join(outDir, 'browcall-extension.pem');
const chromeCrxPath = path.join(rootDir, 'dist/apps/extension.crx');
const chromePemPath = path.join(rootDir, 'dist/apps/extension.pem');

function findChromeBinary() {
  if (process.env.CHROME_BIN) {
    return process.env.CHROME_BIN;
  }

  const candidates =
    process.platform === 'darwin'
      ? [
          '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
          '/Applications/Chromium.app/Contents/MacOS/Chromium',
        ]
      : process.platform === 'win32'
        ? [
            'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
            'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
          ]
        : ['google-chrome', 'chromium', 'chromium-browser'];

  for (const candidate of candidates) {
    if (path.isAbsolute(candidate)) {
      if (fs.existsSync(candidate)) return candidate;
      continue;
    }
    try {
      execFileSync('which', [candidate], { stdio: 'ignore' });
      return candidate;
    } catch {
      // continue checking next candidate
    }
  }

  throw new Error(
    'Chrome/Chromium binary not found. Set CHROME_BIN to the executable path and retry.'
  );
}

function removeDsStore(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      removeDsStore(fullPath);
    } else if (entry.name === '.DS_Store') {
      fs.rmSync(fullPath, { force: true });
    }
  }
}

function main() {
  if (!fs.existsSync(manifestPath)) {
    throw new Error(
      `Built extension not found at ${extDistDir}. Run "yarn build-extension-react" first.`
    );
  }

  removeDsStore(extDistDir);
  fs.mkdirSync(outDir, { recursive: true });

  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const version = manifest.version || '0.0.0';
  const targetCrxPath = path.join(outDir, `browcall-extension-${version}.crx`);

  const pemKeyPath = process.env.EXTENSION_PEM_KEY
    ? path.resolve(process.env.EXTENSION_PEM_KEY)
    : defaultPemPath;
  const hasExistingKey = fs.existsSync(pemKeyPath);

  const chromeBin = findChromeBinary();
  const args = [`--pack-extension=${extDistDir}`, '--no-message-box'];
  if (hasExistingKey) {
    args.push(`--pack-extension-key=${pemKeyPath}`);
  }

  console.log(
    `📦 Packing Chrome extension v${version} (${hasExistingKey ? 'reusing key' : 'generating new key'})...`
  );
  execFileSync(chromeBin, args, { stdio: 'inherit' });

  if (!fs.existsSync(chromeCrxPath)) {
    throw new Error(`Expected Chrome output not found at ${chromeCrxPath}`);
  }

  fs.renameSync(chromeCrxPath, targetCrxPath);
  if (!hasExistingKey && fs.existsSync(chromePemPath)) {
    fs.renameSync(chromePemPath, pemKeyPath);
    console.log(`🔑 Saved signing key to ${pemKeyPath} (keep private; gitignored under dist/)`);
  }

  const buf = fs.readFileSync(targetCrxPath);
  const magic = buf.subarray(0, 4).toString('ascii');
  const crxVersion = buf.readUInt32LE(4);
  if (magic !== 'Cr24' || crxVersion !== 3) {
    throw new Error(`Invalid CRX3 header (magic=${magic}, version=${crxVersion})`);
  }

  console.log(`✅ Built CRX3: ${targetCrxPath} (${buf.length} bytes)`);
}

main();
