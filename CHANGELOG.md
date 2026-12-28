# Changelog

## 0.7.1-beta.8

- Keep Surplife Symphony B6 firmware 21 controllers reachable during startup and recovery when a known reply reports power on or off but contains invalid colour data ([#37](https://github.com/Ai-Lampy/homebridge-magic-home-pro/issues/37)).
- Preserve the last valid colour in memory and flag missing colour data or unverified brightness in the configuration UI and diagnostics. This does not resolve separate TCP timeouts or establish accurate brightness readback.

## 0.7.1-beta.7

- Fix a Surplife Symphony B6 firmware 21 restart issue where a responding controller could appear unsupported while switched off. Both known off-state messages now work with either supported prefix ([#37](https://github.com/Ai-Lampy/homebridge-magic-home-pro/issues/37#issuecomment-8100097042)).
- This change does not address separate TCP timeouts or brightness readback.

## 0.7.1-beta.6

- Recognise a second off-state reply from Surplife Symphony B6 firmware 21 controllers. This fixes a case where a responding controller appeared unsupported after a child bridge restart ([#37](https://github.com/Ai-Lampy/homebridge-magic-home-pro/issues/37#issuecomment-8094145564)).
- Ignore invalid colour values in both known replies and retain the existing accessory and last valid colour in memory. Brightness readback remains under investigation.

## 0.7.1-beta.5

- Fix a Surplife Symphony B6 firmware 21 issue where a specific off-state reply could cause a responding controller to appear unsupported at startup or during recovery ([#37](https://github.com/Ai-Lampy/homebridge-magic-home-pro/issues/37)).
- Keep the last valid colour instead of using invalid colour data from that reply. Brightness readback remains under investigation.

## 0.7.1-beta.4

- Add experimental power, brightness and static RGB control for the Surplife Symphony B6 firmware 21 controller reported in [#37](https://github.com/Ai-Lampy/homebridge-magic-home-pro/issues/37). The entire string appears as one light.
- Recognise its extended state replies during discovery, status checks, diagnostics and Identify, including replies split across TCP packets.
- Keep other unrecognised formats unsupported. Dedicated white and individual puck controls are not included.

## 0.7.1-beta.3

### Added

- Download the diagnostic preview as a text file or close it to clear its contents.
- Reports show the Homebridge core version when available and a readable timestamp with time zone.
- Opt into raw TCP state replies for a single diagnostic run. Review advanced reports for private data before sharing.

### Fixed

- Copy Diagnostic Report now tries a second method on HTTP and when clipboard access is blocked. Manual selection remains available if both fail.

## 0.7.1-beta.2

This opt-in beta retains the rapid switching and Identify fixes from beta.1. No configuration changes are required.

### Added

- Run read-only diagnostics for one controller from either tab. Select **Copy Diagnostic Report** to copy the preview without enabling debug logging or restarting Homebridge. Reports omit names, IP and MAC addresses, and full response packets.
- Distinguish an unsupported protocol reply from an offline controller.

### Fixed

- Improved dark mode contrast for status messages, device details, controls and the room note.

## 0.7.1-beta.1

This opt-in beta focuses on rapid switching and Identify. No configuration changes are required. To return to the stable release, select version 0.7.0 in Homebridge UI.

### Fixed

- Rapid on/off commands stay in order and can reuse a connection on compatible controllers. Status checks use separate connections.
- Brief communication failures get a short retry when time permits. Persistent failures still trigger up to five recovery scans, with more detail in the log.
- Identify automatically refreshes the selected light and checks both the temporary power change and restoration. A light that ignores the command no longer appears to have flashed successfully.

## 0.7.0

### Added

- Use **Deep Scan** to find MagicHome lights that do not answer broadcast discovery. It runs only when requested.
- Check saved controllers with **Refresh Status**. Device cards distinguish offline lights from lights that are switched off and show brightness and last seen when available.
- Use **Identify** on a recently checked, supported light to briefly toggle its power and verify the original power state afterwards.

## 0.6.4

### Fixed

- Combine rapid brightness, colour and white temperature changes into fewer commands. Keep power commands in order and wait for pending changes before reading a light.
- Discard queued commands when a controller disconnects, changes address or changes control type. Ignore late responses from the previous connection.
- Share overlapping recovery broadcasts across offline controllers. Each light still has its own five attempts, with a ten-second pause between attempts.
- Bound TCP response times even when a controller sends incomplete data. Discard queued commands when Homebridge shuts down.

## 0.6.3

### Fixed

- Keep names, settings and HomeKit identities with the correct MAC address when controllers change or swap IP addresses.
- Report combined warm and cool brightness correctly on tunable white lights, including forced CCT profiles.
- Preserve white channels when applying an RGB colour order.
- Clear saved room labels when the Location field is emptied.
- Resume recovery for a previously detected device that stops responding during startup.
- Respect the selected logging level during normal operation and UI scans.

### Compatibility and maintenance

- Require Node.js 22.12.0 or later in the 22 series, or Node.js 24 or 26.
- Refresh dependencies to address security advisories in the development tools.

## 0.6.2

### Fixed

- Explicitly include Node.js types in the TypeScript configuration so the TypeScript 6 build can resolve Node modules, Buffer, timers and other Node globals.
- Add regression coverage for the required Node type configuration.

### Compatibility

- Updated the Homebridge development dependency and lockfile to test against Homebridge 2.5.1.
- No runtime lighting, discovery, configuration or accessory-identity changes. Existing devices, rooms and automations are retained; no cache reset or re-pairing is required.
- This plugin continues to use HomeKit/HAP rather than the Matter accessory API.

## 0.6.1

### Added

- Add PayPal funding metadata so the Homebridge UI can display the Donate button for the verified plugin.
- Add the official Verified by Homebridge badge to the README.

## 0.6.0

### Fixed

- Accumulate fragmented Magic Home TCP status responses before parsing, preserving trailing RGB+CCT and cool-white state fields.
- Make the custom UI device scan include configured bounded subnet probing, matching normal Homebridge discovery.
- Restore a mutually compatible TypeScript, ESLint, typescript-eslint, and Vitest validation toolchain for Node.js 22, 24, and 26.

### Improved

- Merge duplicate devices found through configuration, cache, UDP discovery, and subnet probing using normalized MAC or IP identity.
- Add regression coverage for fragmented, complete, malformed, timeout, and legacy controller responses.
- Add diagnostic discovery, subnet safety, package metadata, Config UI, and Homebridge startup coverage.
- Add public security, contribution, dependency-update, installation-search, and network troubleshooting guidance.
- Prevent Dependabot from proposing TypeScript 7 or ESLint 10 until the lint toolchain supports those APIs.

### Compatibility

Existing configurations, platform identity, cached accessory UUIDs, Apple Home room assignments, scenes, and automations remain compatible. No cache reset or re-pairing is required.

## 0.6.0-beta.2

### Fixed

- Restored a mutually compatible TypeScript, ESLint, typescript-eslint, and Vitest toolchain so Node.js 22, 24, and 26 CI checks can complete successfully.
- Pinned the validated development-tool versions to prevent incompatible TypeScript 7 and ESLint 10 upgrades from breaking release validation.

### Beta notice

This release contains the controller response handling and unified discovery improvements introduced in `0.6.0-beta.1`, together with corrected release-validation dependencies. Existing configurations and cached accessory identities remain compatible.

## 0.6.0-beta.1

### Fixed

- Fixed controller status responses potentially being processed before every TCP response fragment had arrived.
- Improved RGB+CCT and cool-white state reliability.
- Updated the custom UI device scan to include configured bounded subnet probing, matching normal Homebridge discovery.

### Improved

- Added regression tests for fragmented, complete and legacy controller responses.
- Added diagnostic discovery and duplicate-device handling tests.
- Clarified that users may need to search using the complete `homebridge-magic-home-pro` npm package name.
- Added troubleshooting guidance for Homebridge and npm search issues.
- Added dependency-update, security, and contribution metadata.

### Beta notice

This release contains changes to controller response handling and device discovery. Existing configurations and cached accessory identities remain compatible, but testing across different Magic Home and LEDnet controller types is requested.

## 0.5.4

- Coalesce simultaneous HomeKit characteristic reads into one controller state request.
- Bound characteristic state requests below Homebridge's slow-handler warning threshold while retaining configurable discovery timeouts.
- Return the standard HomeKit service-communication status for offline controllers instead of leaking transport errors from characteristic handlers.
- Prevent characteristic failures during startup from launching a second recovery loop alongside startup recovery.

## 0.5.3

- Clear saved and cached Colour Control and Colour Order overrides when their enable checkboxes are switched off, restoring automatically detected/default controller behaviour after restart.
- Show enabled CCT, Colour Control and Colour Order options in each configured-device summary, including the selected physical colour order, and move the compact room note below the device list.

## 0.5.2

- Hide the Colour Control and Colour Order selections until their corresponding override checkboxes are enabled.
- Correct RGBW colour/white separation and preserve CCT white output when brightness or colour temperature changes.
- Replace obsolete Switch or Lightbulb services when a controller's effective capability changes, preventing duplicate services and characteristic warnings.
- Treat unknown controllers conservatively without exposing unconfirmed colour controls.
- Apply subnet probe limits globally across concurrent workers and reject invalid IPv4 addresses in the Config UI.
- Give each MAC-less controller a collision-resistant persisted identity instead of deriving identity from a shared name or model.
- Complete the MIT licence text, document the plugin's distinguishing behaviour, and expand Config UI, accessory, package and Homebridge startup tests.

## 0.5.1

- Add explicit enable checkboxes for Colour Control and Colour Order overrides, and make discovered MAC addresses read-only.

## 0.5.0

- Refresh the Plugin Config UI with a clearer header, accessible tabs, panel layout, scan status, device counts, capability badges, responsive forms, and improved empty states.
- Keep configured device editors collapsed until Edit Details is selected, reducing clutter without removing any controls.
- Replace large save popups with compact inline configuration status and error messages.

## 0.4.4

- Avoid adding the unsupported Configured Name characteristic to Lightbulb services, preventing the corresponding Homebridge warning.

## 0.4.3

- Keep the detected controller type visible for devices already saved in the plugin configuration.
- Make colour-order remapping an optional selection that defaults to the controller/app setting.
- Prevent automatically detected colour profiles from becoming forced overrides, including migration of values saved by earlier UI versions.
- Apply user-defined device names to the cached accessory and HomeKit name characteristics.

## 0.4.2

- Fix the Devices tab removal action by replacing the iframe-dependent browser prompt with visible Confirm Remove and Cancel buttons.
- Restore the device in the UI if saving its removal fails.

## 0.4.1

- Give the Scan for Devices and Devices tabs white backgrounds for clearer navigation.
- Add a Remove Device action that removes the configuration and unregisters its cached Homebridge accessory on restart.

## 0.4.0

- Replace the raw JSON configuration editor with Scan for Devices and Devices tabs, editable device details, capability/CCT overrides, and physical colour-order remapping.

## 0.3.1

- Correct MagicHome model capability detection, including identifying `0x41` controllers as single-channel LED dimmers and removing inappropriate colour controls.

## 0.3.0

- Let users add or update controllers found by the diagnostic scan directly from the Homebridge UI.
- Keep `homebridge` exclusively in development dependencies and declare HAP as the supported transport.
- Test every GitHub update on Node.js 22, 24, and 26, and require all three checks before npm publication.

## 0.2.1

- Let users add or update controllers found by the diagnostic scan directly from the Homebridge UI.

## 0.2.0

- Add local UDP discovery and TCP control for MagicHome/LEDnet controllers.
- Support RGB, RGBW, RGB+CCT, CCT, dimmer, and switch capability classes.
- Preserve HomeKit identity with stable MAC-based accessory UUIDs.
- Add startup-only discovery and bounded five-attempt offline recovery.
- Add a Homebridge custom settings UI with a read-only diagnostic scan.
- Document Apple Home remote access and the required MagicHome app settings.
