# Python Alarm Clock (ChronoPulse)

A zero-dependency Python web application combining an **Alarm Clock**, **Countdown Timer**, **Stopwatch**, **World Clock**, and **Pomodoro Focus Timer** in one clean interface, backed by SQLite and a background Python alarm watcher.

## Features

- **Multiple Labeled Alarms**: One-time or recurring weekday schedules (Mon–Sun), enable/disable toggles, and configurable snooze duration.
- **Built-in & Custom Alarm Audio**: 4 synthesized Web Audio tones (*Classic Bell*, *Digital Beep*, *Gentle Chime*, *Radar Pulse*) with instant preview **plus** custom `.mp3`/`.wav`/`.ogg`/`.m4a` sound upload.
- **Background Alarm Watcher**: Server-side watcher continuously monitors due alarms and triggers ringing overlays plus optional native desktop notifications (`notify-send`).
- **Countdown Timer**: Circular SVG progress ring, quick presets (1m–30m), custom H:M:S input, and selectable completion tone.
- **Stopwatch with Laps**: Centisecond precision with lap splits and automatic fastest/slowest lap highlighting.
- **World Clock**: Live multi-timezone clock grid persisted in SQLite with easy city/timezone management.
- **Pomodoro Focus Mode**: Customizable Focus / Short Break / Long Break cycles with automatic break transitions and session counter.
- **12H / 24H & Dark / Light Mode**: Instant toggle saved in your browser.

## Quick Start

Requires **Python 3.10+** (no third-party packages required).

```bash
git clone https://github.com/kolawolebrain9-pixel/python-alarm-clock.git
cd python-alarm-clock
python3 app.py
```

Opens at `http://127.0.0.1:8002`.

## Running Tests

```bash
python3 -m unittest discover -s tests -v
```
