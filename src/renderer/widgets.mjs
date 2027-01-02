export const WIDGET_CATEGORIES = [
  'Desk & Productivity',
  'Feeds & Weather',
  'Fun & Ambient',
  'Audio & Media',
  'PC & Display',
  'Streaming & Smart Home',
];

export const DEFAULT_GRID_PAGES = [
  {
    id: 'system',
    label: 'System',
    icon: '◈',
    tiles: [
      { id: 't-hw', widget: 'display-controls', col: 4, row: 2 },
      { id: 't-cpu', widget: 'cpu-matrix', col: 4, row: 1 },
      { id: 't-gpu', widget: 'gpu-radar', col: 4, row: 1 },
      { id: 't-health', widget: 'health-score', col: 4, row: 2 },
      { id: 't-smart', widget: 'smart-storage', col: 4, row: 1 },
      { id: 't-proc', widget: 'process-watchdog', col: 4, row: 1 },
      { id: 't-net', widget: 'network-quality', col: 4, row: 1 },
    ],
  },
  {
    id: 'productivity',
    label: 'Desk',
    icon: '◷',
    tiles: [
      { id: 'p-clock', widget: 'big-clock', col: 3, row: 2 },
      { id: 'p-todo', widget: 'todo-checklist', col: 3, row: 2 },
      { id: 'p-chrono', widget: 'chrono-timers', col: 3, row: 2 },
      { id: 'p-snip', widget: 'clipboard-snippets', col: 3, row: 2 },
      { id: 'p-cal', widget: 'ics-calendar', col: 4, row: 1 },
      { id: 'p-tally', widget: 'tally-counters', col: 4, row: 1 },
      { id: 'p-np', widget: 'now-playing', col: 4, row: 1 },
    ],
  },
  {
    id: 'glance',
    label: 'Glance',
    icon: '◎',
    tiles: [
      { id: 'h-photo', widget: 'photo-frame', col: 6, row: 2 },
      { id: 'h-break', widget: 'break-buddy', col: 3, row: 2 },
      { id: 'h-clock', widget: 'big-clock', col: 3, row: 2 },
      { id: 'h-count', widget: 'countdowns', col: 4, row: 1 },
      { id: 'h-market', widget: 'market-ticker', col: 4, row: 1 },
      { id: 'h-weather', widget: 'world-weather', col: 4, row: 1 },
    ],
  },
  {
    id: 'planner',
    label: 'World',
    icon: '🌐',
    tiles: [
      { id: 'w-clocks', widget: 'world-clocks-planner', col: 4, row: 2 },
      { id: 'w-calc', widget: 'quick-calc', col: 4, row: 2 },
      { id: 'w-feeds', widget: 'live-feeds', col: 4, row: 2 },
      { id: 'w-weather', widget: 'world-weather', col: 6, row: 1 },
      { id: 'w-air', widget: 'air-daylight', col: 6, row: 1 },
    ],
  },
  {
    id: 'lounge',
    label: 'Lounge',
    icon: '✦',
    tiles: [
      { id: 'l-art', widget: 'ambient-canvas', col: 4, row: 2 },
      { id: 'l-arcade', widget: 'desk-arcade', col: 4, row: 2 },
      { id: 'l-sound', widget: 'soundpad-ambient', col: 4, row: 2 },
      { id: 'l-notes', widget: 'focus-notes', col: 6, row: 1 },
      { id: 'l-hw', widget: 'display-controls', col: 6, row: 1 },
    ],
  },
  {
    id: 'gaming',
    label: 'Gaming',
    icon: '⚡',
    tiles: [
      { id: 'g-gpu', widget: 'gpu-radar', col: 3, row: 2 },
      { id: 'g-net', widget: 'network-quality', col: 3, row: 2 },
      { id: 'g-tally', widget: 'tally-counters', col: 3, row: 2 },
      { id: 'g-deck', widget: 'macro-deck', col: 3, row: 2 },
      { id: 'g-cpu', widget: 'cpu-matrix', col: 4, row: 1 },
      { id: 'g-obs', widget: 'obs-controller', col: 4, row: 1 },
      { id: 'g-np', widget: 'now-playing', col: 4, row: 1 },
    ],
  },
  {
    id: 'audio',
    label: 'Audio',
    icon: '♫',
    tiles: [
      { id: 'a-np', widget: 'now-playing', col: 4, row: 2 },
      { id: 'a-mixer', widget: 'sonora-mixer', col: 4, row: 2 },
      { id: 'a-sound', widget: 'soundpad-ambient', col: 4, row: 2 },
      { id: 'a-viz', widget: 'audio-viz', col: 6, row: 1 },
      { id: 'a-hw', widget: 'display-controls', col: 6, row: 1 },
    ],
  },
  {
    id: 'deck',
    label: 'Deck',
    icon: '⊞',
    tiles: [
      { id: 'd-deck', widget: 'macro-deck', col: 8, row: 2 },
      { id: 'd-home', widget: 'smart-home', col: 4, row: 2 },
      { id: 'd-obs', widget: 'obs-controller', col: 4, row: 1 },
      { id: 'd-snip', widget: 'clipboard-snippets', col: 4, row: 1 },
      { id: 'd-custom', widget: 'custom-slot', col: 4, row: 1 },
    ],
  },
];

