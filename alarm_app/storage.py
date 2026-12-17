"""SQLite storage and scheduling logic for alarms, custom sounds, and world clock cities."""

from __future__ import annotations

import json
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, Iterator

VALID_DAYS = ("mon", "tue", "wed", "thu", "fri", "sat", "sun")
BUILTIN_TONES = ("classic_bell", "warm_marimba", "digital_pulse", "soft_dawn")
DEFAULT_WORLD_CITIES = [
    ("Lagos", "Africa/Lagos"),
    ("London", "Europe/London"),
    ("New York", "America/New_York"),
    ("Tokyo", "Asia/Tokyo"),
    ("Zurich", "Europe/Zurich"),
]


def _now_iso() -> str:
    return datetime.now().replace(microsecond=0).isoformat()


def normalize_time_hm(raw: str) -> str:
    parts = raw.strip().split(":")
    if len(parts) < 2:
        raise ValueError("Time must be in HH:MM format.")
    hour = int(parts[0])
    minute = int(parts[1])
    if not (0 <= hour <= 23 and 0 <= minute <= 59):
        raise ValueError("Hour must be 00–23 and minute must be 00–59.")
    return f"{hour:02d}:{minute:02d}"


def normalize_days(raw: Any) -> list[str]:
    if not raw:
        return []
    if isinstance(raw, str):
        items = raw.split(",")
    elif isinstance(raw, list):
        items = [str(d) for d in raw]
    else:
        return []
    seen: set[str] = set()
    result: list[str] = []
    for item in items:
        d = item.strip().lower()[:3]
        if d in VALID_DAYS and d not in seen:
            seen.add(d)
            result.append(d)
    return result


def compute_next_trigger(
    time_hm: str,
    days: list[str],
    now: datetime | None = None,
) -> datetime:
    """Calculate the next trigger datetime for an alarm."""
    ref = (now or datetime.now()).replace(second=0, microsecond=0)
    hour, minute = (int(x) for x in time_hm.split(":"))
    candidate = ref.replace(hour=hour, minute=minute)

    if not days:
        if candidate <= ref:
            candidate += timedelta(days=1)
        return candidate

    day_indices = {VALID_DAYS.index(d) for d in days}
    for offset in range(0, 8):
        dt = candidate + timedelta(days=offset)
        if dt.weekday() in day_indices and dt > ref:
            return dt
    return candidate + timedelta(days=7)


