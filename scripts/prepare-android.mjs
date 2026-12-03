import { copyFile, readFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const packageJson = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
const androidApp = path.join(root, "android/app");
const manifestPath = path.join(androidApp, "src/main/AndroidManifest.xml");
const gradlePath = path.join(androidApp, "build.gradle");
const manifest = await readFile(manifestPath, "utf8");
const gradle = await readFile(gradlePath, "utf8");
const isAdminBuild = process.env.LIGHTBEARER_ADMIN_BUILD === "true";

function versionCode(version) {
  const match = version.match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!match) throw new Error(`Invalid package version: ${version}`);
  if (Number(match[2]) > 999 || Number(match[3]) > 999) {
    throw new Error("Android versionCode mapping supports minor and patch numbers up to 999.");
  }
  const code = Number(match[1]) * 1000000 + Number(match[2]) * 1000 + Number(match[3]);
  if (code > 2100000000) throw new Error(`Version ${version} exceeds Android's versionCode limit.`);
  return code;
}

const versionName = packageJson.version;
const code = versionCode(versionName);
const patchedGradle = gradle
  .replace(/versionCode\s+\d+/, `versionCode ${code}`)
  .replace(/versionName\s+"[^"]+"/, `versionName "${versionName}"`);

if (!patchedGradle.includes(`versionCode ${code}`) || !patchedGradle.includes(`versionName "${versionName}"`)) {
  throw new Error("Could not set Android versionName/versionCode in the generated Gradle file.");
}

const manifestPermissions = [
  '<uses-permission android:name="android.permission.REQUEST_INSTALL_PACKAGES" />',
  ...(isAdminBuild ? [
    '<uses-permission android:name="android.permission.RECORD_AUDIO" />',
    '<uses-permission android:name="android.permission.MODIFY_AUDIO_SETTINGS" />'
  ] : [])
];
let finalManifest = manifest;
for (const permission of manifestPermissions) {
  if (!finalManifest.includes(permission)) {
    finalManifest = finalManifest.replace(/(<manifest\b[^>]*>)/, `$1\n    ${permission}`);
  }
}

// The in-app updater hands the downloaded APK to Android's package installer
// through @capawesome-team/capacitor-file-opener, which asks for a content URI
// from androidx FileProvider under "<applicationId>.fileprovider". Without this
// declaration openFile() throws and the installer never appears, so the update
// could download but never install. The authority is namespaced per app, so the
// member and admin APKs never share a provider.
if (!finalManifest.includes("androidx.core.content.FileProvider")) {
  const authority = "${applicationId}.fileprovider";
  const providerBlock = [
    "<provider",
    '            android:name="androidx.core.content.FileProvider"',
    '            android:authorities="' + authority + '"',
    '            android:exported="false"',
    '            android:grantUriPermissions="true">',
    "            <meta-data",
    '                android:name="android.support.FILE_PROVIDER_PATHS"',
    '                android:resource="@xml/file_paths" />',
    "        </provider>"
  ].join("\n");
  if (!finalManifest.includes("</application>")) {
    throw new Error("The generated AndroidManifest.xml has no <application> element to host the update file provider.");
  }
  finalManifest = finalManifest.replace("</application>", "        " + providerBlock + "\n    </application>");
}

await writeFile(gradlePath, patchedGradle);
await writeFile(manifestPath, finalManifest);
const xmlDir = path.join(androidApp, "src/main/res/xml");
await mkdir(xmlDir, { recursive: true });
await writeFile(path.join(xmlDir, "file_paths.xml"), `<?xml version="1.0" encoding="utf-8"?>
<paths xmlns:android="http://schemas.android.com/apk/res/android">
    <files-path name="files" path="." />
    <cache-path name="cache" path="." />
    <external-files-path name="external-files" path="." />
    <external-cache-path name="external-cache" path="." />
</paths>
`);

const androidRes = path.join(androidApp, "src/main/res");
const launcherDensities = ["mdpi", "hdpi", "xhdpi", "xxhdpi", "xxxhdpi"];
for (const density of launcherDensities) {
  const sourceDir = path.join(root, "assets/android-icons", `mipmap-${density}`);
  const targetDir = path.join(androidRes, `mipmap-${density}`);
  await mkdir(targetDir, { recursive: true });
  for (const filename of ["ic_launcher.png", "ic_launcher_round.png", "ic_launcher_foreground.png"]) {
    await copyFile(path.join(sourceDir, filename), path.join(targetDir, filename));
  }
}

