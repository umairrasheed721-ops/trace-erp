#!/bin/bash
set -e

echo "=========================================="
echo "  TRACE ERP — KDE Android Dialer Setup"
echo "  (macOS kdedial:// Zero-RAM Handler)"
echo "=========================================="

APP_PATH="/Applications/TraceKdeDialer.app"

if [ ! -x "/Applications/KDE Connect.app/Contents/MacOS/kdeconnect-cli" ] && ! command -v kdeconnect-cli >/dev/null 2>&1; then
  echo "⚠️  KDE Connect app /Applications/ mein nahi mili!"
  echo "    Pehle https://kdeconnect.kde.org/download.html se KDE Connect install kar ke apna Android phone pair karein."
fi

rm -rf "$APP_PATH"

TMP_SCPT="$(mktemp /tmp/trace_kde_dialer.XXXXXX.applescript)"
cat > "$TMP_SCPT" <<'APPLESCRIPT'
on open location theURL
	do shell script "/Applications/TraceKdeDialer.app/Contents/Resources/dial.sh " & quoted form of theURL
end open location

on run
	display notification "TRACE KDE Dialer ready hai! Ab Chrome mein kdedial:// click karte hi Android dialer open hoga." with title "TRACE KDE Dialer"
end run
APPLESCRIPT

osacompile -o "$APP_PATH" "$TMP_SCPT"
rm -f "$TMP_SCPT"

cat > "$APP_PATH/Contents/Resources/dial.sh" <<'DIALSH'
#!/bin/bash
RAW_URL="$1"
# Strip kdedial:// prefix and keep optional leading + and digits only
STRIPPED="${RAW_URL#kdedial://}"
STRIPPED="${STRIPPED#kdedial:}"
STRIPPED="${STRIPPED%%/*}"
STRIPPED="${STRIPPED%%\?*}"
PHONE="$(printf '%s' "$STRIPPED" | sed -E 's/[^0-9+]//g')"

if [ -z "$PHONE" ]; then
  exit 0
fi

KDE_CLI="/Applications/KDE Connect.app/Contents/MacOS/kdeconnect-cli"
if [ ! -x "$KDE_CLI" ]; then
  KDE_CLI="$(command -v kdeconnect-cli || true)"
fi

if [ -z "$KDE_CLI" ]; then
  osascript -e 'display notification "KDE Connect installed nahi hai. Pehle KDE Connect install karein." with title "TRACE KDE Dialer"' >/dev/null 2>&1 || true
  exit 1
fi

DEV_ID="$("$KDE_CLI" -a --id-only 2>/dev/null | head -n 1 | tr -d '\r\n')"
if [ -z "$DEV_ID" ]; then
  open -g -a "KDE Connect" >/dev/null 2>&1 || true
  sleep 1.2
  DEV_ID="$("$KDE_CLI" -a --id-only 2>/dev/null | head -n 1 | tr -d '\r\n')"
fi

if [ -z "$DEV_ID" ]; then
  osascript -e 'display notification "Koi Android phone KDE Connect par reachable nahi mila (Wi-Fi / KDE Connect check karein)." with title "TRACE KDE Dialer"' >/dev/null 2>&1 || true
  exit 1
fi

"$KDE_CLI" -d "$DEV_ID" --share "tel:$PHONE" >/dev/null 2>&1
DIALSH

chmod +x "$APP_PATH/Contents/Resources/dial.sh"

PLIST="$APP_PATH/Contents/Info.plist"
/usr/libexec/PlistBuddy -c "Delete :CFBundleIdentifier" "$PLIST" >/dev/null 2>&1 || true
/usr/libexec/PlistBuddy -c "Add :CFBundleIdentifier string com.traceerp.kdedialer" "$PLIST"
/usr/libexec/PlistBuddy -c "Delete :LSUIElement" "$PLIST" >/dev/null 2>&1 || true
/usr/libexec/PlistBuddy -c "Add :LSUIElement bool true" "$PLIST"
/usr/libexec/PlistBuddy -c "Delete :CFBundleURLTypes" "$PLIST" >/dev/null 2>&1 || true
/usr/libexec/PlistBuddy -c "Add :CFBundleURLTypes array" "$PLIST"
/usr/libexec/PlistBuddy -c "Add :CFBundleURLTypes:0 dict" "$PLIST"
/usr/libexec/PlistBuddy -c "Add :CFBundleURLTypes:0:CFBundleURLName string TRACE KDE Android Dialer" "$PLIST"
/usr/libexec/PlistBuddy -c "Add :CFBundleURLTypes:0:CFBundleURLSchemes array" "$PLIST"
/usr/libexec/PlistBuddy -c "Add :CFBundleURLTypes:0:CFBundleURLSchemes:0 string kdedial" "$PLIST"

# Ad-hoc codesign so macOS LaunchServices trusts the modified Info.plist cleanly
codesign --force --deep --sign - "$APP_PATH" >/dev/null 2>&1 || true

# Register kdedial:// protocol with LaunchServices immediately
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$APP_PATH"

echo ""
echo "✅ Installed: $APP_PATH"
echo "✅ Registered protocol: kdedial://"
echo ""
echo "Paired & reachable KDE Connect devices right now:"
if [ -x "/Applications/KDE Connect.app/Contents/MacOS/kdeconnect-cli" ]; then
  "/Applications/KDE Connect.app/Contents/MacOS/kdeconnect-cli" -a 2>/dev/null || true
fi
echo ""
echo "Tip: Chrome mein pehli baar 'Open TraceKdeDialer' popup par 'Always allow' tick kar dein — phir hamesha 1-click silent dial chalega!"