class AlarmStore:
    """Thread-safe SQLite store for alarms, custom audio files, and world clock cities."""

    def __init__(self, db_path: str | Path = "data/alarms.db") -> None:
        self.db_path = Path(db_path)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self.sounds_dir = self.db_path.parent / "sounds"
        self.sounds_dir.mkdir(parents=True, exist_ok=True)
        self._init_db()

    @contextmanager
    def _connect(self) -> Iterator[sqlite3.Connection]:
        conn = sqlite3.connect(str(self.db_path))
        conn.row_factory = sqlite3.Row
        try:
            with conn:
                yield conn
        finally:
            conn.close()

    def _init_db(self) -> None:
        with self._connect() as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS alarms (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    label TEXT NOT NULL DEFAULT 'Alarm',
                    time_hm TEXT NOT NULL,
                    days_json TEXT NOT NULL DEFAULT '[]',
                    tone TEXT NOT NULL DEFAULT 'classic_bell',
                    snooze_minutes INTEGER NOT NULL DEFAULT 5,
                    fade_in INTEGER NOT NULL DEFAULT 1,
                    enabled INTEGER NOT NULL DEFAULT 1,
                    ringing INTEGER NOT NULL DEFAULT 0,
                    snoozed_until TEXT,
                    last_triggered_key TEXT,
                    created_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS sounds (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    name TEXT NOT NULL,
                    filename TEXT NOT NULL UNIQUE,
                    content_type TEXT NOT NULL,
                    created_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS world_cities (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    label TEXT NOT NULL,
                    timezone TEXT NOT NULL UNIQUE
                );
                """
            )
            cols = {r["name"] for r in conn.execute("PRAGMA table_info(alarms)").fetchall()}
            if "fade_in" not in cols:
                conn.execute("ALTER TABLE alarms ADD COLUMN fade_in INTEGER NOT NULL DEFAULT 1")

            count = conn.execute("SELECT COUNT(*) FROM world_cities").fetchone()[0]
            if count == 0:
                for label, tz in DEFAULT_WORLD_CITIES:
                    conn.execute(
                        "INSERT OR IGNORE INTO world_cities (label, timezone) VALUES (?, ?)",
                        (label, tz),
                    )

    def _serialize_alarm(self, row: sqlite3.Row, now: datetime | None = None) -> dict[str, Any]:
        days = json.loads(row["days_json"]) if row["days_json"] else []
        ref = now or datetime.now()
        if row["snoozed_until"]:
            next_at = row["snoozed_until"]
        elif row["enabled"]:
            next_at = compute_next_trigger(row["time_hm"], days, now=ref).strftime(
                "%Y-%m-%dT%H:%M"
            )
        else:
            next_at = None

        return {
            "id": row["id"],
            "label": row["label"],
            "time_hm": row["time_hm"],
            "days": days,
            "tone": row["tone"],
            "snooze_minutes": row["snooze_minutes"],
            "fade_in": bool(row["fade_in"]),
            "enabled": bool(row["enabled"]),
            "ringing": bool(row["ringing"]),
            "snoozed_until": row["snoozed_until"],
            "next_trigger": next_at,
            "created_at": row["created_at"],
        }

    # ── Alarms CRUD ─────────────────────────────────────────────────────────

    def list_alarms(self) -> list[dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute("SELECT * FROM alarms ORDER BY time_hm ASC, id ASC").fetchall()
            return [self._serialize_alarm(r) for r in rows]

    def get_alarm(self, alarm_id: int) -> dict[str, Any] | None:
        with self._connect() as conn:
            row = conn.execute("SELECT * FROM alarms WHERE id = ?", (alarm_id,)).fetchone()
            return self._serialize_alarm(row) if row else None

    def create_alarm(self, data: dict[str, Any]) -> dict[str, Any]:
        time_hm = normalize_time_hm(str(data.get("time_hm", "")))
        label = str(data.get("label", "Alarm")).strip() or "Alarm"
        days = normalize_days(data.get("days"))
        tone = str(data.get("tone", "classic_bell")).strip() or "classic_bell"
        snooze_minutes = max(1, min(60, int(data.get("snooze_minutes", 5))))
        fade_in = 1 if data.get("fade_in", True) else 0
        enabled = 1 if data.get("enabled", True) else 0
        now = _now_iso()

        with self._connect() as conn:
            cur = conn.execute(
                """
                INSERT INTO alarms (
                    label, time_hm, days_json, tone, snooze_minutes, fade_in, enabled, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (label, time_hm, json.dumps(days), tone, snooze_minutes, fade_in, enabled, now),
            )
            alarm_id = cur.lastrowid

        alarm = self.get_alarm(alarm_id)
        assert alarm is not None
        return alarm

    def update_alarm(self, alarm_id: int, data: dict[str, Any]) -> dict[str, Any] | None:
        existing = self.get_alarm(alarm_id)
        if not existing:
            return None

        time_hm = (
            normalize_time_hm(str(data["time_hm"]))
            if "time_hm" in data and data["time_hm"] is not None
            else existing["time_hm"]
        )
        label = (
            (str(data["label"]).strip() or "Alarm")
            if "label" in data and data["label"] is not None
            else existing["label"]
        )
        days = (
            normalize_days(data["days"])
            if "days" in data and data["days"] is not None
            else existing["days"]
        )
        tone = (
            (str(data["tone"]).strip() or "classic_bell")
            if "tone" in data and data["tone"] is not None
            else existing["tone"]
        )
        snooze_minutes = (
            max(1, min(60, int(data["snooze_minutes"])))
            if "snooze_minutes" in data and data["snooze_minutes"] is not None
            else existing["snooze_minutes"]
        )
        fade_in = (
            int(bool(data["fade_in"]))
            if "fade_in" in data and data["fade_in"] is not None
            else int(existing["fade_in"])
        )
        enabled = (
            int(bool(data["enabled"]))
            if "enabled" in data and data["enabled"] is not None
            else int(existing["enabled"])
        )

        reset_trigger = (not enabled) or ("time_hm" in data) or ("days" in data)

        with self._connect() as conn:
            if reset_trigger:
                conn.execute(
                    """
                    UPDATE alarms
                    SET label = ?, time_hm = ?, days_json = ?, tone = ?,
                        snooze_minutes = ?, fade_in = ?, enabled = ?, ringing = 0,
                        snoozed_until = NULL, last_triggered_key = NULL
                    WHERE id = ?
                    """,
                    (label, time_hm, json.dumps(days), tone, snooze_minutes, fade_in, enabled, alarm_id),
                )
            else:
                conn.execute(
                    """
                    UPDATE alarms
                    SET label = ?, time_hm = ?, days_json = ?, tone = ?,
                        snooze_minutes = ?, fade_in = ?, enabled = ?
                    WHERE id = ?
                    """,
                    (label, time_hm, json.dumps(days), tone, snooze_minutes, fade_in, enabled, alarm_id),
                )

        return self.get_alarm(alarm_id)

    def delete_alarm(self, alarm_id: int) -> bool:
        with self._connect() as conn:
            cur = conn.execute("DELETE FROM alarms WHERE id = ?", (alarm_id,))
            return cur.rowcount > 0

    # ── Alarm Evaluation, Snooze & Dismiss ──────────────────────────────────

    def check_due_alarms(self, now: datetime | None = None) -> list[dict[str, Any]]:
        """Evaluate enabled alarms against `now`, mark newly due alarms as ringing, and return all ringing alarms."""
        ref = now or datetime.now()
        hm_now = ref.strftime("%H:%M")
        day_now = VALID_DAYS[ref.weekday()]
        minute_key = ref.strftime("%Y-%m-%dT%H:%M")

        with self._connect() as conn:
            rows = conn.execute("SELECT * FROM alarms WHERE enabled = 1").fetchall()
            for row in rows:
                should_ring = False
                if row["snoozed_until"] and row["snoozed_until"] <= minute_key:
                    should_ring = True
                elif (
                    row["time_hm"] == hm_now
                    and row["last_triggered_key"] != minute_key
                    and not row["ringing"]
                ):
                    days = json.loads(row["days_json"]) if row["days_json"] else []
                    if not days or day_now in days:
                        should_ring = True

                if should_ring:
                    conn.execute(
                        """
                        UPDATE alarms
                        SET ringing = 1, snoozed_until = NULL, last_triggered_key = ?
                        WHERE id = ?
                        """,
                        (minute_key, row["id"]),
                    )

            ringing_rows = conn.execute(
                "SELECT * FROM alarms WHERE ringing = 1 ORDER BY id ASC"
            ).fetchall()
            return [self._serialize_alarm(r, now=ref) for r in ringing_rows]

    def snooze_alarm(
        self, alarm_id: int, minutes: int | None = None, now: datetime | None = None
    ) -> dict[str, Any] | None:
        alarm = self.get_alarm(alarm_id)
        if not alarm:
            return None
        mins = max(1, int(minutes if minutes is not None else alarm["snooze_minutes"]))
        until = ((now or datetime.now()) + timedelta(minutes=mins)).strftime("%Y-%m-%dT%H:%M")
        with self._connect() as conn:
            conn.execute(
                "UPDATE alarms SET ringing = 0, snoozed_until = ? WHERE id = ?",
                (until, alarm_id),
            )
        return self.get_alarm(alarm_id)

    def dismiss_alarm(self, alarm_id: int) -> dict[str, Any] | None:
        alarm = self.get_alarm(alarm_id)
        if not alarm:
            return None
        keep_enabled = 1 if alarm["days"] else 0
        with self._connect() as conn:
            conn.execute(
                "UPDATE alarms SET ringing = 0, snoozed_until = NULL, enabled = ? WHERE id = ?",
                (keep_enabled, alarm_id),
            )
        return self.get_alarm(alarm_id)

    # ── Custom Sounds ───────────────────────────────────────────────────────

    def list_sounds(self) -> list[dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute("SELECT * FROM sounds ORDER BY id DESC").fetchall()
            return [
                {
                    "id": r["id"],
                    "name": r["name"],
                    "filename": r["filename"],
                    "content_type": r["content_type"],
                    "url": f"/api/sounds/{r['filename']}",
                    "created_at": r["created_at"],
                }
                for r in rows
            ]

    def save_sound(
        self, original_name: str, data: bytes, content_type: str = "audio/mpeg"
    ) -> dict[str, Any]:
        ext = Path(original_name).suffix.lower()
        if ext not in (".mp3", ".wav", ".ogg", ".m4a"):
            raise ValueError("Only .mp3, .wav, .ogg, and .m4a audio files are supported.")
        if not data or len(data) > 15 * 1024 * 1024:
            raise ValueError("Audio file must be non-empty and under 15 MB.")

        stem = "".join(c if c.isalnum() or c in "-_" else "_" for c in Path(original_name).stem)
        stem = stem[:40] or "sound"
        stamp = datetime.now().strftime("%Y%m%d%H%M%S%f")
        filename = f"{stem}_{stamp}{ext}"
        target = self.sounds_dir / filename
        target.write_bytes(data)

        display_name = Path(original_name).stem[:60] or filename
        now = _now_iso()
        with self._connect() as conn:
            cur = conn.execute(
                "INSERT INTO sounds (name, filename, content_type, created_at) VALUES (?, ?, ?, ?)",
                (display_name, filename, content_type, now),
            )
            sid = cur.lastrowid

        return {
            "id": sid,
            "name": display_name,
            "filename": filename,
            "content_type": content_type,
            "url": f"/api/sounds/{filename}",
            "created_at": now,
        }

    def get_sound_path(self, filename: str) -> tuple[Path, str] | None:
        safe_name = Path(filename).name
        with self._connect() as conn:
            row = conn.execute(
                "SELECT filename, content_type FROM sounds WHERE filename = ?", (safe_name,)
            ).fetchone()
            if not row:
                return None
            target = (self.sounds_dir / row["filename"]).resolve()
            if not target.is_file():
                return None
            return target, row["content_type"]

    def delete_sound(self, sound_id: int) -> bool:
        with self._connect() as conn:
            row = conn.execute(
                "SELECT filename FROM sounds WHERE id = ?", (sound_id,)
            ).fetchone()
            if not row:
                return False
            target = self.sounds_dir / row["filename"]
            if target.exists():
                target.unlink()
            conn.execute("DELETE FROM sounds WHERE id = ?", (sound_id,))
            return True

    # ── World Clock Cities ──────────────────────────────────────────────────

    def list_world_cities(self) -> list[dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute("SELECT id, label, timezone FROM world_cities ORDER BY id ASC").fetchall()
            return [dict(r) for r in rows]

    def add_world_city(self, label: str, timezone: str) -> dict[str, Any]:
        clean_label = label.strip()
        clean_tz = timezone.strip()
        if not clean_label or not clean_tz:
            raise ValueError("City label and IANA timezone are required.")
        with self._connect() as conn:
            try:
                cur = conn.execute(
                    "INSERT INTO world_cities (label, timezone) VALUES (?, ?)",
                    (clean_label, clean_tz),
                )
            except sqlite3.IntegrityError as exc:
                raise ValueError(f"Timezone '{clean_tz}' is already added.") from exc
            return {"id": cur.lastrowid, "label": clean_label, "timezone": clean_tz}

    def delete_world_city(self, city_id: int) -> bool:
        with self._connect() as conn:
            cur = conn.execute("DELETE FROM world_cities WHERE id = ?", (city_id,))
            return cur.rowcount > 0
