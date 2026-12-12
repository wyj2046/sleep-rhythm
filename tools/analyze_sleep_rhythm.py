#!/usr/bin/env python3
"""Analyze exports from the sleep-rhythm web app.

The app stores entries in browser localStorage and exports either JSON or CSV.
This script keeps the app's own night-time normalization and drift rules, then
adds higher-level summaries that are useful after a few weeks of tracking.
"""

from __future__ import annotations

import argparse
import csv
import json
import math
import statistics
from collections import Counter, defaultdict
from dataclasses import dataclass, field, replace
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any, Iterable


DEFAULT_SETTINGS = {
    "targetBed": "23:00",
    "targetWake": "07:00",
    "driftThreshold": 30,
}

APP_JSON_GLOB = "sleep-rhythm-*.json"
APP_CSV_GLOB = "sleep-rhythm-*.csv"


@dataclass(frozen=True)
class Target:
    bed: str
    wake: str
    threshold: float


@dataclass
class RawEntry:
    id: str
    date: str
    bed_time: str
    wake_time: str
    tags: list[str] = field(default_factory=list)
    note: str = ""
    updated_at: str = ""
    target_snapshot: Target | None = None
    bed_time_kind: str = "unspecified"


@dataclass
class EntryAnalysis:
    raw: RawEntry
    day: date
    weekday: int
    bed_norm: int
    wake_norm: int
    duration: int
    bed_delta: int
    wake_delta: int
    midpoint: float
    midpoint_delta: float
    target: Target
    reason_minutes: dict[str, int]

    @property
    def stable(self) -> bool:
        return not self.reason_minutes

    @property
    def reasons(self) -> list[str]:
        labels = {
            "late-bed": f"就寝比目标晚 {format_delta(self.bed_delta)}",
            "late-wake": f"离床比目标晚 {format_delta(self.wake_delta)}",
            "short-sleep": "记录时段不足 6 小时",
        }
        return [labels[key] for key in self.reason_minutes]


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Analyze sleep-rhythm JSON/CSV exports and write a Markdown report."
    )
    parser.add_argument(
        "files",
        nargs="*",
        type=Path,
        help="Export files to analyze. Selects the largest non-empty export, breaking ties by modification time.",
    )
    parser.add_argument(
        "--output",
        "-o",
        type=Path,
        default=Path("sleep_insights.md"),
        help="Markdown report path. Defaults to ./sleep_insights.md.",
    )
    parser.add_argument("--target-bed", help="Override bedtime for all dates, e.g. 23:00.")
    parser.add_argument("--target-wake", help="Override wake time for all dates, e.g. 07:00.")
    parser.add_argument(
        "--threshold",
        type=int,
        default=None,
        help="Override the drift threshold in minutes for all dates.",
    )
    args = parser.parse_args()
    for value in (args.target_bed, args.target_wake):
        if value is not None and not is_time(value):
            parser.error("Target times must use HH:MM in 24-hour format.")
    if args.threshold is not None and args.threshold <= 0:
        parser.error("Threshold must be positive.")
    return args


def main() -> int:
    args = parse_args()
    candidates = args.files or discover_exports()
    if not candidates:
        print("No sleep-rhythm export files found.")
        print("Open the web app in the browser you use for tracking, click Export JSON, then run this again.")
        return 2

    exports = [load_export(path) for path in candidates]
    exports = [item for item in exports if item["entries"]]
    if not exports:
        print("Found export files, but none contain records:")
        for path in candidates:
            print(f"- {path}")
        print("Please export JSON from the browser/profile where you entered the 20+ days of records.")
        return 2

    chosen = max(exports, key=lambda item: (len(item["entries"]), item["mtime"], str(item["path"])))
    settings = chosen["settings"]
    overrides = {"bed": args.target_bed, "wake": args.target_wake, "threshold": args.threshold}
    overrides = {key: value for key, value in overrides.items() if value is not None}
    entries = dedupe_by_date(chosen["entries"])
    analyzed = analyze(entries, settings, overrides=overrides)
    report = build_report(chosen["path"], analyzed, settings, overrides=overrides)
    args.output.write_text(report, encoding="utf-8")
    print(f"Wrote {args.output.resolve()}")
    print(f"Analyzed {len(analyzed)} records from {chosen['path']}")
    return 0


