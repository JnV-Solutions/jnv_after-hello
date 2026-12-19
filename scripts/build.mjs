// Build one flavor into dist/<flavor>/ and point Capacitor at it.
//   node scripts/build.mjs play
//   node scripts/build.mjs foss
// Also writes capacitor.config.json for that flavor (each flavor has its own
// app ID and its own native project folder: android-play / android-foss).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const flavor = process.argv[2];
const release = process.argv.includes('--release');
if (!['play', 'foss'].includes(flavor)) {
  console.error('Usage: node scripts/build.mjs <play|foss>');
  process.exit(1);
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'dist', flavor);
fs.rmSync(out, { recursive: true, force: true });
fs.cpSync(path.join(root, 'www'), out, { recursive: true });

const configSrc = path.join(root, 'flavors', flavor, 'config.js');
let configJs = fs.readFileSync(configSrc, 'utf8');
if (flavor === 'play') {
  // Everyday builds show Google's test ads: tapping your own real ads can get
  // the AdMob account suspended. Only release builds get the real ad units.
  const ids = JSON.parse(fs.readFileSync(path.join(root, 'flavors', 'play', 'admob.json'), 'utf8'));
  const units = release ? ids.live : ids.test;
  if (!configJs.includes('__ADMOB__')) throw new Error('__ADMOB__ marker missing in flavors/play/config.js');
  configJs = configJs.replace('__ADMOB__', `Object.freeze(${JSON.stringify(units)})`);
}
fs.writeFileSync(path.join(out, 'js', 'config.js'), configJs);

// The FOSS build ships no ad code at all (F-Droid policy, and it has no ads).
if (flavor === 'foss') {
  fs.rmSync(path.join(out, 'js', 'ads.js'), { force: true });
  const indexPath = path.join(out, 'index.html');
  const html = fs.readFileSync(indexPath, 'utf8');
  // Tolerates Windows (CRLF) checkouts as well as LF.
  const tag = /^[ \t]*<script src="js\/ads\.js"><\/script>\r?\n/m;
  if (!tag.test(html)) throw new Error('ads.js script tag not found in index.html');
  fs.writeFileSync(indexPath, html.replace(tag, ''));
}

// Play talks only to the proxy, so lock connect-src to that one origin.
if (flavor === 'play') {
  const cfg = fs.readFileSync(configSrc, 'utf8');
  const m = cfg.match(/baseUrl:\s*'([^']+)'/);
  if (!m) throw new Error('proxy.baseUrl not found in flavors/play/config.js');
  const origin = new URL(m[1]).origin;
  const indexPath = path.join(out, 'index.html');
  const html = fs.readFileSync(indexPath, 'utf8');
  const loose = "connect-src 'self' https: http:";
  if (!html.includes(loose)) throw new Error('CSP connect-src marker not found in index.html');
  fs.writeFileSync(indexPath, html.replace(loose, `connect-src 'self' ${origin}`));
}

// Capacitor config for this flavor. FOSS ships no Google ad SDK: the AdMob
// plugin is left out of its native project entirely (F-Droid policy).
const FLAVORS = {
  play: {
    appId: 'com.jnvsolutions.followup',
    android: { path: 'android-play', includePlugins: ['@capacitor-community/admob'] },
  },
  foss: {
    appId: 'com.jnvsolutions.followup.foss',
    // Users may point it at Ollama or another server on their own network over http.
    server: { androidScheme: 'https', cleartext: true },
    android: { path: 'android-foss', includePlugins: [], allowMixedContent: true },
  },
};
const f = FLAVORS[flavor];
const capConfig = {
  appId: f.appId,
  appName: 'After Hello',
  webDir: `dist/${flavor}`,
  ...(f.server ? { server: f.server } : {}),
  android: { ...f.android },
};
fs.writeFileSync(path.join(root, 'capacitor.config.json'), JSON.stringify(capConfig, null, 2) + '\n');

console.log(`Built ${flavor}${release ? ' (RELEASE: real ads)' : ''} -> ${path.relative(root, out)} (${f.appId})`);
