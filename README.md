# Takt — Braun-Inspired Alarm Clock & Timepiece

An industrial-design timepiece web application built with **FastAPI**, **Pydantic v2**, **SQLite**, and a **Braun / Dieter Rams** inspired matte-stone & signal-orange interface.

## Features

- **Dual Hardware Timepiece**: Live sweeping SVG analog dial paired with a tabular digital readout, armed-alarm LED indicator, 12H/24H toggle, and **Nightstand Fullscreen Mode**.
- **Alarms with Gentle Fade-In**: Multiple labeled alarms with M–S weekday schedules, configurable snooze, 4 synthesized Web Audio tones (*Classic Bell*, *Warm Marimba*, *Digital Pulse*, *Soft Dawn*), custom `.mp3`/`.wav`/`.ogg`/`.m4a` upload, and background desktop alert watcher.
- **Countdown Timer**: Circular SVG progress ring, quick presets (1m–30m), H/M/S inputs, and selectable tone.
- **Chronograph Stopwatch**: Centisecond precision with lap splits and fastest/slowest lap highlights.
- **World Clock**: Multi-timezone grid with live Daylight/Night badges.
- **Pomodoro Timer**: Focus / Short Break / Long Break cycles with visual 4-dot cycle tracking.

## Quick Start

```bash
git clone https://github.com/kolawolebrain9-pixel/python-alarm-clock.git
cd python-alarm-clock
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
.venv/bin/python app.py
```

Opens at `http://127.0.0.1:8002` (API docs at `http://127.0.0.1:8002/docs`).

## Running Tests

```bash
.venv/bin/pytest -v
```