def discover_exports() -> list[Path]:
    roots = [Path.cwd(), Path.home() / "Downloads"]
    seen: set[Path] = set()
    results: list[Path] = []
    for root in roots:
        if not root.exists():
            continue
        for pattern in (APP_JSON_GLOB, APP_CSV_GLOB):
            for path in root.glob(pattern):
                resolved = path.resolve()
                if resolved not in seen:
                    seen.add(resolved)
                    results.append(resolved)
    return sorted(results, key=lambda path: path.stat().st_mtime)


def load_export(path: Path) -> dict[str, Any]:
    suffix = path.suffix.lower()
    if suffix == ".json":
        payload = json.loads(path.read_text(encoding="utf-8-sig"))
        entries = [normalize_json_entry(entry) for entry in payload.get("entries", [])]
        entries = [entry for entry in entries if entry]
        settings = payload["settings"] if isinstance(payload.get("settings"), dict) else {}
    elif suffix == ".csv":
        entries = load_csv_entries(path)
        settings = {}
    else:
        raise ValueError(f"Unsupported file type: {path}")
    return {
        "path": path,
        "mtime": path.stat().st_mtime,
        "entries": entries,
        "settings": settings,
    }


def parse_target(config: Any) -> Target | None:
    """A partial or invalid snapshot must not mask valid target history."""
    if not isinstance(config, dict):
        return None
    bed, wake = config.get("targetBed"), config.get("targetWake")
    if not is_time(bed) or not is_time(wake):
        return None
    try:
        threshold = float(config.get("driftThreshold"))
    except (TypeError, ValueError, OverflowError):
        return None
    if not math.isfinite(threshold) or threshold <= 0:
        return None
    return Target(bed, wake, threshold)


def target_history(settings: dict[str, Any]) -> list[tuple[str, Target]]:
    history = settings.get("targetHistory")
    by_date: dict[str, Target] = {}
    if isinstance(history, list):
        for config in history:
            target = parse_target(config)
            if target and is_date(config.get("effectiveFrom")):
                by_date[config["effectiveFrom"]] = target
    # Match trend-core.js: the last valid entry on a date wins, and the
    # earliest target also covers records before the first effective date.
    if by_date:
        return sorted(by_date.items())
    fallback = parse_target(settings) or Target(
        DEFAULT_SETTINGS["targetBed"], DEFAULT_SETTINGS["targetWake"], DEFAULT_SETTINGS["driftThreshold"]
    )
    return [("", fallback)]


def normalize_json_entry(entry: dict[str, Any]) -> RawEntry | None:
    if not isinstance(entry, dict):
        return None
    entry_id = str(entry.get("id") or entry.get("date") or "")
    entry_date = str(entry.get("date") or "")
    bed_time = str(entry.get("bedTime") or entry.get("bed_time") or "")
    wake_time = str(entry.get("wakeTime") or entry.get("wake_time") or "")
    if not is_date(entry_date) or not is_time(bed_time) or not is_time(wake_time):
        return None
    tags = entry.get("tags") or []
    if not isinstance(tags, list):
        tags = []
    return RawEntry(
        id=entry_id,
        date=entry_date,
        bed_time=bed_time,
        wake_time=wake_time,
        tags=[str(tag) for tag in tags if str(tag).strip()],
        note=str(entry.get("note") or ""),
        updated_at=str(entry.get("updatedAt") or entry.get("updated_at") or ""),
        target_snapshot=parse_target(entry.get("targetSnapshot")),
        bed_time_kind=entry.get("bedTimeKind") if entry.get("bedTimeKind") in ("bed", "asleep") else "unspecified",
    )


