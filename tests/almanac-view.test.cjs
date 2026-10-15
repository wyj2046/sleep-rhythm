const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const core = require("../trend-core.js");
const view = require("../almanac-view.js");

const settings = { targetBed: "23:00", targetWake: "06:20", driftThreshold: 30 };

function entry(date, bedTime = "23:00", wakeTime = "06:20", extra = {}) {
  return { id: date, date, bedTime, wakeTime, tags: [], note: "", ...extra };
}

function modelFor(raw, target = settings) {
  const items = core.analyzeEntries(raw, target).items;
  const chronologicalMonths = core.groupTimelineByMonth(core.buildCalendarTimeline(items));
  return { items, chronologicalMonths, range: core.getChartRange(items, target) };
}

function sectionFor(model, key, options) {
  return view.renderMonthSection(model.chronologicalMonths.find((month) => month.key === key), model, options);
}

function rowFor(html, date) {
  const match = html.match(new RegExp(`<button\\b[^>]*data-date="${date}"[^>]*>[\\s\\S]*?<\\/button>`));
  assert.ok(match, `Recorded date ${date} has a native button`);
  return match[0];
}

function position(html, className) {
  const match = html.match(new RegExp(`class="${className}" style="left:([0-9.]+)%`));
  assert.ok(match, `Position exists for ${className}`);
  return Number(match[1]);
}

test("publishes the same pure renderer in Node and a browser-like global without DOM access", () => {
  const context = {};
  vm.runInNewContext(fs.readFileSync(require.resolve("../almanac-view.js"), "utf8"), context);
  assert.equal(typeof context.SleepAlmanacView.renderArchive, "function");
  assert.equal(typeof context.SleepAlmanacView.renderMonthSection, "function");
  assert.equal(view.renderArchive({ chronologicalMonths: [] }), "");
});

test("keeps a real missing day visible without inventing an observation or edit button", () => {
  const model = modelFor([entry("2026-06-22"), entry("2026-06-24", "23:10")]);
  const rows = sectionFor(model, "2026-06");
  assert.equal((rows.match(/<button\b/g) || []).length, 2);
  const missing = rows.match(/<div class="almanac-day is-missing"[^>]*>[\s\S]*?<\/div>/)[0];
  assert.match(missing, /data-missing-date="2026-06-23"/);
  assert.match(missing, /未记录/);
  assert.doesNotMatch(missing, /data-date=|day-span|day-end|day-target/);

  const archive = view.renderArchive(model);
  assert.equal((archive.match(/class="glyph-day(?:\s|"|$)/g) || []).length, 2);
  assert.match(archive, /class="glyph-missing" data-missing-date="2026-06-23"/);
  assert.doesNotMatch(archive, /class="glyph-missing" data-missing-date="2026-06-01"/);
  assert.match(archive, /横向为本月完整日历/);
});

test("maps late-evening and after-midnight observations onto one increasing axis", () => {
  const model = modelFor([entry("2026-10-01", "23:30", "07:00"), entry("2026-10-02", "00:30", "07:00")]);
  const html = sectionFor(model, "2026-10", { selectedDate: "2026-10-02" });
  const before = rowFor(html, "2026-10-01");
  const after = rowFor(html, "2026-10-02");
  assert.ok(position(before, "day-end bed") < position(after, "day-end bed"));
  assert.equal(position(before, "day-end wake"), position(after, "day-end wake"));
  assert.ok(position(after, "day-end bed") < position(after, "day-end wake"));
  assert.match(after, /aria-pressed="true"/);
  assert.match(after, /记录时段 6小时30分钟/);
  assert.match(after, /有时间标记/);
});

test("draws each night's historical target snapshot rather than a shared current target", () => {
  const model = modelFor([
    entry("2026-07-10", "23:00", "06:45", { targetSnapshot: { targetBed: "23:00", targetWake: "06:50", driftThreshold: 30 } }),
    entry("2026-07-11", "23:00", "06:45", { targetSnapshot: { targetBed: "23:00", targetWake: "06:30", driftThreshold: 30 } }),
  ]);
  const html = sectionFor(model, "2026-07");
  const older = rowFor(html, "2026-07-10");
  const newer = rowFor(html, "2026-07-11");
  assert.ok(position(older, "day-target wake") > position(newer, "day-target wake"));
  assert.equal(position(older, "day-end wake"), position(newer, "day-end wake"));
  assert.match(older, /title="当晚离床目标 06:50"/);
  assert.match(newer, /title="当晚离床目标 06:30"/);
  assert.doesNotMatch(html, /当晚离床目标 06:20/);
});