export const WIDGET_CATALOG = [
  // PC & Display (9)
  { id: 'display-controls', name: 'Display Controls', category: 'PC & Display', icon: '◐', desc: 'Backlight, brightness, contrast, white balance, overdrive & menu controls.', col: 4, row: 2 },
  { id: 'cpu-matrix', name: 'CPU & Memory', category: 'PC & Display', icon: '◈', desc: 'Live load sparkline, per-core bars, clock speed, and RAM usage.', col: 4, row: 1 },
  { id: 'gpu-radar', name: 'GPU', category: 'PC & Display', icon: '▤', desc: 'GPU load, VRAM, wattage, temperature, and fan speed.', col: 4, row: 1 },
  { id: 'thermals-fans', name: 'Thermals, Fans & Peaks', category: 'PC & Display', icon: '🌡', desc: 'Live CPU/GPU thermal curve, chassis/GPU fan speeds, sensor source, and session peaks.', col: 4, row: 2 },
  { id: 'win-quick-controls', name: 'Quick Controls', category: 'PC & Display', icon: '⚙', desc: 'One-tap Windows 11 tools, mic/speaker mute, circadian sync, display flip, and lean mode.', col: 4, row: 2 },
  { id: 'health-score', name: 'PC Health', category: 'PC & Display', icon: '✚', desc: '0–100 health gauge across thermals, storage, memory, and network.', col: 4, row: 2 },
  { id: 'smart-storage', name: 'Storage', category: 'PC & Display', icon: '⛁', desc: 'Drive capacity, free space, health status, and read/write speed.', col: 4, row: 1 },
  { id: 'network-quality', name: 'Network', category: 'PC & Display', icon: '⇅', desc: 'Ping latency, jitter, packet loss, and live download/upload rates.', col: 4, row: 1 },
  { id: 'process-watchdog', name: 'Top Processes', category: 'PC & Display', icon: '≡', desc: 'Highest CPU/RAM processes with two-tap End button.', col: 4, row: 1 },

  // Audio & Media (4)
  { id: 'now-playing', name: 'Now Playing', category: 'Audio & Media', icon: '♪', desc: 'Windows media session with album art, progress, and playback buttons.', col: 4, row: 2 },
  { id: 'sonora-mixer', name: 'Audio Mixer', category: 'Audio & Media', icon: '🎚', desc: 'Master volume, speaker/mic mute, and per-app audio sliders.', col: 4, row: 2 },
  { id: 'soundpad-ambient', name: 'Soundboard & Focus Audio', category: 'Audio & Media', icon: '🔊', desc: 'Procedural rain/brown/pink/vinyl/drone mixer + 8-pad soundboard.', col: 4, row: 2 },
  { id: 'audio-viz', name: 'Ambient Visualizer', category: 'Audio & Media', icon: '∿', desc: 'Decorative spectrum, oscilloscope, and vectorscope animations.', col: 6, row: 1 },

  // Desk & Productivity (10)
  { id: 'big-clock', name: 'Clock Face (4 styles)', category: 'Desk & Productivity', icon: '◷', desc: 'Switch between Digital, Analog dial, Flip cards, and Day % progress.', col: 3, row: 2 },
  { id: 'todo-checklist', name: 'Tasks & Daily Habits', category: 'Desk & Productivity', icon: '☑', desc: 'Quick checklist with pinning plus auto-resetting daily habit counters.', col: 3, row: 2 },
  { id: 'chrono-timers', name: 'Stopwatch, Timers & Pomodoro', category: 'Desk & Productivity', icon: '⏱', desc: 'Concurrent countdowns, 0.1s lap stopwatch, and Pomodoro sprint cycle.', col: 3, row: 2 },
  { id: 'clipboard-snippets', name: 'Snippets & Clipboard', category: 'Desk & Productivity', icon: '📋', desc: 'One-tap copy board for symbols, dev commands, and saved text snippets.', col: 3, row: 2 },
  { id: 'ics-calendar', name: 'Agenda & Quick Reminders', category: 'Desk & Productivity', icon: '📅', desc: 'Add local timed reminders right on the strip alongside synced ICS events.', col: 4, row: 1 },
  { id: 'quick-calc', name: 'Calculator & Unit Converter', category: 'Desk & Productivity', icon: '🧮', desc: 'Touch keypad calculator with history tape and instant unit/hex converter.', col: 4, row: 2 },
  { id: 'focus-notes', name: 'Focus Sprint & Scratchpad', category: 'Desk & Productivity', icon: '✎', desc: 'Simple 15/25/50 min focus timer paired with persistent quick notes.', col: 6, row: 1 },
  { id: 'countdowns', name: 'Countdowns', category: 'Desk & Productivity', icon: '⏳', desc: 'Days until launches, trips, and birthdays with a big hero number.', col: 4, row: 1 },
  { id: 'break-buddy', name: 'Break Buddy & Breathing', category: 'Desk & Productivity', icon: '🌿', desc: 'Eye, stretch, and water reminders that log your habits, plus guided breathing.', col: 3, row: 2 },
  { id: 'tally-counters', name: 'Counters & Stream Tallies', category: 'Desk & Productivity', icon: '🔢', desc: 'Big touch counters (Wins, Deaths, Coffee…) synced to OBS .txt files.', col: 4, row: 1 },

  // Feeds & Weather (5)
  { id: 'world-clocks-planner', name: 'World Clock & Time Slider', category: 'Feeds & Weather', icon: '🌐', desc: 'Compare time zones with work-hours badges and a ±12h meeting slider.', col: 4, row: 2 },
  { id: 'world-weather', name: 'Weather Forecast', category: 'Feeds & Weather', icon: '⛅', desc: 'Current conditions, feels-like, wind, and 3-day outlook via Open-Meteo.', col: 6, row: 1 },
  { id: 'air-daylight', name: 'Air Quality & Daylight Arc', category: 'Feeds & Weather', icon: '☀', desc: 'Live US AQI, PM2.5, UV index, and sunrise-to-sunset daylight arc.', col: 6, row: 1 },
  { id: 'market-ticker', name: 'Crypto Ticker', category: 'Feeds & Weather', icon: '₿', desc: 'Live coin prices, 24h change, and 7-day sparklines (CoinGecko, no key).', col: 4, row: 1 },
  { id: 'live-feeds', name: 'Steam Deals & Tech News', category: 'Feeds & Weather', icon: '📰', desc: 'Live Steam specials, Hacker News top stories, and custom RSS/Atom feeds.', col: 4, row: 2 },

  // Fun & Ambient (3)
  { id: 'photo-frame', name: 'Photo Frame', category: 'Fun & Ambient', icon: '🖼', desc: 'Slideshow of your own pictures with shuffle, speed, and smooth fades.', col: 6, row: 2 },
  { id: 'ambient-canvas', name: 'Interactive Ambient Art', category: 'Fun & Ambient', icon: '✦', desc: '5 touch-reactive canvas scenes with a 2560×720 full-screen takeover.', col: 4, row: 2 },
  { id: 'desk-arcade', name: 'Desk Toys & Mini-Games', category: 'Fun & Ambient', icon: '🎮', desc: 'Coin flip, dice roller, quick picker, reflex tester, and Brick Breaker.', col: 4, row: 2 },

  // Streaming & Smart Home (3 built-in + custom)
  { id: 'macro-deck', name: 'Deck', category: 'Streaming & Smart Home', icon: '⊞', desc: 'Multi-page touch buttons for presets, apps, OBS, lights, and webhooks.', col: 8, row: 2 },
  { id: 'obs-controller', name: 'OBS Studio', category: 'Streaming & Smart Home', icon: '◉', desc: 'Go live, record, save replay buffer, and switch OBS scenes.', col: 4, row: 1 },
  { id: 'smart-home', name: 'Home Assistant', category: 'Streaming & Smart Home', icon: '⌂', desc: 'Toggle lights, plugs, and scenes or read live sensors from Home Assistant.', col: 4, row: 2 },
  { id: 'custom-slot', name: 'Custom Widget', category: 'Streaming & Smart Home', icon: '🧩', desc: 'Sandboxed slot for your own HTML/JS or .icuewidget mini-apps.', col: 4, row: 1 },
];