def load_csv_entries(path: Path) -> list[RawEntry]:
    rows: list[RawEntry] = []
    with path.open("r", encoding="utf-8-sig", newline="") as handle:
        reader = csv.DictReader(handle)
        for row in reader:
            entry_date = row.get("日期") or row.get("date") or ""
            bed_time = row.get("就寝时间") or row.get("入睡时间") or row.get("bedTime") or row.get("bed_time") or ""
            wake_time = row.get("离床时间") or row.get("起床时间") or row.get("wakeTime") or row.get("wake_time") or ""
            if not is_date(entry_date) or not is_time(bed_time) or not is_time(wake_time):
                continue
            tag_text = row.get("影响因素") or row.get("tags") or ""
            tags = [tag.strip() for tag in tag_text.replace("；", ";").split(";") if tag.strip()]
            rows.append(
                RawEntry(
                    id=entry_date,
                    date=entry_date,
                    bed_time=bed_time,
                    wake_time=wake_time,
                    tags=tags,
                    note=row.get("备注") or row.get("note") or "",
                    target_snapshot=parse_target({
                        "targetBed": row.get("当日目标就寝") or row.get("targetBed"),
                        "targetWake": row.get("当日目标离床") or row.get("当日目标起床") or row.get("targetWake"),
                        "driftThreshold": row.get("延后阈值") or row.get("driftThreshold"),
                    }),
                    bed_time_kind={"上床": "bed", "估计睡着": "asleep"}.get(row.get("就寝含义"), "unspecified"),
                )
            )
    return rows


def dedupe_by_date(entries: Iterable[RawEntry]) -> list[RawEntry]:
    def timestamp(value: str) -> float:
        try:
            return datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp()
        except (ValueError, OverflowError, OSError):
            return 0

    by_day: dict[str, RawEntry] = {}
    for entry in entries:
        current = by_day.get(entry.date)
        if not current or timestamp(entry.updated_at) >= timestamp(current.updated_at):
            by_day[entry.date] = entry
    return sorted(by_day.values(), key=lambda entry: entry.date)


def interval_minutes(bed: int, wake: int) -> int:
    return wake - bed if wake >= bed else wake + 1440 - bed


def analyze(
    entries: list[RawEntry], settings: dict[str, Any], *, overrides: dict[str, Any] | None = None
) -> list[EntryAnalysis]:
    history = target_history(settings)

    analyzed: list[EntryAnalysis] = []
    for entry in entries:
        target = entry.target_snapshot or next(
            (t for start, t in reversed(history) if start <= entry.date), history[0][1]
        )
        if overrides:
            target = replace(target, **overrides)
        target_bed = normalize_night_time(target.bed, "bed")
        target_wake = normalize_night_time(target.wake, "wake")
        target_duration = interval_minutes(target_bed, target_wake)
        day = date.fromisoformat(entry.date)
        bed_norm = normalize_night_time(entry.bed_time, "bed")
        wake_norm = normalize_night_time(entry.wake_time, "wake")
        duration = interval_minutes(bed_norm, wake_norm)
        bed_delta = bed_norm - target_bed
        wake_delta = wake_norm - target_wake
        reasons: dict[str, int] = {}
        if bed_delta > target.threshold:
            reasons["late-bed"] = bed_delta
        if wake_delta > target.threshold:
            reasons["late-wake"] = wake_delta
        if duration < 6 * 60:
            reasons["short-sleep"] = duration
        analyzed.append(
            EntryAnalysis(
                raw=entry,
                day=day,
                weekday=day.weekday(),
                bed_norm=bed_norm,
                wake_norm=wake_norm,
                duration=duration,
                bed_delta=bed_delta,
                wake_delta=wake_delta,
                midpoint=bed_norm + duration / 2,
                midpoint_delta=bed_delta + (duration - target_duration) / 2,
                target=target,
                reason_minutes=reasons,
            )
        )
    return analyzed


