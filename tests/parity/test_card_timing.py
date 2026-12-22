# -*- coding: utf-8 -*-
"""片头/片尾卡片：后端时间窗口与 ASS 导出回归。
前端 card-timing.js 的时间语义须与此文件对拍一致。"""
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.join(ROOT, "backend"))
import server  # noqa: E402


def _project(intro=None, outro=None, duration=60, mode="karaoke"):
    p = {"mode": mode, "duration": duration, "subtitles": []}
    if intro is not None:
        p["intro"] = intro
    if outro is not None:
        p["outro"] = outro
    return p


def test_intro_window_from_zero():
    card, start, end, visible = server.card_window(
        _project(intro={"enabled": True, "text": "歌名", "duration": 3}), "intro")
    assert start == 0.0 and end == 3.0 and visible


def test_outro_window_from_end():
    _, start, end, visible = server.card_window(
        _project(outro={"enabled": True, "text": "感谢观看", "duration": 2}), "outro")
    assert start == 58.0 and end == 60.0 and visible


def test_disabled_or_empty_not_visible():
    _, _, _, v1 = server.card_window(_project(intro={"enabled": False, "text": "x"}), "intro")
    _, _, _, v2 = server.card_window(_project(intro={"enabled": True, "text": "   "}), "intro")
    assert not v1 and not v2


def test_duration_falls_back_to_subtitle_end():
    p = {"mode": "karaoke", "subtitles": [{"start": 0, "end": 12.5}],
         "outro": {"enabled": True, "text": "尾部", "duration": 2}}
    _, start, end, visible = server.card_window(p, "outro")
    assert start == 10.5 and end == 12.5 and visible


def test_dialogue_has_single_override_braces_and_fad():
    p = _project(intro={"enabled": True, "text": "第一行\n第二行", "duration": 3,
                        "fade": 0.5, "fontSize": 64, "position": "center"})
    line = server.card_dialogue(p, "intro", 1920, 1080).strip()
    assert line.startswith("Dialogue: 0,")
    assert "{\\an5\\pos(960,540)" in line
    assert "\\fad(500,500)" in line
    assert "\\N" in line              # 多行用 ASS \N
    assert "{{" not in line and "}}{" not in line   # 不能出现嵌套花括号


def test_dialogue_color_respects_green_export():
    p = _project(intro={"enabled": True, "text": "标题", "duration": 3, "color": "#ffffff"})
    normal = server.card_dialogue(p, "intro", 1920, 1080)
    green = server.card_dialogue(p, "intro", 1920, 1080, green=True)
    assert "\\1c&H00ffffff" in normal
    assert "\\1c&H0044FFFF" in green
