(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.SleepAlmanacView = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const MONTH_NAMES = ["一", "二", "三", "四", "五", "六", "七", "八", "九", "十", "十一", "十二"];
  const DEFAULT_RANGE = { min: 22 * 60, max: 33 * 60 };
  const WEEKDAYS = ["日", "一", "二", "三", "四", "五", "六"];

  function escapeHtml(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, (character) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    })[character]);
  }

  function validDate(value) {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const [year, month, day] = value.split("-").map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));
    return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
  }

  function monthParts(month) {
    const key = typeof month === "string" ? month : month && month.key;
    if (typeof key !== "string" || !/^\d{4}-\d{2}$/.test(key) || !validDate(`${key}-01`)) return null;
    const [year, number] = key.split("-").map(Number);
    return { key, year, number, label: `${year}年${MONTH_NAMES[number - 1]}月` };
  }

  function validTime(value) {
    return typeof value === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
  }

  // Use the same bed (<12:00) / wake (<18:00) rollover as trend-core.
  function normalizeTime(value, kind) {
    if (!validTime(value)) return null;
    const [hour, minute] = value.split(":").map(Number);
    const minutes = hour * 60 + minute;
    return minutes < (kind === "bed" ? 12 : 18) * 60 ? minutes + 1440 : minutes;
  }

  function finite(value) {
    return typeof value === "number" && Number.isFinite(value);
  }

  function observation(day) {
    const item = day && day.item;
    if (!item || (item.date != null && item.date !== day.date) || !validTime(item.bedTime) || !validTime(item.wakeTime)) return null;
    const bed = finite(item.bedNorm) ? item.bedNorm : normalizeTime(item.bedTime, "bed");
    let wake = finite(item.wakeNorm) ? item.wakeNorm : normalizeTime(item.wakeTime, "wake");
    if (wake < bed) wake += 1440;
    const duration = finite(item.duration) && item.duration >= 0 ? item.duration : wake - bed;
    // wakeNorm can precede bedNorm for valid evening wake times. The duration
    // already carries the next-day meaning; never draw a negative interval.
    return { item, bed, wake: bed + duration, duration };
  }

  function targetFor(item) {
    const target = item && item.appliedTarget;
    if (!target || !validTime(target.targetBed) || !validTime(target.targetWake)) return null;
    const bed = normalizeTime(target.targetBed, "bed");
    let wake = normalizeTime(target.targetWake, "wake");
    if (wake < bed) wake += 1440;
    return { bed, wake, bedTime: target.targetBed, wakeTime: target.targetWake };
  }

  function monthDays(month) {
    const parts = monthParts(month);
    if (!parts) return [];
    const byDate = new Map();
    (Array.isArray(month.days) ? month.days : []).forEach((day) => {
      if (day && validDate(day.date) && day.date.startsWith(`${parts.key}-`)) byDate.set(day.date, day);
    });
    return Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date));
  }

  function modelMonths(model) {
    const source = Array.isArray(model && model.chronologicalMonths) ? model.chronologicalMonths : [];
    const byKey = new Map();
    source.forEach((month) => {
      const parts = monthParts(month);
      if (parts) byKey.set(parts.key, month);
    });
    return Array.from(byKey.values()).sort((a, b) => a.key.localeCompare(b.key));
  }

  function chartRange(model, extraMonth) {
    const source = model && model.range;
    let min = finite(source && source.min) ? Math.min(DEFAULT_RANGE.min, source.min) : DEFAULT_RANGE.min;
    let max = finite(source && source.max) ? Math.max(DEFAULT_RANGE.max, source.max) : DEFAULT_RANGE.max;
    const months = modelMonths(model);
    if (extraMonth && !months.some((month) => month.key === extraMonth.key)) months.push(extraMonth);
    months.forEach((month) => monthDays(month).forEach((day) => {
      const observed = observation(day);
      if (!observed) return;
      const target = targetFor(observed.item);
      const values = [observed.bed, observed.wake, ...(target ? [target.bed, target.wake] : [])];
      values.forEach((value) => { min = Math.min(min, value); max = Math.max(max, value); });
    }));
    return { min: Math.floor(min / 60) * 60, max: Math.ceil(max / 60) * 60 };
  }

  function getTimePosition(minutes, range = DEFAULT_RANGE) {
    if (!finite(minutes) || !finite(range.min) || !finite(range.max) || range.max <= range.min) return 0;
    return Math.max(0, Math.min(100, (minutes - range.min) / (range.max - range.min) * 100));
  }

  function number(value) {
    return String(Number(value.toFixed(4)));
  }

  function percentage(minutes, range) {
    return number(getTimePosition(minutes, range));
  }

  function clock(minutes) {
    const rounded = Math.round(minutes);
    const value = ((rounded % 1440) + 1440) % 1440;
    return `${String(Math.floor(value / 60)).padStart(2, "0")}:${String(value % 60).padStart(2, "0")}`;
  }

  function axisTime(minutes, includeDay = false) {
    const day = Math.floor(minutes / 1440);
    return clock(minutes) + (day >= 2 || (includeDay && day > 0) ? ` +${day}日` : "");
  }

  function durationLabel(minutes) {
    const value = Math.max(0, Math.round(minutes));
    return `${Math.floor(value / 60)}小时${value % 60}分钟`;
  }

  function chineseNumber(value) {
    if (value === 0) return "零";
    if (value < 10) return MONTH_NAMES[value - 1];
    if (value < 20) return "十" + (value % 10 ? MONTH_NAMES[value % 10 - 1] : "");
    if (value < 100) return MONTH_NAMES[Math.floor(value / 10) - 1] + "十" + (value % 10 ? MONTH_NAMES[value % 10 - 1] : "");
    return String(value);
  }

  function formatMonth(month) {
    const parts = monthParts(month);
    return parts ? `${MONTH_NAMES[parts.number - 1]}月` : "";
  }

  function reasonsFor(item) {
    const source = Array.isArray(item.targetReasons) ? item.targetReasons : item.targetReasonDetails;
    return (Array.isArray(source) ? source : []).map((reason) => {
      if (typeof reason === "string") return reason;
      if (!reason || !finite(reason.minutes)) return "时间规则标记";
      if (reason.type === "late-bed") return `就寝比当晚目标晚 ${reason.minutes} 分钟`;
      if (reason.type === "late-wake") return `离床比当晚目标晚 ${reason.minutes} 分钟`;
      if (reason.type === "short-sleep") return `记录时段 ${durationLabel(reason.minutes)}，触发时段规则`;
      return "时间规则标记";
    });
  }

  function hasMark(item) {
    return reasonsFor(item).length > 0 || item.stable === false;
  }

  function tagsFor(item) {
    return (Array.isArray(item.tags) ? item.tags : []).filter((tag) => typeof tag === "string" && tag.trim());
  }

  function observationLabel(date, observed) {
    const item = observed.item;
    const reasons = reasonsFor(item);
    const status = hasMark(item) ? `有时间标记${reasons.length ? `：${reasons.join("；")}` : ""}` : "无时间标记";
    return `${date}，就寝 ${item.bedTime}，离床 ${item.wakeTime}，记录时段 ${durationLabel(observed.duration)}，${status}`;
  }

  function timeTicks(range) {
    const step = Math.max(120, Math.ceil((range.max - range.min) / (8 * 120)) * 120);
    const ticks = [range.min];
    for (let tick = Math.ceil(range.min / step) * step; tick < range.max; tick += step) {
      if (tick > range.min && tick - range.min >= step * 0.3 && range.max - tick >= step * 0.3) ticks.push(tick);
    }
    ticks.push(range.max);
    return ticks;
  }

  // Describe the targets actually used by the recorded nights. A snapshot
  // can override the settings history, even in the middle of a month.
  function targetRuns(items, core) {
    const runs = [];
    for (const item of items) {
      const target = item.appliedTarget;
      if (!core.isValidTargetConfig(target)) continue;
      const { targetBed, targetWake, driftThreshold } = target;
      const rule = `${targetBed} → ${targetWake}，延后超过 ${Number(driftThreshold)} 分钟时标记`;
      const last = runs.at(-1);
      if (last && last.rule === rule) last.end = item.date;
      else runs.push({ start: item.date, end: item.date, rule });
    }
    return runs;
  }

  function daySpan(start, end) {
    const first = Number(start.slice(8));
    const last = Number(end.slice(8));
    return first === last ? `${first} 日` : `${first}—${last} 日`;
  }

  function comparisonIntro(months, spansYears) {
    const recent = months.slice(-2);
    const facts = recent.map(({ year, number, startDate, endDate, count, lateWakeCount }) => {
      const month = `${spansYears ? year + " 年 " : ""}${number} 月`;
      if (!count) return `${month}没有记录。`;
      return `${month} ${daySpan(startDate, endDate)}，${count} 晚中有 ${lateWakeCount} 晚触发离床标记。`;
    });
    const rules = new Set(recent.flatMap((month) => month.runs.map((run) => run.rule)));
    if (rules.size > 1) facts.push("期间的目标或阈值有变化，按各晚的设置判断。");
    return facts.join("");
  }

  function renderMonthComparison(model, activeMonth, core) {
    const months = modelMonths(model).map((month) => {
      const days = monthDays(month);
      const summary = core.summarizePeriod(days.map((day) => day.item), {
        startDate: days[0]?.date,
        endDate: days.at(-1)?.date,
      });
      return { ...monthParts(month), ...summary, runs: targetRuns(summary.items, core) };
    });
    if (!months.length) return { rows: "", info: "", intro: "记录第一晚后，这里会按月展示作息变化。" };

    const spansYears = months[0].year !== months.at(-1).year;
    const selected = months.find((month) => month.key === activeMonth) || months.at(-1);
    const rows = months.map((month) => {
      const { key, count, markedCount } = month;
      const bed = count ? clock(month.medianBed) : "—";
      const wake = count ? clock(month.medianWake) : "—";
      const share = count ? number(markedCount * 100 / count) : "0";
      const description = count
        ? `就寝中位时刻 ${bed}，离床中位时刻 ${wake}，${count} 晚中 ${markedCount} 晚有标记`
        : "未记录";
      return `<button type="button" class="month-compare" data-month-target="${key}" aria-pressed="${month === selected}" aria-label="${month.label}，${description}">
        <strong>${spansYears ? `<small>${month.year}</small>` : ""}${month.number} 月</strong>
        <span class="sleep-text">${bed}</span><span class="wake-text">${wake}</span>
        <span><span class="bar" aria-hidden="true"><i style="width:${share}%"></i></span>${count ? markedCount : "—"} / ${count}</span>
      </button>`;
    }).join("");

    const { key, year, startDate, endDate, count, expectedDays, runs } = selected;
    const range = !startDate ? key : startDate === endDate
      ? startDate.replaceAll("-", ".")
      : `${year}.${startDate.slice(5).replace("-", ".")} — ${endDate.slice(5).replace("-", ".")}`;
    const metrics = [
      ["就寝延后标记", `${selected.lateBedCount} 晚`],
      ["离床延后标记", `${selected.lateWakeCount} 晚`],
      ["记录时段不足 6 小时", `${selected.shortCount} 晚`],
      ["时段中位数", count ? durationLabel(selected.medianDuration) : "—"],
    ];
    const targets = runs.map(({ start, end, rule }) =>
      `<p class="chart-caption">${runs.length > 1 ? daySpan(start, end) + " " : ""}目标 ${escapeHtml(rule)}。</p>`,
    ).join("");
    const missing = expectedDays - count;
    const info = `<div class="folio">${range}</div><h3>${selected.number} 月<small>已记录 ${count} 晚</small></h3>
      ${count ? metrics.map(([name, value]) => `<p class="mini-info"><span>${name}</span><b>${value}</b></p>`).join("") : ""}
      ${targets}
      <p class="chart-caption">${missing ? `${missing} 天未记录。` : ""}${count ? "同一晚可以有多个标记原因。" : "本月没有可统计的夜晚。"}</p>
      <button type="button" class="text-button" data-month-read="${key}">${count ? "查看逐晚记录" : "查看本月空缺"} ↘</button>`;
    return { rows, info, intro: comparisonIntro(months, spansYears) };
  }

  function renderOverviewMarks(days, x, y, middleY) {
    const marks = [];
    days.forEach((day, index) => {
      if (!day || !validDate(day.date)) return;
      const cx = x(index);
      if (!finite(cx)) return;
      const { date, item } = day;
      if (!item) {
        const cy = middleY ?? y((DEFAULT_RANGE.min + DEFAULT_RANGE.max) / 2);
        if (finite(cy)) marks.push(`<text class="overview-missing" data-missing-date="${date}" x="${number(cx)}" y="${number(cy)}" text-anchor="middle" dominant-baseline="central"><title>${date}，未记录</title>×</text>`);
        return;
      }
      const reasons = item.targetReasonDetails ?? item.targetReasons ?? [];
      if (!reasons.length) return;
      const bedY = y(item.bedNorm);
      const wakeY = y(item.wakeNorm);
      if (!finite(bedY) || !finite(wakeY)) return;
      const ring = (type, cy, name, time) => {
        const reason = reasons.find((reason) => reason.type === type);
        if (!reason) return;
        const delta = finite(reason.minutes) ? `比当晚目标晚 ${reason.minutes} 分钟` : "触发延后标记";
        const title = `${date}，${name} ${clock(time)}，${delta}`;
        marks.push(`<circle class="overview-anomaly" data-mark="${type}" data-mark-date="${date}" cx="${number(cx)}" cy="${number(cy)}" r="3.5"><title>${title}</title></circle>`);
      };
      ring("late-bed", bedY, "就寝", item.bedNorm);
      ring("late-wake", wakeY, "离床", item.wakeNorm);
      if (reasons.some((reason) => reason.type === "short-sleep")) {
        const cy = (bedY + wakeY) / 2;
        marks.push(`<path class="overview-short" data-mark="short-sleep" data-mark-date="${date}" d="M ${number(cx)} ${number(cy - 3.5)} l 3.5 3.5 -3.5 3.5 -3.5 -3.5 Z"><title>${date}，记录时段不足 6 小时</title></path>`);
      }
    });
    return marks.join("");
  }

  function renderArchive(model, { selectedMonth = "", selectedDate = "" } = {}) {
    const months = modelMonths(model);
    const range = chartRange(model);
    const spansYears = new Set(months.map((month) => monthParts(month).year)).size > 1;
    const latestKey = months.at(-1)?.key;
    return months.map((month) => {
      const parts = monthParts(month);
      const days = monthDays(month);
      const byDate = new Map(days.map((day) => [day.date, day]));
      const observations = days.map(observation).filter(Boolean);
      const missing = days.filter((day) => !observation(day)).length;
      const marked = observations.filter((observed) => hasMark(observed.item)).length;
      const totalDays = new Date(Date.UTC(parts.year, parts.number, 0)).getUTCDate();
      const x = (day) => 7 + (day - 1) / (totalDays - 1) * 180;
      const y = (minutes) => 4 + getTimePosition(minutes, range) / 100 * 44;
      const selected = validDate(selectedDate) && byDate.has(selectedDate) && Boolean(observation(byDate.get(selectedDate)));
      const titleId = `archive-title-${parts.key}`;
      const descriptionId = `archive-description-${parts.key}`;
      const marks = [];
      for (let dayNumber = 1; dayNumber <= totalDays; dayNumber += 1) {
        const date = `${parts.key}-${String(dayNumber).padStart(2, "0")}`;
        const day = byDate.get(date);
        const observed = day && observation(day);
        const point = number(x(dayNumber));
        marks.push(`<line class="glyph-calendar-tick" x1="${point}" y1="53" x2="${point}" y2="51" stroke="#cfcfc2" stroke-width="1"></line>`);
        if (!day) continue; // Dates outside the observed span stay blank.
        if (!observed) {
          marks.push(`<g class="glyph-missing" data-missing-date="${date}"><title>${date}，未记录，不是观察时刻</title><path d="M ${number(x(dayNumber) - 1.7)} 49 L ${number(x(dayNumber) + 1.7)} 53 M ${number(x(dayNumber) + 1.7)} 49 L ${number(x(dayNumber) - 1.7)} 53" fill="none" stroke="#9b681c" stroke-width="1.2"></path></g>`);
          continue;
        }
        const alert = hasMark(observed.item);
        const label = observationLabel(date, observed);
        marks.push(`<g class="glyph-day${alert ? " is-alert" : ""}${date === selectedDate ? " is-selected" : ""}" data-archive-date="${date}"><title>${escapeHtml(label)}</title><line class="glyph-span" x1="${point}" y1="${number(y(observed.bed))}" x2="${point}" y2="${number(y(observed.wake))}" stroke="#bcc4b7" stroke-width="1"></line><circle class="glyph-end bed" cx="${point}" cy="${number(y(observed.bed))}" r="1.5" fill="#2f6fae"></circle><circle class="glyph-end wake" cx="${point}" cy="${number(y(observed.wake))}" r="1.5" fill="#c95655"></circle>${alert ? `<circle class="glyph-alert" cx="${point}" cy="57" r="1.6" fill="#9b681c"></circle>` : ""}</g>`);
      }
      const active = parts.key === selectedMonth;
      const latest = parts.key === latestKey;
      const accessibleLabel = `查看 ${parts.label}，${observations.length} 晚记录，${marked} 晚有时间标记${missing ? `，${missing} 天未记录` : ""}`;
      return `<article class="archive-month${active ? " is-active" : ""}${selected ? " is-selected" : ""}${latest ? " is-latest" : ""}" data-month-section="${parts.key}">
        <div class="archive-month-top"><button type="button" class="archive-month-button" data-month-target="${parts.key}" aria-pressed="${active}" aria-label="${escapeHtml(accessibleLabel)}">${spansYears ? `${parts.year}年` : ""}${formatMonth(month)}</button><span class="archive-month-count">${observations.length} 晚</span></div>
        <svg class="archive-month-chart" viewBox="0 0 194 60" preserveAspectRatio="none" role="img" aria-labelledby="${titleId} ${descriptionId}"><title id="${titleId}">${parts.label}的每日时段</title><desc id="${descriptionId}">横向为本月完整日历，纵向为同一跨午夜时间轴 ${escapeHtml(axisTime(range.min, true))} 至 ${escapeHtml(axisTime(range.max, true))}。蓝点为就寝，珊瑚点为离床；两端之间为记录时段。观察段外留空，叉号为真正缺记日；琥珀点为时间标记。</desc>${marks.join("")}</svg>
        <div class="archive-month-foot"><span>01</span>${latest ? '<span class="archive-month-status">最新</span>' : ""}<span>${totalDays}</span></div>
      </article>`;
    }).join("");
  }

  function renderMonthSection(month, model, { selectedDate = "", chapterIndex } = {}) {
    const parts = monthParts(month);
    if (!parts) return "";
    const days = monthDays(month);
    const range = chartRange(model, month);
    const ticks = timeTicks(range);
    const observations = days.map(observation).filter(Boolean);
    const missingDays = days.filter((day) => !observation(day));
    const marked = observations.filter((observed) => hasMark(observed.item)).length;
    const chronologicalIndex = modelMonths(model).findIndex((candidate) => candidate.key === parts.key);
    // chapterIndex is zero based, matching chronologicalMonths.findIndex().
    const index = Number.isInteger(chapterIndex) && chapterIndex >= 0 ? chapterIndex : Math.max(0, chronologicalIndex);
    const titleId = `month-title-${parts.key}`;
    const scale = ticks.map((tick, tickIndex) => {
      const first = tickIndex === 0;
      const last = tickIndex === ticks.length - 1;
      const smallScreenHide = !first && !last && tickIndex % 2 === 1;
      return `<span class="month-time-label${first ? " is-first" : ""}${last ? " is-last" : ""}${smallScreenHide ? " small-screen-hide" : ""}" style="left:${percentage(tick, range)}%">${escapeHtml(axisTime(tick, (first || last) && range.max - range.min >= 1440))}</span>`;
    }).join("");
    const guides = ticks.map((tick) => `<i class="day-guide" style="left:${percentage(tick, range)}%"></i>`).join("");
    const rows = days.map((day) => {
      const date = day.date;
      const observed = observation(day);
      const dateLabel = date.slice(8);
      if (!observed) {
        const message = day.item ? "时刻不可用" : "未记录";
        return `<div class="almanac-day is-missing" data-missing-date="${date}" role="note" aria-label="${date}，${message}"><span class="day-date">${dateLabel}</span><span class="day-track" aria-hidden="true"></span><span class="day-context">${message}</span></div>`;
      }
      const item = observed.item;
      const selected = date === selectedDate;
      const alert = hasMark(item);
      const target = targetFor(item);
      const targetMarks = target ? `<i class="day-target bed" style="left:${percentage(target.bed, range)}%" title="当晚就寝目标 ${escapeHtml(target.bedTime)}"></i><i class="day-target wake" style="left:${percentage(target.wake, range)}%" title="当晚离床目标 ${escapeHtml(target.wakeTime)}"></i>` : "";
      const tags = tagsFor(item);
      const note = typeof item.note === "string" ? item.note : "";
      const context = tags.length ? tags.join("、") : note ? "备注" : "";
      const noteSign = note ? `<span class="day-note-sign" title="${escapeHtml((item.noteIsExcerpt ? "备注摘录：" : "生活备注：") + note)}" aria-hidden="true">↗</span>` : "";
      const week = WEEKDAYS[new Date(`${date}T12:00:00Z`).getUTCDay()];
      const label = `${observationLabel(date, observed)}${tags.length ? `，生活情境：${tags.join("、")}` : ""}${note ? `，有${item.noteIsExcerpt ? "备注摘录" : "生活备注"}` : ""}`;
      return `<button type="button" class="almanac-day${selected ? " is-selected" : ""}${alert ? " is-alert" : ""}" data-date="${date}" aria-pressed="${selected}" aria-label="${escapeHtml(label)}" title="${escapeHtml(`${date} 星期${week} · ${item.bedTime} → ${item.wakeTime} · ${durationLabel(observed.duration)}`)}"><span class="day-date">${dateLabel}${alert ? '<i class="day-mark" aria-hidden="true"></i>' : ""}</span><span class="day-track" aria-hidden="true">${guides}${targetMarks}<i class="day-span" style="left:${percentage(observed.bed, range)}%;width:${number(getTimePosition(observed.wake, range) - getTimePosition(observed.bed, range))}%"></i><i class="day-end bed" style="left:${percentage(observed.bed, range)}%"></i><i class="day-end wake" style="left:${percentage(observed.wake, range)}%"></i></span><span class="day-context" title="${escapeHtml(context)}">${escapeHtml(context)}${noteSign}</span></button>`;
    }).join("");
    const missingLabel = missingDays.length ? ` · ${missingDays.length} 天未记录` : "";
    const markedLabel = marked ? `${marked} 晚触发时间规则` : observations.length ? "各晚均在当晚时间规则内" : "尚无已记录的夜晚";
    const datesLabel = days.length ? `${days[0].date.slice(5).replace("-", ".")}—${days.at(-1).date.slice(5).replace("-", ".")}` : "";
    return `<section class="month-section" id="month-${parts.key}" data-month-section="${parts.key}" aria-labelledby="${titleId}">
      <header class="month-header"><div><div class="month-chapter-kicker">第${chineseNumber(index + 1)}章 / ${parts.key.replace("-", ".")}</div><h3 class="month-title" id="${titleId}">${formatMonth(month)}，${chineseNumber(observations.length)}页日常</h3></div><span class="month-meta">${observations.length} 晚 · ${marked} 次标记</span></header>
      <div class="month-axis" aria-hidden="true"><span class="axis-date-label">日期</span><div class="month-time-scale">${scale}</div><span class="axis-context-label">情境</span></div>
      <div class="month-rows" role="group" aria-label="${parts.label}逐夜记录">${rows || '<p class="trend-empty">这个月尚无记录。</p>'}</div>
      <footer class="month-footnote"><span>点选一行，读这一天的时刻与备注。</span><span${marked ? ' class="has-time-mark"' : ""}>${markedLabel}${missingLabel}${datesLabel ? ` · ${datesLabel}` : ""}</span></footer>
    </section>`;
  }

  return { renderArchive, renderMonthSection, renderMonthComparison, renderOverviewMarks, getTimePosition, formatMonth };
});