def build_report(
    source: Path, items: list[EntryAnalysis], settings: dict[str, Any],
    *, overrides: dict[str, Any] | None = None,
) -> str:
    first = items[0].day
    last = items[-1].day
    coverage_days = (last - first).days + 1
    missing_days = coverage_days - len(items)
    anomaly_items = [item for item in items if not item.stable]
    counts = Counter(reason for item in items for reason in item.reason_minutes)
    targets = Counter(item.target for item in items)
    stable_count = len(items) - len(anomaly_items)
    enough_7h = sum(item.duration >= 7 * 60 for item in items)

    lines = [
        "# 晨昏记 · 作息回顾", "",
        f"- 数据来自 `{source}`",
        f"- {first} 至 {last}，共记录 {len(items)} 晚，覆盖 {coverage_days} 个日历日。",
        "- 就寝至离床的记录时段包含清醒时间。时间标记只用于回看，不能判断睡眠质量。",
    ]
    if missing_days:
        lines.append(f"- 期间有 {missing_days} 天缺记。统计只纳入有记录的日期。")
    if overrides:
        names = {"bed": "就寝", "wake": "离床", "threshold": "阈值（分钟）"}
        changes = "、".join(f"{names[k]} {v}" for k, v in overrides.items())
        lines.append(f"- 本次为模拟比较。命令行对全部日期指定了{changes}，其余参数沿用各晚目标。")
    if not parse_target(settings) and not target_history(settings)[0][0]:
        missing_targets = sum(not item.raw.target_snapshot for item in items)
        if missing_targets and len(overrides or {}) < 3:
            lines.append(f"- {missing_targets} 晚缺少可用目标，未指定的参数按默认值计算。")
    for target, n in targets.items():
        lines.append(
            f"- {n} 晚采用就寝 {target.bed}、离床 {target.wake}，"
            f"晚于相应目标超过 {target.threshold:g} 分钟时标记。"
        )
    lines.extend([
        "", "## 时间标记", "",
        f"- {len(anomaly_items)}/{len(items)} 晚有标记。就寝延后 {counts['late-bed']} 晚，"
        f"离床延后 {counts['late-wake']} 晚，记录时段不足 6 小时 {counts['short-sleep']} 晚。"
        "同一晚可能有多个原因。",
    ])
    lines.extend(outlier_insight(anomaly_items, items))

    def section(title: str, rows: list[str]) -> None:
        if rows:
            lines.extend(["", f"## {title}", "", *rows])

    section("记录说明", data_quality_notes(items))
    section("总览", bullet_metrics([
        ("平均记录时段", format_duration(mean(item.duration for item in items))),
        ("记录时段中位数", format_duration(median(item.duration for item in items))),
        ("最短 / 最长", f"{format_duration(min(i.duration for i in items))} / {format_duration(max(i.duration for i in items))}"),
        ("未触发规则", f"{stable_count}/{len(items)}（{percent(stable_count / len(items))}）"),
        ("有时间标记", f"{len(anomaly_items)}/{len(items)}（{percent(len(anomaly_items) / len(items))}）"),
        ("记录时段至少 7 小时", f"{enough_7h}/{len(items)}（{percent(enough_7h / len(items))}）"),
        ("记录时段不足 6 小时", f"{counts['short-sleep']}/{len(items)}（{percent(counts['short-sleep'] / len(items))}）"),
    ]))
    bed_values = [item.bed_norm for item in items]
    wake_values = [item.wake_norm for item in items]
    section("时间规律", bullet_metrics([
        ("平均就寝", format_clock(mean(bed_values))),
        ("平均离床", format_clock(mean(wake_values))),
        ("平均时段中点", format_clock(mean(item.midpoint for item in items))),
        ("就寝相对各晚目标", signed_delta(mean(item.bed_delta for item in items))),
        ("离床相对各晚目标", signed_delta(mean(item.wake_delta for item in items))),
        ("时段中点相对各晚目标", signed_delta(mean(item.midpoint_delta for item in items))),
        ("就寝波动", variability_label(bed_values)),
        ("离床波动", variability_label(wake_values)),
    ]))
    section("相邻周期对比", period_comparison(items))
    section("全期趋势", trend_summary(items))
    section("周一至周五与周末", weekday_weekend_summary(items))
    section("生活情境", tag_summary(items))

    details = []
    for item in sorted(anomaly_items, key=severity_score, reverse=True)[:8]:
        tag_text = f"　标签 {'、'.join(item.raw.tags)}" if item.raw.tags else ""
        note_text = f"　备注 {item.raw.note}" if item.raw.note else ""
        label = {"bed": "上床", "asleep": "估计睡着"}.get(item.raw.bed_time_kind, "就寝")
        details.append(
            f"- {item.day}　{label} {item.raw.bed_time}，离床 {item.raw.wake_time}，"
            f"记录时段 {format_duration(item.duration)}。{'、'.join(item.reasons)}。"
            f"当晚目标 {item.target.bed} / {item.target.wake}，阈值 {item.target.threshold:g} 分钟。"
            f"{tag_text}{note_text}"
        )
    section("回看标记（最多 8 晚）", details or ["- 没有触发时间规则的夜晚。"])
    section("回看建议", action_suggestions(items))
    return "\n".join(lines) + "\n"


