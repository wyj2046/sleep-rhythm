const test = require("node:test");
const assert = require("node:assert/strict");
const core = require("../trend-core.js");
const view = require("../review-view.js");

const rules = { targetBed: "23:00", targetWake: "06:30", driftThreshold: 30 };
const start = core.dateToDayNumber("2026-12-22");
function night(index, overrides = {}) {
  const date = core.dayNumberToDate(start + index);
  return { id: date, date, bedTime: "23:00", wakeTime: "06:30", bedTimeKind: "bed", ...overrides };
}
function comparison(entries, windowDays = 7) {
  return core.getPeriodComparison(core.analyzeEntries(entries, rules).items, { windowDays });
}
const occurrences = (text, regex) => (text.match(regex) || []).length;

test("full periods use independent medians, night order over midnight, and consistent labels", () => {
  const entries = Array.from({ length: 14 }, (_, i) => night(i, i < 7
    ? { bedTime: "23:55" }
    : { bedTime: "00:05", wakeTime: "07:01" }));
  const { range, title, stats } = view.summary(comparison(entries));
  assert.match(range, /2026\.12\.29 — 2027\.01\.04/);
  assert.match(title, /上床晚了 .*10<\/b> 分钟/);
  assert.match(title, /离床晚了 .*31<\/b> 分钟/);
  assert.match(stats, /6<em>h<\/em>56/);
  assert.match(stats, /上期 6h35/);
  delete entries[0].bedTimeKind;
  assert.match(view.summary(comparison(entries)).title, /就寝晚了/);
  assert.equal(view.bedLabel([{ bedTimeKind: "asleep" }]), "估计睡着");
  assert.equal(view.clock(1439.5), "00:00");
  assert.equal(view.duration(null), "—");
});

test("empty and partial windows are explicit, with no imputed nights or change claim", () => {
  const empty = comparison([]);
  assert.equal(view.summary(empty).stats, "");
  assert.deepEqual(view.graph(empty.current).dates, []);
  const partial = comparison([night(-2), night(3), night(5)]);
  const text = view.summary(partial);
  assert.match(text.range, /2\/7 晚/);
  assert.doesNotMatch(text.title, /早了|晚了/);
  assert.match(text.intro, /已记录/);
  const { body, dates } = view.graph(partial.current, { firstDate: night(-2).date });
  assert.equal(dates.length, 7);
  assert.equal(occurrences(body, /，未记录/g), 5);
  assert.equal(occurrences(body, /tabindex="0"/g), 1);
  const first = view.graph(comparison([night(0)]).current);
  assert.equal(occurrences(first.body, /记录开始前/g), 6);
  assert.doesNotMatch(first.body, /未记录/);
});

test("graph handles changing targets, strict threshold, simultaneous delay and short interval", () => {
  const entries = [
    night(0, { bedTime: "23:30", wakeTime: "07:00" }),
    night(1, { bedTime: "01:40", wakeTime: "07:10" }),
    night(2, { wakeTime: "07:10", targetSnapshot: { ...rules, targetWake: "06:50" } }),
  ];
  const { current } = comparison(entries);
  const { body } = view.graph(current, { selectedDate: entries[1].date });
  assert.equal(occurrences(body, /night-target wake-text/g), 3);
  assert.equal(occurrences(body, /night-pin sleep-text is-late/g), 1);
  assert.equal(occurrences(body, /night-pin wake-text is-late/g), 1);
  assert.equal(occurrences(body, /class="night-short"/g), 1);
  assert.equal(occurrences(body, /aria-pressed="true"/g), 1);
  assert.doesNotMatch(body, /NaN|Infinity/);
  assert.equal(view.matchesReason(current.items[2], "unmarked"), true);
  assert.equal(occurrences(view.markList(current, "marked"), /class="mark-row"/g), 1);
  assert.match(view.markList(current, "short-sleep"), /2026-12-23/);
});

test("the formatted app model keeps reason filters linked to original types", () => {
  const { current } = comparison([night(0, { wakeTime: "07:01" }), night(1)]);
  const marked = current.items[0];
  marked.targetReasonDetails = marked.targetReasons;
  marked.targetReasons = ["离床偏晚"];
  assert.match(view.filters(current, "late-wake"), /late-wake" aria-pressed="true"/);
  assert.match(view.filters(current, "late-wake"), /late-bed" aria-pressed="false" disabled/);
  assert.match(view.markList(current, "late-wake"), /离床比目标晚 31 分钟/);
  assert.match(view.markList(current, "late-bed"), /没有匹配/);
  assert.equal(view.matchesReason(marked, "marked"), true);
  assert.equal(view.matchesReason(marked, "unmarked"), false);
});

test("a context link uses the last adjacent run only, counting one occurrence per tagged night", () => {
  const tagged = (i) => night(i, { tags: ["运动", "运动"] });
  const gap = comparison([tagged(0), tagged(2)]);
  assert.doesNotMatch(view.context(gap.current), /连续/);
  const run = comparison([tagged(0), tagged(2), tagged(3)]);
  const markup = view.context(run.current);
  assert.match(markup, /连续 2 晚/);
  assert.match(markup, /运动 · 3 晚/);
  assert.match(markup, /data-read-date="2026-12-24"/);
  assert.match(markup, /没有晚于目标/);
  assert.equal(view.context(comparison([night(0, { note: "运动" })]).current), "");
});

test("weekly pagination keeps a shared clock scale and does not disguise a missing week", () => {
  const rows = Array.from({ length: 28 }, (_, i) => night(i, i >= 21 ? { wakeTime: "08:45" } : {}));
  const { current } = comparison(rows, 28);
  assert.equal(view.graph(current).dates.length, 28);
  const first = view.graph(current, { week: 0 });
  const last = view.graph(current, { week: 3 });
  assert.equal(first.dates.length, 7);
  assert.equal(last.dates.at(-1), rows.at(-1).date);
  assert.equal(view.weekOf(current, last.dates[0]), 3);
  assert.equal(first.body.split("night-columns")[0], last.body.split("night-columns")[0]);
  assert.match(view.context(current), /0、0、0、7/);
  const sparse = comparison(rows.filter((_, i) => i < 7 || i > 13), 28);
  assert.doesNotMatch(view.context(sparse.current), /0、0、0、7/);
  const missing = view.graph(sparse.current, { week: 1 });
  assert.equal(occurrences(missing.body, /，未记录/g), 7);
  assert.doesNotMatch(missing.body, /<button/);
});

test("the reader, context and graph escape user text while retaining the full diary", () => {
  const tag = '"><img src=x>';
  const note = "第一行\n" + "长备注".repeat(180) + "<script>hello</script>";
  const { current } = comparison([night(0, { tags: [tag] }), night(1, { note, tags: [tag] })]);
  const reader = view.reading(current.items[1], { page: 2, previous: true, next: false, modal: true });
  assert.match(reader, /第一行\n(长备注){180}&lt;script&gt;/);
  assert.match(reader, /data-reader-close/);
  assert.match(reader, /下一晚" disabled/);
  for (const markup of [reader, view.context(current), view.graph(current).body]) {
    assert.doesNotMatch(markup, /<script|<img/);
    assert.match(markup, /&lt;img/);
  }
});
