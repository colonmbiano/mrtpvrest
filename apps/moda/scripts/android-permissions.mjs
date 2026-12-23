// Ajustes del proyecto Android que `cap add` no trae: permisos, respaldo, nombre y
// http local solo en debug. `android/` no se versiona, así que se aplican en cada
// `cap sync` (capacitor:sync:after).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

const manifest = new URL("../android/app/src/main/AndroidManifest.xml", import.meta.url);

// La cámara es opcional (required=false): sin ella la app se instala igual.
const ENTRIES = [
  ["android.permission.CAMERA", '<uses-permission android:name="android.permission.CAMERA" />'],
  ["android.hardware.camera", '<uses-feature android:name="android.hardware.camera" android:required="false" />'],
  ["android.hardware.camera.autofocus", '<uses-feature android:name="android.hardware.camera.autofocus" android:required="false" />'],
];

const update = (url, fn) => {
  if (!existsSync(url)) return;
  const before = readFileSync(url, "utf8");
  const after = fn(before);
  if (after !== before) writeFileSync(url, after);
};

if (existsSync(manifest)) {
  // Sin respaldo de Google: la copia llevaría la sesión y las ventas sin enviar.
  update(manifest, (x) => x.replace('android:allowBackup="true"', 'android:allowBackup="false"'));
  update(new URL("../android/app/src/main/res/values/strings.xml", import.meta.url), (x) =>
    x.replace(/(<string name="(?:app_name|title_activity_main)">)[^<]*/g, "$1MRTPV Retail"));

  // Release es https-only; un build debug puede apuntar a un backend http local.
  const debug = new URL("../android/app/src/debug/", import.meta.url);
  mkdirSync(debug, { recursive: true });
  writeFileSync(new URL("AndroidManifest.xml", debug), `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <application android:usesCleartextTraffic="true" />
</manifest>
`);

  const xml = readFileSync(manifest, "utf8");
  const missing = ENTRIES.filter(([name]) => !xml.includes(`"${name}"`)).map(([, tag]) => `    ${tag}\n`);
  if (missing.length) {
    const end = xml.lastIndexOf("</manifest>");
    if (end < 0) throw new Error("AndroidManifest.xml sin </manifest>");
    writeFileSync(manifest, xml.slice(0, end) + missing.join("") + xml.slice(end));
    console.log(`Permisos de Android agregados: ${missing.length}`);
  }
}