test("uses full calendar positions across years, leap months and empty intervening months", () => {
  const model = modelFor([entry("2027-12-31"), entry("2028-02-29")]);
  const html = view.renderArchive(model, { selectedMonth: "2028-02", selectedDate: "2027-12-31" });
  assert.equal((html.match(/<article\b/g) || []).length, 3);
  assert.match(html, /data-month-target="2027-12"[^>]*>2027年十二月/);
  assert.match(html, /data-month-target="2028-02"[^>]*>2028年二月/);
  assert.match(html, /class="archive-month is-selected" data-month-section="2027-12"/);
  assert.match(html, /class="archive-month is-active is-latest" data-month-section="2028-02"/);
  assert.match(html, /data-missing-date="2028-01-01"/);
  assert.match(html, /data-missing-date="2028-01-31"/);
  assert.doesNotMatch(html, /data-archive-date="2028-02-30"/);
  const leapRecord = html.match(/<g class="glyph-day[^>]*data-archive-date="2028-02-29"[^>]*>[\s\S]*?<\/g>/)[0];
  assert.match(leapRecord, /cx="187"/); // Feb 29 remains at the full-month endpoint.
  assert.match(sectionFor(model, "2028-02"), /第三章/);
});

test("expands the common axis for valid next-evening wake times without negative or clipped spans", () => {
  const model = modelFor([entry("2026-10-01", "23:00", "19:00"), entry("2026-10-02", "00:30", "06:00")]);
  assert.equal(model.items[0].duration, 1200);
  const html = sectionFor(model, "2026-10");
  const long = rowFor(html, "2026-10-01");
  assert.ok(position(long, "day-end wake") > position(long, "day-end bed"));
  assert.ok(position(long, "day-end wake") <= 100);
  assert.match(long, /记录时段 20小时0分钟/);
  assert.match(html, /class="month-time-label is-last" style="left:100%">19:00/);
  assert.doesNotMatch(html, /NaN|Infinity|width:-|left:-/);
  const archive = view.renderArchive(model);
  assert.match(archive, /跨午夜时间轴 19:00 至 19:00 \+1日/);
});

test("escapes hostile tags, notes and formatted reasons in every HTML and attribute context", () => {
  const attack = '\"><img src=x onerror="alert(1)">&\'';
  const model = modelFor([entry("2026-10-01", "23:00", "07:30", { tags: [attack], note: attack })]);
  model.items[0].targetReasons = [attack];
  const html = sectionFor(model, "2026-10", { selectedDate: '\" onclick="alert(1)' });
  const archive = view.renderArchive(model, { selectedMonth: '\" onclick="alert(1)' });
  assert.doesNotMatch(html + archive, /<img|<script|onclick=|onerror="|aria-pressed="true"/);
  assert.match(html, /&quot;&gt;&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;&amp;&#39;/);
  assert.match(html, /data-date="2026-10-01"/);
  assert.match(archive, /有时间标记/);
  assert.doesNotMatch(html + archive, /data-date="[^"<>]*[<>]/);
});

test("rejects invalid dates and month keys before creating navigation attributes", () => {
  const model = modelFor([entry("2026-10-01")]);
  const month = model.chronologicalMonths[0];
  month.days.push({ date: '2026-10-02\" onclick="bad()', item: entry("2026-10-02") });
  month.days.push({ date: "2026-10-32", item: entry("2026-10-32") });
  model.chronologicalMonths.push({ key: '\" onclick="bad()', days: [] });
  const html = view.renderArchive(model) + sectionFor(model, "2026-10");
  assert.doesNotMatch(html, /onclick|bad\(\)|2026-10-32/);
  assert.equal(view.renderMonthSection({ key: "2026-13", days: [] }, model), "");
});

test("supports both core numeric reasons and the app's formatted string reasons without mutation", () => {
  const model = modelFor([entry("2026-10-01", "23:50", "07:30")]);
  const before = JSON.stringify(model);
  assert.match(sectionFor(model, "2026-10"), /就寝比当晚目标晚 50 分钟/);
  assert.equal(JSON.stringify(model), before);
  model.items[0].targetReasonDetails = model.items[0].targetReasons;
  model.items[0].targetReasons = ["就寝比当晚目标晚 50 分钟", "离床比当晚目标晚 70 分钟"];
  const formatted = sectionFor(model, "2026-10");
  assert.match(formatted, /就寝比当晚目标晚 50 分钟/);
  assert.match(formatted, /离床比当晚目标晚 70 分钟/);
  assert.match(formatted, /class="almanac-day is-alert"/);
});
