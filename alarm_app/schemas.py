"""Pydantic v2 request schemas for Takt Alarm Clock API."""

from __future__ import annotations

from pydantic import BaseModel, Field


class AlarmCreate(BaseModel):
    label: str = Field(default="Alarm", max_length=100)
    time_hm: str = Field(..., min_length=4, max_length=5)
    days: list[str] | str = Field(default_factory=list)
    tone: str = "classic_bell"
    snooze_minutes: int = Field(default=5, ge=1, le=60)
    fade_in: bool = True
    enabled: bool = True


class AlarmUpdate(BaseModel):
    label: str | None = Field(default=None, max_length=100)
    time_hm: str | None = Field(default=None, min_length=4, max_length=5)
    days: list[str] | str | None = None
    tone: str | None = None
    snooze_minutes: int | None = Field(default=None, ge=1, le=60)
    fade_in: bool | None = None
    enabled: bool | None = None


class SnoozeRequest(BaseModel):
    minutes: int | None = Field(default=None, ge=1, le=120)


class SoundUploadRequest(BaseModel):
    filename: str = Field(..., min_length=1, max_length=120)
    content_type: str = "audio/mpeg"
    data_base64: str = Field(..., min_length=1)


class WorldCityCreate(BaseModel):
    label: str = Field(..., min_length=1, max_length=60)
    timezone: str = Field(..., min_length=2, max_length=80)
