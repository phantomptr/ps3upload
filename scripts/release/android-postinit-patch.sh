#!/usr/bin/env bash
# After `npx tauri android init` and before `npx tauri android build`: what Tauri's own project lacks.
# client/src-tauri/gen is made anew by init and not in git. Can run again on the same project.
#
# - our icons
# - plain http to the engine inside the app (127.0.0.1 only)
# - no Android backup: the saved PS3s, with passwords, stay on this phone
# - our two Kotlin files (scripts/release/android): the phone's files, and work in the background
set -euo pipefail

root="$(cd "$(dirname "$0")/../.." && pwd)"
gen="$root/client/src-tauri/gen/android/app/src/main"
[ -f "$gen/AndroidManifest.xml" ] || { echo "::error::run 'npx tauri android init' in client/ first" >&2; exit 1; }

rm -f "$gen/res/drawable/ic_launcher_background.xml" "$gen/res/drawable-v24/ic_launcher_foreground.xml"
cp -R "$root/client/src-tauri/icons/android/." "$gen/res/"
cp "$root"/scripts/release/android/*.kt "$gen/java/com/phantomptr/ps3upload/"

mkdir -p "$gen/res/xml"
cat > "$gen/res/xml/network_security_config.xml" <<'XML'
<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
    <domain-config cleartextTrafficPermitted="true">
        <domain includeSubdomains="false">127.0.0.1</domain>
    </domain-config>
</network-security-config>
XML

python3 - "$gen/AndroidManifest.xml" <<'PY'
import re
import sys

path = sys.argv[1]
text = open(path, encoding="utf-8").read()
tag = re.search(r"<application\b[^>]*>", text, re.S).group(0)
new = tag
for key, value in {
    "networkSecurityConfig": "@xml/network_security_config",
    "allowBackup": "false",
    "requestLegacyExternalStorage": "true",  # Android 10 only
}.items():
    new = re.sub(rf'\s*android:{key}="[^"]*"', "", new)
    new = new.replace("<application", f'<application android:{key}="{value}"', 1)
text = text.replace(tag, new, 1)
for name, more in (
    ("ACCESS_LOCAL_NETWORK", ""), ("MANAGE_EXTERNAL_STORAGE", ""),
    ("READ_EXTERNAL_STORAGE", ' android:maxSdkVersion="29"'), ("WRITE_EXTERNAL_STORAGE", ' android:maxSdkVersion="29"'),
    ("POST_NOTIFICATIONS", ""), ("FOREGROUND_SERVICE", ""), ("FOREGROUND_SERVICE_DATA_SYNC", ""), ("WAKE_LOCK", ""),
):
    if f'"android.permission.{name}"' not in text:
        line = f'    <uses-permission android:name="android.permission.{name}"{more} />\n'
        text = text.replace("    <application", line + "\n    <application", 1)
if ".WorkService" not in text:
    service = '        <service android:name=".WorkService" android:exported="false" android:foregroundServiceType="dataSync" />\n'
    text = text.replace("    </application>", service + "    </application>", 1)
open(path, "w", encoding="utf-8").write(text)
PY

# The page calls these by name: the release build must not rename or drop them.
cat > "$root/client/src-tauri/gen/android/app/proguard-ps3upload.pro" <<'PRO'
-keepclassmembers class com.phantomptr.ps3upload.PageApp { @android.webkit.JavascriptInterface <methods>; }
PRO
# No Gradle or Kotlin left running after a build.
props="$root/client/src-tauri/gen/android/gradle.properties"
for line in org.gradle.daemon=false kotlin.compiler.execution.strategy=in-process; do
  grep -qx "$line" "$props" || printf '\n%s\n' "$line" >> "$props"
done
echo "The Android project is ready"
