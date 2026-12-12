"""Synthetic offline export checks. These tests never discover personal backups."""

import csv
import json
import subprocess
import sys
import tempfile
import unittest
from datetime import date, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if __name__ == "__main__":
    sys.path.insert(0, str(ROOT))

from tools import analyze_sleep_rhythm as offline


def target(wake, bed="23:00", threshold=30, **extra):
    return {"targetBed": bed, "targetWake": wake, "driftThreshold": threshold, **extra}


def entry(day, bed="23:00", wake="07:00", **extra):
    return {"id": day, "date": day, "bedTime": bed, "wakeTime": wake, **extra}


def web_analysis(payload):
    """Use the actual web calculator as the oracle, including date deduplication."""
    script = """
      const core = require('./trend-core.js');
      const {entries, settings} = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));
      const rows = core.analyzeEntries(core.dedupeEntriesByDate(entries), settings).items;
      process.stdout.write(JSON.stringify(rows.map(r => [
        r.date, r.bedNorm, r.wakeNorm, r.duration, r.stable,
        r.appliedTarget.targetBed, r.appliedTarget.targetWake, r.appliedTarget.driftThreshold,
        Object.fromEntries(r.targetReasons.map(x => [x.type, x.minutes]))
      ])));
    """
    result = subprocess.run(
        ["node", "-e", script], input=json.dumps(payload), cwd=ROOT,
        capture_output=True, text=True, check=True,
    )
    return json.loads(result.stdout)


def export_analysis(path):
    data = offline.load_export(path)
    return offline.analyze(offline.dedupe_by_date(data["entries"]), data["settings"])


class ExportAnalysisTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name)

    def write_json(self, settings, entries):
        path = self.folder / "synthetic.json"
        data = {"version": 3, "settings": settings, "entries": entries}
        path.write_text(json.dumps(data), encoding="utf-8-sig")
        return path

    def test_snapshot_history_and_rules_match_web(self):
        settings = target("06:10", targetHistory=[
            target("07:00", effectiveFrom="2024-02-29"),
            target("06:50", effectiveFrom="2024-02-27"),
            target("06:20", effectiveFrom="2024-02-29"),
            target("08:00", effectiveFrom="2024-02-29", threshold=0),
            target("09:00", effectiveFrom="2024-02-30"),
        ])
        entries = [
            entry("2024-02-26"),  # Before the first valid history change.
            entry("2024-02-27", "23:30", "07:20"),  # Exactly at both thresholds.
            entry("2024-02-28", "23:31", "07:21"),
            entry("2024-02-29", wake="07:00", targetSnapshot=target("06:45", threshold="15")),
            entry("2024-03-01", wake="06:51", targetSnapshot=target("99:00")),
            entry("2024-03-02", "00:30", "06:30"),  # Exactly six hours.
            entry("2024-03-03", "02:00", "07:59"),  # All three reasons.
            entry("2024-03-04", "00:01", "06:00", targetSnapshot=target("06:00", "23:45")),
            entry("2024-03-05", "23:00", "19:00"),
            entry("2024-03-06", "23:20", "07:15", targetSnapshot=target("07:15", threshold=15)),
            entry("2024-03-07", updatedAt="2024-03-07T01:00:00Z"),
            entry("2024-03-07", "02:00", "08:30", updatedAt="2024-03-07T08:00:00+08:00"),
            entry("2024-03-08", " 1:00"),
            entry("20240309"),
        ]
        rows = export_analysis(self.write_json(settings, entries))
        self.assertEqual(
            [[r.raw.date, r.bed_norm, r.wake_norm, r.duration, r.stable,
              r.target.bed, r.target.wake, r.target.threshold, r.reason_minutes] for r in rows],
            web_analysis({"entries": entries, "settings": settings}),
        )
        self.assertTrue(rows[1].stable)
        self.assertEqual(rows[4].reason_minutes, {"late-wake": 31})
        self.assertEqual(rows[5].reason_minutes, {"late-bed": 90})
        self.assertEqual(rows[6].reason_minutes, {"late-bed": 180, "late-wake": 99, "short-sleep": 359})
        self.assertEqual(rows[7].reason_minutes, {"short-sleep": 359})

    def test_current_and_default_when_history_is_unusable(self):
        for settings, wake in [
            (target("06:00", targetHistory=[None, target("09:00")]), "06:00"),
            ({}, "07:00"),
        ]:
            with self.subTest(settings=settings):
                rows = export_analysis(self.write_json(settings, [
                    entry("2024-01-01", targetSnapshot=target("09:00", threshold="NaN"))
                ]))
                self.assertEqual(rows[0].target.wake, wake)
                self.assertEqual(rows[0].stable, wake == "07:00")

    def test_csv_row_targets_are_authoritative_and_old_csv_still_loads(self):
        path = self.folder / "web.csv"
        with path.open("w", encoding="utf-8-sig", newline="") as f:
            writer = csv.writer(f)
            writer.writerow(["日期", "就寝时间", "起床时间", "记录时段", "当日目标就寝", "当日目标起床",
                             "延后阈值", "影响因素", "备注", "就寝含义"])
            writer.writerow(["2024-01-01", "23:00", "07:05", "8h05", "23:00", "06:50",
                             "15", "A；B", "a,b\nc", "上床"])
            writer.writerow(["2024-01-02", "23:00", "07:05", "8h05", "23:00", "06:20",
                             "30", "", "", "估计睡着"])
        first, second = export_analysis(path)
        self.assertTrue(first.stable)
        self.assertEqual(first.raw.tags, ["A", "B"])
        self.assertEqual(first.raw.note, "a,b\nc")
        self.assertEqual(first.raw.bed_time_kind, "bed")
        self.assertEqual(second.raw.bed_time_kind, "asleep")
        self.assertEqual(second.reason_minutes, {"late-wake": 45})
        path.write_text("日期,入睡时间,起床时间\n2024-01-03,23:00,07:00\n", encoding="utf-8")
        old = export_analysis(path)[0]
        self.assertEqual(old.raw.bed_time_kind, "unspecified")
        self.assertEqual(old.target.wake, "07:00")

    def test_cli_overrides_only_explicit_fields_and_does_not_edit_input(self):
        path = self.write_json(target("08:00"), [
            entry("2024-05-01", "23:15", "07:03", targetSnapshot=target("06:30", "22:45", 30))
        ])
        original = path.read_bytes()
        report = self.folder / "report.md"
        command = [sys.executable, "-B", str(ROOT / "tools/analyze_sleep_rhythm.py"), str(path),
                   "-o", str(report), "--target-wake", "07:00"]
        subprocess.run(command, check=True, capture_output=True)
        text = report.read_text(encoding="utf-8")
        self.assertIn("模拟比较", text)
        self.assertIn("就寝 22:45、离床 07:00", text)
        self.assertIn("0/1 晚有标记", text)
        subprocess.run(command + ["--threshold", "15"], check=True, capture_output=True)
        self.assertIn("1/1 晚有标记", report.read_text(encoding="utf-8"))
        result = subprocess.run(command + ["--target-bed", "24:01"], capture_output=True)
        self.assertEqual(result.returncode, 2)
        self.assertEqual(path.read_bytes(), original)

    def test_report_respects_changing_targets_and_avoids_sleep_and_risk_claims(self):
        settings = target("06:00")
        path = self.write_json(settings, [
            entry("2024-03-01", "23:00", "07:00", targetSnapshot=target("07:00")),
            entry("2024-03-02", "23:00", "06:00", bedTimeKind="bed"),
            entry("2024-03-03", "01:00", "06:00", tags=["娱乐"]),
            entry("2024-03-04", "01:00", "06:00", tags=["娱乐"]),
        ])
        rows = export_analysis(path)
        self.assertEqual(rows[0].midpoint_delta, 0)
        self.assertEqual(rows[1].midpoint_delta, 0)
        report = offline.build_report(path, rows, settings)
        self.assertIn("2/4 晚有标记", report)
        self.assertIn("记录时段不足 6 小时 2 晚", report)
        self.assertIn("3 晚含义未确认", report)
        self.assertIn("不能用于判断因果", report)
        for phrase in ("平均睡眠", "实际入睡", "平均入睡", "睡眠不足", "风险标签", "睡眠总量"):
            self.assertNotIn(phrase, report)

    def test_adjacent_calendar_medians_use_display_rounding_and_skip_partial_windows(self):
        first = date(2024, 1, 10)
        entries = [
            entry(str(first + timedelta(days=i)), "23:58" if i < 14 else "23:59" if i < 28 else "00:01")
            for i in range(57)
        ]
        rows = export_analysis(self.write_json(target("07:00"), entries))
        cutoff = first + timedelta(days=55)
        complete = "\n".join(offline.period_comparison(rows, cutoff))
        self.assertIn("已记 28/28 晚", complete)
        self.assertIn("23:59 → 00:01（+2 分钟）", complete)
        self.assertNotIn(str(first + timedelta(days=56)), complete)
        partial = "\n".join(offline.period_comparison(rows[:54] + rows[55:], cutoff))
        self.assertIn("已记 6/7 晚", partial)
        self.assertIn("已记 27/28 晚", partial)
        self.assertNotIn("中位时刻", partial)
        sparse = "\n".join(offline.period_comparison(rows[:2], cutoff))
        self.assertIn("已记 2/7 晚", sparse)
        self.assertIn("已记 0/28 晚", sparse)
        self.assertNotIn("中位时刻", sparse)


if __name__ == "__main__":
    unittest.main()
