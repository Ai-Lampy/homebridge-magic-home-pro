# Homebridge Magic Home Pro

[![npm version](https://img.shields.io/npm/v/homebridge-magic-home-pro?style=for-the-badge&logo=npm)](https://www.npmjs.com/package/homebridge-magic-home-pro) [![npm downloads](https://img.shields.io/npm/dt/homebridge-magic-home-pro?style=for-the-badge&label=downloads)](https://www.npmjs.com/package/homebridge-magic-home-pro) [![verified-by-homebridge](https://img.shields.io/badge/homebridge-verified-blueviolet?color=%23491F59&style=for-the-badge&logoColor=%23FFFFFF&logo=homebridge)](https://github.com/homebridge/homebridge/wiki/Verified-Plugins)


A local-first Homebridge dynamic platform for MagicHome/LEDnet-compatible Wi-Fi lights and controllers. It communicates only over your LAN: there is no MagicHome login, cloud token, fixed regional hostname, region allowlist, telemetry, or runtime controller-definition download.

## What makes this plugin different

Magic Home Pro combines automatic startup discovery with an explicit device-management UI. Its focus is predictable local operation and recovery on networks where basic broadcast-only discovery is not enough:

- directed-broadcast, individual-IP and optional bounded CIDR discovery for routed LANs and VLANs;
- startup-only new-device discovery instead of continuous background scanning;
- five-attempt, device-specific offline recovery without registering unrelated devices;
- non-destructive handling of missing accessories so HomeKit identity, rooms, scenes and automations are retained;
- visible detected capabilities with deliberate CCT, colour-profile and physical colour-order overrides; and
- explicit removal and exclusion through the Config UI so a removed controller is not immediately rediscovered.

## Controlling lights

The plugin groups brightness, colour and white temperature adjustments made within 35 milliseconds into one output command per light. Power changes stay in order. Different lights can respond independently, including when you activate a scene in Apple Home.

Rapid power commands can share a short-lived TCP connection when the controller acknowledges them. Other controllers use separate connections. Status reads run separately from writes. A failed command or status check gets one short retry when time permits before offline recovery starts. The recovery warning includes the operation and error.

If a light goes offline, the plugin discards pending changes instead of replaying them when it reconnects. Set the light again once it is available. No configuration changes are needed.

## Requirements

The plugin keeps device settings tied to the controller’s MAC address when DHCP changes its IP. For controllers that do not report a MAC address, reserve the IP address in your router.

- Homebridge 2
- Node.js `22.12.0` or later in the Node 22 line, Node.js 24, or Node.js 26
- A controller that exposes the MagicHome LAN protocol on UDP `48899` and/or TCP `5577`

Provision the device onto Wi-Fi in its vendor app first. The plugin does not require an account or a particular cloud region afterward. “Region independent” means the plugin imposes no cloud-region dependency; some firmware may nevertheless disable or alter its LAN interface based on provisioning. Such cloud-only firmware cannot be controlled locally.

### MagicHome app settings

For remote-control use, configure the device in the MagicHome app as follows:

- set **2.4G Remote Control Settings** to **Open all remote control**; and
- enable **Remote Settings**.

The selected **Cloud Server** location is not relevant to this plugin. Global, European, and other server locations do not need to be changed for discovery or local control. The plugin never signs in to, contacts, or depends on the selected MagicHome cloud server.

## Apple Home and remote control

Accessories discovered by this plugin are exposed to Apple Home through the normal HomeKit bridge. They can be controlled in the Home app both on the home network and remotely while the user is away.

Remote access is provided by Apple Home, not by MagicHome or this plugin. The user needs:

- the Homebridge host and this plugin's child bridge running at home;
- the child bridge paired with the user's Apple Home;
- a supported HomePod or Apple TV configured as the Apple Home hub; and
- Home enabled in iCloud with the same Apple Account used by the home hub.

No inbound port forwarding, VPN, MagicHome cloud login, or plugin-specific cloud relay is required. Commands sent from outside the home reach the Apple Home hub, which forwards them to Homebridge; Homebridge then controls the MagicHome device locally over TCP `5577`.

## Installation

1. Open the **Plugins** page in Homebridge UI.
2. Search using the complete npm package name:

   `homebridge-magic-home-pro`

3. Select **Magic Home Pro** and choose **Install**.
4. Open the plugin settings and configure device discovery.

> [!NOTE]
> The complete package name may be required. General searches such as “Magic Home Pro” may not display recently published plugins because Homebridge relies on npm's ranked search results.

### Configuration

Install through Homebridge UI, then add the platform. Defaults work on a flat LAN:

```json
{
  "platform": "MagicHomePro",
  "name": "Magic Home Pro",
  "discovery": {
    "enabled": true,
    "timeoutMs": 3000,
    "retries": 3,
    "limitedBroadcast": true,
    "targets": ["192.168.1.255", "192.168.20.45"],
    "subnetProbe": { "enabled": false, "cidrs": [], "concurrency": 10 }
  },
  "devices": [{ "name": "Kitchen LEDs", "host": "192.168.20.45" }],
  "logLevel": "info"
}
```

Manual IPs and configured targets are attempted even if broadcast discovery fails. A MAC address in a manual entry is recommended because HomeKit accessory UUIDs use normalized MAC addresses whenever available; the last IP is cached but is never the identity of a discovered device. Accessories are retained while offline and are not automatically pruned. Devices explicitly removed through the plugin UI are removed from the accessory cache after Homebridge or the plugin child bridge restarts.

### Plugin configuration UI

The custom Homebridge UI has two accessible tabs and does not expose raw JSON:

- **Scan for Devices** discovers controllers and shows their IP address, MAC address, model, detected control type, and TCP availability. A device is added only after the user reviews and confirms its settings.
- **Devices** shows the saved-device count, keeps each detected control type visible, and presents a compact summary for every controller. Select **Edit Details** to open a device's settings. Device removal uses a second confirmation step to prevent accidental deletion.

**Refresh Status** checks saved private addresses without scanning the subnet. Online means the plugin read the controller state, even if the light is off. Unsupported means the controller replied with an unrecognised protocol. Offline means the check could not get a usable reply. Cards show power, brightness when available, and the last successful observation from this session or Homebridge's cache. These are snapshots, not continuous monitoring. A status check does not restart a disabled accessory.

**Run Diagnostics** on a scan result or saved device to check that controller only. This sends read-only TCP 5577 state requests to a private LAN address. It does not change the light, save settings or require debug logging. The report is a separate snapshot; run it again after changing the light in its app.

Reports include the check time in your browser’s time zone (UTC fallback), software versions, protocol results, reply length and first byte, plus recognised state when available. Homebridge core is labelled as last reported by the bridge, installed, or unavailable. The standard report excludes names, IP and MAC addresses, room labels, configuration and full replies.

- **Copy Diagnostic Report** copies the preview. On HTTP or when clipboard access is blocked, the plugin tries a second copy method. If both fail, copy the selected text manually.
- **Download Diagnostic Report** saves the preview as a plain-text file. **Close Report** clears the preview, not previously copied text or downloaded files.
- **Advanced diagnostics** is off by default. Tick it before running a check to include received TCP state replies as hexadecimal text for that run only. Capture is limited to 4,096 bytes per query and a 1.5-second read window. Oversized replies are omitted. Timeouts may produce partial data. Raw replies can contain identifiers. Review the preview before copying, downloading or sharing.

No reports are uploaded automatically.

**Identify** automatically checks the selected light without scanning the network. It briefly reverses power, confirms that the light changed state, then restores and checks the original power. It does not write brightness or colour. A slow response can extend the flash. Keep the settings window open and avoid other controls during the check. If restoration cannot be confirmed, check the light manually. Switches and unknown controllers are excluded.

Save, update, and removal results are shown as a compact status inside the plugin UI rather than as a screen-covering notification.

Each saved device supports a friendly name, a location/room label, LED Strip or Lightbulb presentation, forced CCT control, an optional colour-control override (`RGB`, `RGBW`, `RGBWW`, `RGBCCT`, `RGBWCCT`, or `RGBWWCW`), and optional physical colour-output remapping. The Colour Control and Colour Order selections remain hidden until their corresponding enable checkbox is selected. Automatic colour control uses the detected controller type, so a detected dimmer is exposed in Apple Home with power and brightness controls rather than RGB controls unless the user deliberately overrides it.

Colour-order remapping is off by default, allowing the controller to use the output order selected in its app. Enable a listed order only if colours do not match. For example, select `GRB` if commands intended for red and green operate the opposite outputs. The letters identify the logical colour connected to each controller channel: `R`, `G`, `B`, `W` (warm/white), and `C` (cool white).

An RGB-only colour order leaves the white channels unchanged. For lights with adjustable white temperature, brightness reflects the combined warm and cool output. To remove a room label, clear the Location field and save the device.

Switching off Colour Control or Colour Order removes that override from both the saved configuration and the device's cached runtime settings after restart. The plugin then returns to automatic capability detection or the controller/app colour order.

The Device Name is applied to the Homebridge cached accessory and its HomeKit name characteristics. Apple Home may retain a name previously customised by the user in the Home app.

The MAC Address is detected by the plugin and displayed as read-only because it provides the stable HomeKit accessory identity.

The Location field is plugin metadata. HomeKit does not allow a bridge plugin to assign Apple Home rooms; select the actual room for the accessory in the Apple Home app after it is added.

### Device discovery

Start with **Scan Now** for MagicHome UDP discovery, saved addresses and any explicitly configured subnet probes. If a controller does not answer broadcasts, choose **Deep Scan**. This also sends read-only MagicHome status requests on TCP 5577 to private addresses on the Homebridge UI host's selected interfaces. It checks the local /24 block or a smaller connected subnet, skipping the host itself, up to 508 addresses in total. On larger networks or in Docker, use a configured target for lights beyond that range. A TCP-only result may not include a model or MAC address.

Deep Scan runs only on request. It does not enable background scanning or add devices automatically. Review results before saving.

Discovery results from configuration, cache, UDP, and subnet probing are combined by normalized MAC address when available, or by IP address otherwise. This prevents the same controller appearing more than once when multiple discovery methods find it.

### Offline recovery

New-device discovery runs only when Homebridge or the plugin child bridge starts. The plugin does not perform perpetual background discovery.

- Cached devices are checked during startup. If any are missing, the plugin makes up to five startup scans, 10 seconds apart.
- A cached device still missing after the fifth scan is disabled and reported as unavailable. Its cached accessory and HomeKit identity are preserved; it is not deleted.
- If an active device later goes offline during state or control communication, the plugin performs up to five device-specific recovery scans, 10 seconds apart, stopping as soon as that device is found again.
- Simultaneous Apple Home characteristic reads share one bounded controller state request. If an already detected device stops responding during startup, recovery continues after startup finishes unless the device has already reconnected.
- Lights that go offline together share discovery broadcasts, but each must respond individually. Recovery scans never register unrelated new devices. Restart Homebridge or the child bridge to discover newly added controllers.

## Networks, Docker, and VLANs

Automatic broadcast discovery normally requires Homebridge and the controller on the same LAN/VLAN. Docker normally needs host networking. On routed VLANs, permit UDP `48899` and TCP `5577`, then configure a directed broadcast address or individual device IP. Static DHCP reservations are helpful but not required.

Optional subnet probing is disabled by default. It scans only explicitly configured CIDRs, is concurrency/rate limited, and rejects public ranges unless `allowPublic` is deliberately enabled. Prefer direct IP targets.

## Diagnostics

The custom configuration UI has **Scan for Devices** and **Devices** tabs. Each scan result has an explicit **Add Device** action; this saves the chosen device settings to the manual `devices` list. The Devices tab lets you edit or remove configured controllers. Select **Remove Device**, then **Confirm Remove**; **Cancel** leaves it unchanged. Removing a device also records it as excluded, so after Homebridge or the plugin child bridge restarts its cached accessory is unregistered and automatic discovery does not immediately add it again. Adding the controller again clears that exclusion.

Restart Homebridge or the plugin child bridge after adding or removing a device so the accessory cache is updated.

The default `logLevel` is `info`. Choose `warn` for warnings and errors only, or `error` for errors alone. For more detail, enable Homebridge debug logging and select `debug` or `trace`.

Logs distinguish interface/bind/send failures, silence after discovery, unreachable TCP endpoints, unsupported responses, unknown capabilities, and previously known offline devices. Set `logLevel` to `trace` for sanitized raw protocol hex (LAN addresses and controller packets only; no credentials or unrelated traffic).

### Troubleshooting

#### Plugin does not appear in Homebridge search

Search using the complete npm package name:

`homebridge-magic-home-pro`

Homebridge's general plugin search relies on npm's ranked search results. Newer plugins may not appear when searching for terms such as “Magic Home” or “LED controller”, even though the package is publicly available.

If an exact-name search also fails, check the Homebridge logs for:

`Failed to search the npm registry`

This normally indicates a network, DNS, certificate, or npm registry connectivity problem on the Homebridge server.

#### Device discovery and control

If a controller is silent or behaves unexpectedly, check the following:

1. **Different VLANs:** UDP broadcasts normally do not cross routed networks. Configure the controller's individual IP, an appropriate directed-broadcast target, or an explicitly bounded subnet probe, and permit the traffic between VLANs.
2. **Blocked discovery:** allow UDP port `48899` broadcasts and replies between Homebridge and the controller. Broadcast discovery can fail even when direct TCP control works.
3. **Blocked control:** allow TCP port `5577`. A controller discovered over UDP but unavailable on TCP cannot be controlled by this plugin.
4. **No MAC address:** some controllers reply by IP without reporting a MAC. They can still be configured, but a fixed DHCP lease is strongly recommended so the address and generated HomeKit identity remain stable.
5. **Changing addresses:** use a fixed DHCP lease for each controller, especially for manual-IP, routed-VLAN, and MAC-less devices.
6. **Incorrect colours:** enable **Colour Order** for the device and choose the mapping that makes red, green, and blue operate the correct physical channels. Leave it disabled when the controller/app order already works.
7. **Warm-white or cool-white not updating:** confirm the detected capability supports the relevant white channel, review any CCT or Colour Control override, and enable trace logging to capture a sanitized state response for a compatibility report. The transport waits for trailing TCP response fragments used by white-channel state fields.
8. **No LAN endpoint:** verify that the device firmware exposes Magic Home LAN control. The configured MagicHome cloud-server location is not relevant and does not need to be changed.

## Supported protocol families

The transport attempts current `81 8A 8B` and legacy `EF 01 77` state queries and detects capability from replies. RGB, RGBW, RGB+CCT, CCT, dimmer, and switch capability classes are represented. RGBW output keeps colour and dedicated white channels mutually exclusive, while CCT output retains its warm/cool ratio when brightness changes. Unknown response types remain registered conservatively without unconfirmed colour controls rather than crashing Homebridge.

MagicHome-compatible firmware varies between manufacturers even when controllers share a model byte. If a controller behaves differently, include its model, detected capability, sanitized state-response bytes and observed channel behaviour in a compatibility report.

### Surplife Symphony B6 (firmware 21, beta)

For the controller reporting `WF.52.B6.93.0,V21_ZG-BL-UFO`, select a static colour in Surplife, scan for devices, then add the controller with overrides off. Apple Home exposes the whole string as one RGB light with power and brightness. Colour order and channel overrides do not apply to this model.

The [controller owner](https://github.com/Ai-Lampy/homebridge-magic-home-pro/issues/37) confirmed power, rapid switching, static RGB and Identify. RGB white uses the colour channels. Dedicated white, colour temperature, effects and individual puck control are not supported. Brightness may read back as 100% after dimming.

From v0.7.1-beta.8, the plugin recognises the [power-only replies reported in issue #37](https://github.com/Ai-Lampy/homebridge-magic-home-pro/issues/37#issuecomment-8104386228) whether the controller reports **On** or **Off**. The controller stays online when it replies with valid power but unusable colour data. The plugin keeps the last valid colour in memory. After a restart, power remains controllable, but individual colour or brightness adjustments may need a valid colour reading first. Try selecting a static colour in Surplife and refreshing status.

**Brightness unverified** means the controller may return the same brightness at different physical levels. The plugin UI and diagnostic reports flag this instead of displaying a misleading percentage. Apple Home may still show the controller’s reported or last known value.

## Support

For problems or controller compatibility reports, open an issue on the [GitHub repository](https://github.com/Ai-Lampy/homebridge-magic-home-pro/issues). Include the Homebridge and Node.js versions, the controller model, and relevant plugin logs. Remove unrelated personal information before sharing logs publicly.
