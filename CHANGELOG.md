# Changelog

## 1.1.0

**Renamed** to Edge Studio, with plain, friendly wording throughout the app.

**New**
- Control Center editors: Deck (pages, keys, actions, test), Schedule (times, days, run log), alert thresholds, and a full Settings page.
- Real integrations: Open-Meteo weather with city search, Home Assistant states/toggles, OBS Studio over obs-websocket v5, Discord/Slack/ntfy webhooks, ICS calendar refresh.
- Now Playing widget with album art and media controls (Windows media session).
- Clock & Date widget, focus timer presets (15/25/50 min).
- Speaker mute toggle, network ping, idle dimming, start with Windows.
- Presets: save current settings, import/export, delete custom presets.
- Dashboard layout saved between sessions, with a Reset layout button.

**Fixed / security**
- Removed the shell-command macro action; deck/schedule actions are now a fixed safe list.
- Replaced wildcard CORS with a same-origin check on the local API.
- Tokens and passwords are redacted from all API responses.
- Telemetry shows honest empty states (e.g. "install LibreHardwareMonitor for temperatures") instead of placeholder values.
- All dynamic text in the dashboard is HTML-escaped.

## 1.0.0
- Initial release: display control over HID + DDC/CI, menu-only settings with reset protection, touch dashboard, presets, PC health monitoring, CLI.
