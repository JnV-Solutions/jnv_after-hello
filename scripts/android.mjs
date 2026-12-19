// Create or update the Android project for one flavor, then open Android Studio.
//   node scripts/android.mjs play
//   node scripts/android.mjs foss
// Safe to run again after any change to www/: it rebuilds and re-syncs.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const flavor = process.argv[2];
const noOpen = process.argv.includes('--no-open');
const release = process.argv.includes('--release');
if (!['play', 'foss'].includes(flavor)) {
  console.error('Usage: node scripts/android.mjs <play|foss> [--no-open]');
  process.exit(1);
}
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// The AdMob plugin is an optional dependency so the F-Droid build never downloads
// it (npm ci --omit=optional). The Play build can't work without it.
if (flavor === 'play' && !fs.existsSync(path.join(root, 'node_modules', '@capacitor-community', 'admob'))) {
  console.error('The AdMob plugin is not installed. Run "npm install" (without --omit=optional) first.');
  process.exit(1);
}
const nativeDir = path.join(root, `android-${flavor}`);

function run(cmd, args) {
  console.log(`\n> ${cmd} ${args.join(' ')}`);
  const win = process.platform === 'win32';
  const r = win
    ? spawnSync([cmd, ...args].join(' '), { cwd: root, stdio: 'inherit', shell: true })
    : spawnSync(cmd, args, { cwd: root, stdio: 'inherit' });
  if (r.status !== 0) process.exit(r.status || 1);
}

run('node', [path.join('scripts', 'build.mjs'), flavor, ...(release ? ['--release'] : [])]);
if (!fs.existsSync(nativeDir)) run('npx', ['cap', 'add', 'android']);

// AdMob requires its app ID in the manifest or the app crashes on launch.
// The real app ID is safe in every build; only the ad units switch to test ones.
if (flavor === 'play') {
  const ADMOB_APP_ID = JSON.parse(fs.readFileSync(path.join(root, 'flavors', 'play', 'admob.json'), 'utf8')).appId;
  const manifest = path.join(nativeDir, 'app', 'src', 'main', 'AndroidManifest.xml');
  let xml = fs.readFileSync(manifest, 'utf8');
  const tag = `<meta-data android:name="com.google.android.gms.ads.APPLICATION_ID" android:value="${ADMOB_APP_ID}"/>`;
  if (xml.includes('com.google.android.gms.ads.APPLICATION_ID')) {
    xml = xml.replace(/<meta-data\s+android:name="com\.google\.android\.gms\.ads\.APPLICATION_ID"[^>]*\/>/, tag);
  } else {
    xml = xml.replace(/(\s*)<\/application>/, `$1    ${tag}$1</application>`);
  }
  fs.writeFileSync(manifest, xml);
  console.log('\nAdMob app ID set in AndroidManifest.xml');
}

// App icon and launch screen (made by tools/make-icons.py, kept in assets/android/res).
const res = path.join(nativeDir, 'app', 'src', 'main', 'res');
fs.cpSync(path.join(root, 'assets', 'android', 'res'), res, { recursive: true });
for (const dir of fs.readdirSync(res)) {
  // Capacitor's default splash images would win over ours on some screens; remove them.
  const old = path.join(res, dir, 'splash.png');
  if (dir.startsWith('drawable') && fs.existsSync(old)) fs.rmSync(old);
}
const styles = path.join(res, 'values', 'styles.xml');
let sx = fs.readFileSync(styles, 'utf8');
const launch = /(<style name="AppTheme\.NoActionBarLaunch" parent="Theme\.SplashScreen">)/;
if (launch.test(sx) && !sx.includes('windowSplashScreenBackground')) {
  sx = sx.replace(launch, `$1
        <item name="windowSplashScreenBackground">@color/ic_launcher_background</item>
        <item name="windowSplashScreenAnimatedIcon">@drawable/ic_launcher_fg</item>`);
  fs.writeFileSync(styles, sx);
}
console.log('App icon and launch screen updated');

// Keep Android's version in step with package.json: 1.1.5 -> versionName "1.1.5",
// versionCode 10105 (must only ever go up for Play).
const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const [maj, min, pat] = version.split('.').map(Number);
const versionCode = maj * 10000 + min * 100 + pat;
const gradle = path.join(nativeDir, 'app', 'build.gradle');
let g = fs.readFileSync(gradle, 'utf8');
g = g.replace(/versionCode\s+\d+/, `versionCode ${versionCode}`).replace(/versionName\s+"[^"]*"/, `versionName "${version}"`);
fs.writeFileSync(gradle, g);
console.log(`Android version set to ${version} (${versionCode})`);
// F-Droid / IzzyOnDroid: leave out Google's encrypted "dependency info" block,
// which their scanners can't read. Only the open-source APK needs this.
if (flavor === 'foss' && !g.includes('dependenciesInfo')) {
  g = g.replace(/android\s*\{/, (m) => `${m}\n    dependenciesInfo {\n        includeInApk = false\n        includeInBundle = false\n    }`);
  fs.writeFileSync(gradle, g);
  console.log('Dependency info block disabled (F-Droid)');
}

run('npx', ['cap', 'sync', 'android']);
if (!noOpen) run('npx', ['cap', 'open', 'android']);