const adaptiveIconsDir = path.join(androidRes, "mipmap-anydpi-v26");
await mkdir(adaptiveIconsDir, { recursive: true });
const adaptiveIcon = `<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@color/ic_launcher_background"/>
    <foreground android:drawable="@mipmap/ic_launcher_foreground"/>
</adaptive-icon>
`;
await writeFile(path.join(adaptiveIconsDir, "ic_launcher.xml"), adaptiveIcon);
await writeFile(path.join(adaptiveIconsDir, "ic_launcher_round.xml"), adaptiveIcon);

const valuesDir = path.join(androidRes, "values");
await mkdir(valuesDir, { recursive: true });
const launchBackgroundXml = '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="launch_splash_background">#F8F0F5</color>\n</resources>\n';
await writeFile(path.join(valuesDir, "launch_splash_background.xml"), launchBackgroundXml);
const valuesNightDir = path.join(androidRes, "values-night");
await mkdir(valuesNightDir, { recursive: true });
await writeFile(path.join(valuesNightDir, "launch_splash_background.xml"), launchBackgroundXml.replace("#F8F0F5", "#211B29"));
const stylesPath = path.join(valuesDir, "styles.xml");
let stylesXml = await readFile(stylesPath, "utf8");
const styleStart = stylesXml.indexOf('<style name="AppTheme.NoActionBarLaunch"');
const styleEnd = styleStart < 0 ? -1 : stylesXml.indexOf("</style>", styleStart);
if (styleStart < 0 || styleEnd < 0) throw new Error("Could not find the generated Android launch theme.");
let launchStyle = stylesXml.slice(styleStart, styleEnd + 8);
function setLaunchThemeItem(style, name, value) {
  const open = '<item name="' + name + '">';
  const start = style.indexOf(open);
  const item = open + value + "</item>";
  if (start >= 0) {
    const end = style.indexOf("</item>", start);
    if (end < 0) throw new Error("Malformed Android launch theme item: " + name);
    return style.slice(0, start) + item + style.slice(end + 7);
  }
  return style.replace("</style>", "        " + item + "\n    </style>");
}
launchStyle = setLaunchThemeItem(launchStyle, "android:background", "@color/launch_splash_background");
launchStyle = setLaunchThemeItem(launchStyle, "android:windowSplashScreenBackground", "@color/launch_splash_background");
launchStyle = setLaunchThemeItem(launchStyle, "android:windowSplashScreenAnimatedIcon", "@android:color/transparent");
stylesXml = stylesXml.slice(0, styleStart) + launchStyle + stylesXml.slice(styleEnd + 8);
await writeFile(stylesPath, stylesXml);
await writeFile(path.join(valuesDir, "ic_launcher_background.xml"), `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="ic_launcher_background">#60366F</color>
</resources>
`);

if (process.env.ANDROID_KEYSTORE_PATH) {
  const releaseBlock = `
    signingConfigs {
        release {
            storeFile file(System.getenv("ANDROID_KEYSTORE_PATH"))
            storePassword System.getenv("ANDROID_KEYSTORE_PASSWORD")
            keyAlias System.getenv("ANDROID_KEY_ALIAS")
            keyPassword System.getenv("ANDROID_KEY_PASSWORD")
        }
    }
`;
  if (!patchedGradle.includes("signingConfigs {")) {
    const withSigning = patchedGradle.replace(/(android\s*\{)/, `$1${releaseBlock}`);
    const releaseBuildType = /buildTypes\s*\{\s*release\s*\{/;
    if (!releaseBuildType.test(withSigning)) {
      throw new Error("Could not locate the generated Android release build type.");
    }
    const withReleaseSigning = withSigning.replace(releaseBuildType, "$&\n            signingConfig signingConfigs.release");
    await writeFile(gradlePath, withReleaseSigning);
  }
}

console.log(`Prepared Android version ${versionName} (${code})${isAdminBuild ? " for admin microphone broadcasting" : ""}.`);
console.log("Applied C&S Bible Church launcher icons.");
