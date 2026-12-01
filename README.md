# AOA Mirror Web

Mirror an Android screen over USB in a desktop browser. Use the mouse to tap or drag, use the Android navigation buttons, or map keys to touch controls for games. The browser communicates with the phone through WebUSB and Android Open Accessory (AOA) 2.0. USB debugging can stay off, and the web app runs without a Windows companion.

[Open AOA Mirror Web](https://dbm-labs.github.io/aoa-mirror-web/) · [Download Android APK 1.8 Beta](https://github.com/dbm-labs/aoa-mirror-web/releases/download/v1.8-beta/AOA-Mirror-1.8-beta.apk) · [Release notes](https://github.com/dbm-labs/aoa-mirror-web/releases/tag/v1.8-beta)

## Connect a phone

1. Install the APK on Android and plug the phone into your computer with a USB data cable.
2. Open the web app in desktop Edge or Chrome and click **เลือกมือถือ** (Select phone). Select the phone in the browser's USB dialog.
3. If Edge or Chrome asks for a second selection after the phone switches to AOA, select the phone again. The two USB modes have separate browser permissions.
4. Open AOA Mirror on Android, allow USB access if prompted, then tap **Start** and approve screen sharing.
5. Once the picture appears, use the mouse to tap or drag. The toolbar has Back, Home, Recent apps, and **Key mapping**. The key mapping editor supports draggable touch buttons and a WASD joystick.

Android cannot update an existing copy of the app if it was signed with a different certificate. Uninstalling that copy clears its app settings.

## Windows setup for HONOR ABR-NX1

Windows needs an accessible WinUSB interface for WebUSB control requests. The configuration below was tested with the HONOR ABR-NX1 on Android 16 in **Charge only** mode. Other phones may expose different USB IDs or interfaces. [WebUSB on Windows](https://developer.chrome.com/docs/capabilities/build-for-webusb#win)

| USB mode | WinUSB target |
| --- | --- |
| Charge only | `339B:107F`, interface `MI_01` only (`339B 107F 01` in Zadig) |
| AOA | `18D1:2D00`, the accessory device that appears after the switch |

If a target still uses another driver, use **Options → List All Devices** in Zadig, match the full USB ID and interface number, choose **WinUSB**, then install or replace the driver for that target. For `339B:107F`, leave the composite parent and `MI_00` (MTP) on their existing drivers. Replacing `MI_01` disables the phone's virtual CD drive. MTP file transfer was not verified with this setup. [Download Zadig](https://zadig.akeo.ie/)

## Reconnect after unplugging

On the tested HONOR, enable **ต่ออัตโนมัติ** (Auto reconnect) after the first successful connection. Keep that tab open. Once both USB modes have been allowed on the site, the web app can switch the same phone back into AOA and reopen the connection after you plug it in again. Approve any Android USB or screen-sharing prompt that appears. Use **ตัดการเชื่อมต่อ** (Disconnect) to stop the connection and turn off auto reconnect.

Live video was verified in Edge on GitHub Pages. Automatic reconnect and video recovery were verified on the same phone with a local test build.

## Local development

Serve this repository over localhost and open the address in Edge or Chrome. GitHub Pages hosts the static HTML, CSS, and JavaScript.

```sh
python -m http.server 8000 --bind 127.0.0.1
```

Open <http://127.0.0.1:8000/>.

## License

The web code is available under the [MIT License](LICENSE). The Android app is distributed as a compiled APK through [GitHub Releases](https://github.com/dbm-labs/aoa-mirror-web/releases).
