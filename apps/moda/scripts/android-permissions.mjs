// Declara en el AndroidManifest los permisos que usa la app. `android/` no se
// versiona, así que un proyecto recién generado saldría sin ellos y Android ni
// siquiera preguntaría. Corre solo en cada `cap sync` (capacitor:sync:after).
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const manifest = new URL("../android/app/src/main/AndroidManifest.xml", import.meta.url);

// La cámara es opcional (required=false): sin ella la app se instala igual.
const ENTRIES = [
  ["android.permission.CAMERA", '<uses-permission android:name="android.permission.CAMERA" />'],
  ["android.hardware.camera", '<uses-feature android:name="android.hardware.camera" android:required="false" />'],
  ["android.hardware.camera.autofocus", '<uses-feature android:name="android.hardware.camera.autofocus" android:required="false" />'],
];

if (existsSync(manifest)) {
  const xml = readFileSync(manifest, "utf8");
  const missing = ENTRIES.filter(([name]) => !xml.includes(`"${name}"`)).map(([, tag]) => `    ${tag}\n`);
  if (missing.length) {
    const end = xml.lastIndexOf("</manifest>");
    if (end < 0) throw new Error("AndroidManifest.xml sin </manifest>");
    writeFileSync(manifest, xml.slice(0, end) + missing.join("") + xml.slice(end));
    console.log(`Permisos de Android agregados: ${missing.length}`);
  }
}