export const DECK_TEMPLATES = [
  {
    id: 'tpl-win-desk',
    name: 'Windows & Desk',
    tiles: [
      { label: 'Lock PC', icon: '🔒', color: '#64748b', action: { type: 'system', command: 'lock' } },
      { label: 'Snip', icon: '✂', color: '#22d3ee', action: { type: 'system', command: 'screenshot' } },
      { label: 'Task Mgr', icon: '▤', color: '#10b981', action: { type: 'system', command: 'task-manager' } },
      { label: 'Explorer', icon: '📁', color: '#f59e0b', action: { type: 'system', command: 'file-explorer' } },
      { label: 'Calc', icon: '🧮', color: '#8b5cf6', action: { type: 'system', command: 'calculator' } },
      { label: 'Display', icon: '🖥', color: '#38bdf8', action: { type: 'system', command: 'display-settings' } },
      { label: 'Sound', icon: '🔊', color: '#ec4899', action: { type: 'system', command: 'sound-settings' } },
      { label: 'DND', icon: '🌙', color: '#6366f1', action: { type: 'system', command: 'focus-assist' } },
    ],
  },
  {
    id: 'tpl-media-display',
    name: 'Media & Display',
    tiles: [
      { label: 'Prev', icon: '⏮', color: '#38bdf8', action: { type: 'media', command: 'prev' } },
      { label: 'Play/Pause', icon: '⏯', color: '#10b981', action: { type: 'media', command: 'toggle' } },
      { label: 'Next', icon: '⏭', color: '#38bdf8', action: { type: 'media', command: 'next' } },
      { label: 'Mic Mute', icon: '🎙', color: '#f43f5e', action: { type: 'mic-mute' } },
      { label: 'Vol -10', icon: '🔉', color: '#94a3b8', action: { type: 'volume', delta: -10 } },
      { label: 'Vol +10', icon: '🔊', color: '#f59e0b', action: { type: 'volume', delta: 10 } },
      { label: 'Warm 4200K', icon: '🌅', color: '#fb923c', action: { type: 'kelvin', kelvin: 4200 } },
      { label: 'Screen Off', icon: '⏻', color: '#64748b', action: { type: 'blank' } },
    ],
  },
  {
    id: 'tpl-obs',
    name: 'OBS Broadcast',
    tiles: [
      { label: 'Go Live', icon: '●', color: '#f43f5e', action: { type: 'obs', command: 'toggle-stream' } },
      { label: 'Record', icon: '⏺', color: '#ef4444', action: { type: 'obs', command: 'toggle-record' } },
      { label: 'Save Clip', icon: '💾', color: '#10b981', action: { type: 'obs', command: 'save-replay' } },
      { label: 'Mic Mute', icon: '🎙', color: '#f59e0b', action: { type: 'mic-mute' } },
      { label: 'Gaming', icon: '⚡', color: '#eab308', action: { type: 'preset', preset: 'competitive-gaming' } },
      { label: 'Deep Work', icon: '◐', color: '#38bdf8', action: { type: 'preset', preset: 'deep-work' } },
    ],
  },
  {
    id: 'tpl-launchpad',
    name: 'App Launchpad',
    tiles: [
      { label: 'Steam', icon: '🎮', color: '#38bdf8', action: { type: 'url', url: 'steam://open/main' } },
      { label: 'Discord', icon: '💬', color: '#6366f1', action: { type: 'url', url: 'discord://' } },
      { label: 'Spotify', icon: '♫', color: '#10b981', action: { type: 'url', url: 'spotify:' } },
      { label: 'Mixer', icon: '🎚', color: '#f59e0b', action: { type: 'system', command: 'volume-mixer' } },
      { label: 'Night Light', icon: '🌆', color: '#fb923c', action: { type: 'system', command: 'night-light' } },
      { label: 'Report', icon: '📊', color: '#14b8a6', action: { type: 'health-report' } },
    ],
  },
];

export const THEMES = [
  { id: 'obsidian-ember', label: 'Obsidian Ember' },
  { id: 'cyber-yellow', label: 'Corsair Yellow' },
  { id: 'sonora-champagne', label: 'Champagne' },
  { id: 'lcars-tactical', label: 'Amber Console' },
  { id: 'arctic-daylight', label: 'Arctic Daylight' },
  { id: 'phosphor-crt', label: 'Phosphor Green' },
  { id: 'catppuccin-mocha', label: 'Catppuccin Mocha' },
  { id: 'custom-studio', label: 'Custom' },
];