def bullet_metrics(metrics: list[tuple[str, str]]) -> list[str]:
    return [f"- {name}　{value}" for name, value in metrics]


def trend_summary(items: list[EntryAnalysis]) -> list[str]:
    if len(items) < 7:
        return []
    x_values = [(item.day - items[0].day).days for item in items]
    metrics = [
        ("就寝时间", [item.bed_norm for item in items]),
        ("离床时间", [item.wake_norm for item in items]),
        ("记录时段", [item.duration for item in items]),
    ]
    lines = ["- 按有记录日期做线性拟合。以下变化为拟合值，受少数极端时刻影响。"]
    for label, values in metrics:
        slope = linear_slope(x_values, values)
        total = slope * (x_values[-1] - x_values[0])
        lines.append(f"- {label}　全期约 {signed_delta(total)}（每日 {slope:+.2f} 分钟）")
    return lines


def outlier_insight(marked: list[EntryAnalysis], items: list[EntryAnalysis]) -> list[str]:
    if not marked or len(items) < 5:
        return []
    worst = max(marked, key=severity_score)
    if severity_score(worst) < 120:
        return []
    other = [item for item in items if item is not worst]
    return [
        f"- {worst.day} 出现{'、'.join(worst.reasons)}。若单独查看其余日期，"
        f"平均就寝由 {format_clock(mean(i.bed_norm for i in items))} 变为 {format_clock(mean(i.bed_norm for i in other))}，"
        f"平均离床由 {format_clock(mean(i.wake_norm for i in items))} 变为 {format_clock(mean(i.wake_norm for i in other))}。"
    ]


def data_quality_notes(items: list[EntryAnalysis]) -> list[str]:
    kinds = Counter(item.raw.bed_time_kind for item in items)
    notes = [
        f"- 就寝时刻中，{kinds['bed']} 晚按上床填写，{kinds['asleep']} 晚按估计睡着填写，"
        f"{kinds['unspecified']} 晚含义未确认。各项统计保留原始时刻。"
    ]
    keywords = ("补觉", "午睡", "小睡", "睡不着", "夜醒")
    mentions = [
        str(item.day) for item in items
        if any(word in item.raw.note or word in item.raw.tags for word in keywords)
    ]
    if mentions:
        notes.append(
            f"- {len(mentions)} 晚的标签或备注提到补觉或清醒相关内容，近期包括{'、'.join(mentions[-4:])}。"
            "上述文字不用于推算实际睡眠。"
        )
    return notes


def period_comparison(items: list[EntryAnalysis], as_of: date | None = None) -> list[str]:
    """Use adjacent calendar windows and compare the rounded displayed medians."""
    cutoff = as_of or date.today()
    observed = [item for item in items if item.day <= cutoff]
    if not observed:
        return []
    end = observed[-1].day
    lines = []
    for days in (7, 28):
        start = end - timedelta(days=days - 1)
        previous_start = start - timedelta(days=days)
        previous = [item for item in observed if previous_start <= item.day < start]
        current = [item for item in observed if item.day >= start]
        lines.append(
            f"- {previous_start} 至 {start - timedelta(days=1)} 已记 {len(previous)}/{days} 晚，"
            f"{start} 至 {end} 已记 {len(current)}/{days} 晚。"
        )
        if len(previous) < days or len(current) < days:
            lines.append("  - 两段记录未覆盖全部日期，暂不比较变化。")
            continue
        for title, attr, display in [
            ("就寝中位时刻", "bed_norm", format_clock),
            ("离床中位时刻", "wake_norm", format_clock),
            ("时段中位数", "duration", format_duration),
        ]:
            old, new = [
                math.floor(median(getattr(i, attr) for i in group) + 0.5) for group in (previous, current)
            ]
            lines.append(f"  - {title}　{display(old)} → {display(new)}（{signed_delta(new - old)}）")
        before, after = [sum(not i.stable for i in group) for group in (previous, current)]
        lines.append(f"  - 有时间标记　{before}/{days} → {after}/{days}")
    if len(observed) >= 14:
        first, last = observed[:7], observed[-7:]
        lines.append("- 补充对比最早与最近各 7 条记录的均值，跳过缺记日期。")
        for title, attr, display in [
            ("平均就寝", "bed_norm", format_clock),
            ("平均离床", "wake_norm", format_clock),
            ("平均记录时段", "duration", format_duration),
        ]:
            old, new = [mean(getattr(i, attr) for i in group) for group in (first, last)]
            lines.append(f"  - {title}　{display(old)} → {display(new)}")
        lines.append(f"  - 标记比例　{percent(mean(not i.stable for i in first))} → {percent(mean(not i.stable for i in last))}")
    return lines


def weekday_weekend_summary(items: list[EntryAnalysis]) -> list[str]:
    workdays = [item for item in items if item.weekday < 5]
    weekends = [item for item in items if item.weekday >= 5]
    if len(workdays) < 3 or len(weekends) < 2:
        return []
    lines = []
    for label, group in [("周一至周五", workdays), ("周末", weekends)]:
        lines.append(
            f"- {label}（{len(group)} 晚）　平均就寝 {format_clock(mean(i.bed_norm for i in group))}，"
            f"平均离床 {format_clock(mean(i.wake_norm for i in group))}，平均记录时段 {format_duration(mean(i.duration for i in group))}"
        )
    shift = mean(i.midpoint for i in weekends) - mean(i.midpoint for i in workdays)
    lines.append(f"- 周末时段中点相对周一至周五　{signed_delta(shift)}")
    return lines


def tag_summary(items: list[EntryAnalysis]) -> list[str]:
    buckets: dict[str, list[EntryAnalysis]] = defaultdict(list)
    for item in items:
        for tag in dict.fromkeys(item.raw.tags):
            buckets[tag].append(item)
    if not buckets:
        return []
    n_tagged = sum(bool(i.raw.tags) for i in items)
    lines = [
        f"- {len(items)} 晚中有 {n_tagged} 晚添了标签。未标注的日期也可能有相同活动，"
        "各组可能重叠，以下描述不能用于判断因果。"
    ]
    for tag, group in sorted(buckets.items(), key=lambda pair: (-len(pair[1]), pair[0]))[:6]:
        count = sum(not i.stable for i in group)
        lines.append(
            f"- {tag}（{len(group)} 晚）　有时间标记 {count} 晚，"
            f"平均就寝 {format_clock(mean(i.bed_norm for i in group))}，"
            f"平均记录时段 {format_duration(mean(i.duration for i in group))}"
        )
    return lines


def action_suggestions(items: list[EntryAnalysis]) -> list[str]:
    suggestions = []
    for key, label in [("late-bed", "就寝"), ("late-wake", "离床")]:
        latest = next((i for i in reversed(items) if key in i.reason_minutes), None)
        if latest:
            suggestions.append(f"- 最近一次{label}延后标记在 {latest.day}，可结合当晚备注回看。")
    if any(item.duration < 360 for item in items):
        suggestions.append("- 遇到较短的记录时段，可以先核对两端时刻，再对照当晚的补充记录。")
    return suggestions or ["- 可以继续记录，在积累完整的 7 天或 28 天后比较相邻周期。"]


def severity_score(item: EntryAnalysis) -> float:
    return max(item.bed_delta, 0) + max(item.wake_delta, 0) + max(0, 6 * 60 - item.duration)


def linear_slope(xs: list[int], ys: list[float]) -> float:
    x_mean = statistics.mean(xs)
    y_mean = statistics.mean(ys)
    denominator = sum((x - x_mean) ** 2 for x in xs)
    if denominator == 0:
        return 0.0
    numerator = sum((x - x_mean) * (y - y_mean) for x, y in zip(xs, ys))
    return numerator / denominator


def mean(values: Iterable[float]) -> float:
    data = list(values)
    return statistics.mean(data) if data else 0.0


def median(values: Iterable[float]) -> float:
    data = list(values)
    return statistics.median(data) if data else 0.0


def sample_std(values: list[float]) -> float:
    return statistics.stdev(values) if len(values) >= 2 else 0.0


def variability_label(values: list[int]) -> str:
    if len(values) < 2:
        return "样本不足"
    return f"标准差 {format_delta(sample_std(values))}，范围 {format_delta(max(values) - min(values))}"


def normalize_night_time(value: str, kind: str) -> int:
    minutes = time_to_minutes(value)
    if kind == "bed":
        return minutes + 24 * 60 if minutes < 12 * 60 else minutes
    return minutes + 24 * 60 if minutes < 18 * 60 else minutes


def time_to_minutes(value: str) -> int:
    hours, minutes = [int(part) for part in value.split(":")]
    return hours * 60 + minutes


def format_clock(minutes: float) -> str:
    rounded = math.floor(minutes + 0.5) % (24 * 60)
    return f"{rounded // 60:02d}:{rounded % 60:02d}"


def format_duration(minutes: float) -> str:
    rounded = math.floor(minutes + 0.5)
    sign = "-" if rounded < 0 else ""
    rounded = abs(rounded)
    return f"{sign}{rounded // 60}h{rounded % 60:02d}"


def format_delta(minutes: float) -> str:
    rounded = math.floor(abs(minutes) + 0.5)
    if rounded < 60:
        return f"{rounded} 分钟"
    hours = rounded // 60
    mins = rounded % 60
    return f"{hours} 小时 {mins} 分钟" if mins else f"{hours} 小时"


def signed_delta(minutes: float) -> str:
    rounded = math.floor(minutes + 0.5)
    if rounded == 0:
        return "0 分钟"
    sign = "+" if rounded > 0 else "-"
    return f"{sign}{format_delta(rounded)}"


def percent(value: float) -> str:
    return f"{value * 100:.0f}%"


def is_date(value: Any) -> bool:
    if not isinstance(value, str):
        return False
    try:
        day = date.fromisoformat(value)
        return value == day.isoformat() and day.year >= 100
    except ValueError:
        return False


def is_time(value: Any) -> bool:
    if not isinstance(value, str) or len(value) != 5 or value[2] != ":":
        return False
    return (
        value.isascii() and value[:2].isdigit() and value[3:].isdigit()
        and int(value[:2]) < 24 and int(value[3:]) < 60
    )


if __name__ == "__main__":
    raise SystemExit(main())
