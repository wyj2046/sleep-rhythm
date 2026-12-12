(function (root, factory) {
  const api = factory(typeof module !== "undefined" && module.exports ? require("./trend-core.js") : root.SleepTrendCore);
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.SleepReviewView = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (core) {
  "use strict";

  const pad = (n) => String(n).padStart(2, "0");
  const shortDate = (date) => date.slice(5).replace("-", ".");
  const rounded = (minutes) => Math.round(minutes);
  const html = (text) => String(text ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]);
  const dayNumber = core.dateToDayNumber;
  const reasonTypes = [
    ["marked", "全部", "markedCount"],
    ["late-bed", "就寝", "lateBedCount"],
    ["late-wake", "离床", "lateWakeCount"],
    ["short-sleep", "不足 6h", "shortCount"],
  ];

  function clock(minutes) {
    if (!Number.isFinite(minutes)) return "—";
    const n = ((rounded(minutes) % 1440) + 1440) % 1440;
    return `${pad(Math.floor(n / 60))}:${pad(n % 60)}`;
  }

  function duration(minutes) {
    if (!Number.isFinite(minutes)) return "—";
    const n = rounded(minutes);
    return `${Math.floor(n / 60)}h${pad(n % 60)}`;
  }

  function bedLabel(items) {
    if (items.length && items.every((item) => item.bedTimeKind === "bed")) return "上床";
    if (items.length && items.every((item) => item.bedTimeKind === "asleep")) return "估计睡着";
    return "就寝";
  }

  function matchesReason(item, type) {
    if (!type) return true;
    const reasons = item.targetReasonDetails || item.targetReasons || [];
    if (type === "marked") return reasons.length > 0;
    if (type === "unmarked") return reasons.length === 0;
    return reasons.some((reason) => reason.type === type);
  }

  function describeReasons(item) {
    return (item.targetReasonDetails || item.targetReasons || []).map((reason) => {
      if (reason.type === "late-bed") return `${bedLabel([item])}比目标晚 ${reason.minutes} 分钟`;
      if (reason.type === "late-wake") return `离床比目标晚 ${reason.minutes} 分钟`;
      return "记录时段不足 6 小时";
    });
  }

  function periodRange(period) {
    if (!period.count) return "";
    const sameYear = period.startDate.slice(0, 4) === period.endDate.slice(0, 4);
    const label = (date) => sameYear ? shortDate(date) : date.replaceAll("-", ".");
    const size = period.count === period.expectedDays ? period.count : `${period.count}/${period.expectedDays}`;
    return `${label(period.startDate)} — ${label(period.endDate)}　·　${size} 晚`;
  }

  function difference(label, previous, current, color) {
    const delta = rounded(current) - rounded(previous);
    if (!delta) return label + "时间不变";
    return `${label}${delta > 0 ? "晚" : "早"}了 <b class="${color}">${Math.abs(delta)}</b> 分钟`;
  }

  function summary({ current, previous }) {
    if (!current.count) return { title: "日常，有它的页码。", intro: "记下昨晚到今早的两个时刻，开始第一篇日记。", range: "", stats: "" };
    const { count, expectedDays, items, markedCount, onlyWakeCount } = current;
    const bothFull = count === expectedDays && previous.count === previous.expectedDays && previous.count > 0;
    const label = bedLabel([...previous.items, ...items]);
    const range = `<b>${periodRange(current)}</b>${previous.count ? `<span>对比 ${periodRange(previous)}</span>` : ""}`;
    const stats = [
      ["medianBed", `${label}中位时刻`, "sleep-text", clock],
      ["medianWake", "离床中位时刻", "wake-text", clock],
      ["medianDuration", "时段中位数", "", duration],
    ].map(([key, heading, color, format]) =>
      `<div><span>${heading}</span><strong class="${color}">${format(current[key]).replace("h", "<em>h</em>")}</strong><small>上期 ${format(previous[key])}</small></div>`,
    ).join("");
    let title = `近 ${expectedDays} 天，记下了 ${count} 晚。`;
    let intro = previous.count ? "有日期尚未记录。中位数仅按两期各自已记录的夜晚计算。" : "继续记录，积累满两个周期后就能看见变化。";
    if (bothFull) {
      const bed = difference(label, previous.medianBed, current.medianBed, "sleep-text");
      const wake = difference("离床", previous.medianWake, current.medianWake, "wake-text");
      title = `<span>${bed}，</span><span>${wake}。</span>`;
      const lastHalf = items.slice(-Math.floor(count / 2)).filter((item) => matchesReason(item, "marked")).length;
      if (!markedCount) intro = `按中位数比较。这 ${count} 晚都没有触发时间标记。`;
      else if (current.lateWakeCount === count) {
        intro = `按中位数比较。这 ${count} 晚都有离床标记${onlyWakeCount ? `，其中 ${onlyWakeCount} 晚仅有这一项标记` : ""}。`;
      } else if (count === 28) {
        intro = `按中位数比较。${markedCount} 晚有标记，其中 ${lastHalf} 晚在最近两周。`;
      } else {
        intro = `按中位数比较。${markedCount} 晚有标记${onlyWakeCount ? `，其中 ${onlyWakeCount} 晚仅离床偏晚` : ""}。`;
      }
    }
    return { title, intro, range, stats };
  }

  function filters(period, active) {
    return reasonTypes.map(([key, label, prop]) =>
      `<button type="button" data-mark-filter="${key}" aria-pressed="${active === key}" ${period[prop] ? "" : "disabled"}>${label} ${period[prop]}</button>`,
    ).join("");
  }

  function markList(period, active) {
    const items = period.items.filter((item) => matchesReason(item, active)).reverse();
    return items.map((item) => `<button type="button" class="mark-row" data-read-date="${item.date}">
      <span><b>${shortDate(item.date)}</b><small>${item.bedTime} → ${item.wakeTime}</small></span>
      <em>${describeReasons(item).map(html).join(" · ")}</em><span aria-hidden="true">↗</span>
    </button>`).join("") || '<p class="muted">这一期没有匹配的时间标记。</p>';
  }

  // Consecutive tags must be explicitly recorded on adjacent calendar dates.
  // Notes are never classified, and tag frequencies describe the sample only.
  function context(period) {
    const { items, count, expectedDays } = period;
    if (!count) return "";
    const groups = new Map();
    for (const item of items) {
      for (const tag of new Set(item.tags)) {
        if (!groups.has(tag)) groups.set(tag, []);
        groups.get(tag).push(item);
      }
    }
    const last = items.at(-1);
    let longest = [];
    let label;
    for (const tag of last.tags) {
      const run = [last];
      for (let i = items.length - 2; i >= 0; i--) {
        if (!items[i].tags.includes(tag) || dayNumber(run[0].date) !== dayNumber(items[i].date) + 1) break;
        run.unshift(items[i]);
      }
      if (run.length > longest.length) { longest = run; label = tag; }
    }
    const lines = [];
    if (expectedDays === 28 && count === 28) {
      const byWeek = Array.from({ length: 4 }, (_, i) => items.slice(i * 7, i * 7 + 7)
        .filter((item) => matchesReason(item, "late-wake")).length);
      lines.push(`过去四周，从前到后每周有离床标记的晚数依次为 ${byWeek.join("、")}。`);
    }
    if (longest.length > 1) {
      const first = longest[0];
      const onTime = longest.every((item) => item.bedNorm <= core.normalizeNightTime(item.appliedTarget.targetBed, "bed"));
      lines.push(`${shortDate(first.date)} 至 ${shortDate(last.date)}，你连续 ${longest.length} 晚标了「${html(label)}」。${onTime ? `这几晚的${bedLabel(longest)}时刻都没有晚于目标。` : ""}<button type="button" data-read-date="${first.date}">从这晚读起 ↗</button>`);
    } else if (period.markedCount) {
      const latest = items.filter((item) => matchesReason(item, "marked")).at(-1);
      lines.push(`最近一次标记在 ${shortDate(latest.date)}，${describeReasons(latest).map(html).join("、")}。<button type="button" data-read-date="${latest.date}">读这一晚 ↗</button>`);
    }
    const links = [...groups.entries()].sort((a, b) => b[1].length - a[1].length).map(([tag, list]) =>
      `<button type="button" data-context-tag="${html(tag)}">${html(tag)} · ${list.length} 晚</button>`).join("");
    if (!lines.length && !links) return "";
    return `<h2>回看线索</h2><div>${lines.map((line) => `<p>${line}</p>`).join("")}
      ${links ? `<div class="context-tags"><span>本期标签</span>${links}</div>` : ""}</div>`;
  }

  function weekOf(period, date) {
    return Math.floor((dayNumber(date) - dayNumber(period.startDate)) / 7);
  }

  function graph(period, { selectedDate, firstDate, week = null } = {}) {
    const { items, startDate, expectedDays } = period;
    if (!items.length) return { body: "", dates: [] };
    const span = week === null ? expectedDays : 7;
    const dense = span > 7;
    const begin = dayNumber(startDate) + (week || 0) * 7;
    const dates = Array.from({ length: span }, (_, index) => core.dayNumberToDate(begin + index));
    const byDate = new Map(items.map((item) => [item.date, item]));
    const visible = dates.filter((date) => byDate.has(date));

    // Keep one scale across all weeks. Pad both ends to fit the direct labels.
    const targets = items.map((item) => {
      const { targetBed, targetWake } = item.appliedTarget;
      const bed = core.normalizeNightTime(targetBed, "bed");
      return { bed, wake: bed + core.sleepDuration(targetBed, targetWake) };
    });
    const same = (key) => targets.every((t) => t[key] === targets[0][key]);
    const low = Math.min(22 * 60 + 45, ...items.map((item) => item.bedNorm), ...targets.map((t) => t.bed));
    const high = Math.max(33 * 60, ...items.map((item) => item.bedNorm + item.duration), ...targets.map((t) => t.wake));
    const padding = Math.max(100, (high - low) / 5);
    const min = low - padding;
    const max = high + padding;
    const y = (minutes) => ((minutes - min) * 100 / (max - min)).toFixed(3) + "%";
    const ticks = [];
    const addTick = (value, cls) => {
      if (!ticks.some((tick) => Math.abs(tick.value - value) < (max - min) / 9)) ticks.push({ value, cls });
    };
    if (same("bed")) addTick(targets[0].bed, "target sleep-text");
    if (same("wake")) addTick(targets[0].wake, "target wake-text");
    const step = Math.max(120, Math.ceil((max - min) / 6 / 60) * 60);
    for (let t = Math.ceil(low / 60) * 60; t <= high; t += step) addTick(t, "");
    const axis = ticks.sort((a, b) => a.value - b.value).map(({ value, cls }) =>
      `<span class="${cls}" style="top:${y(value)}">${clock(value)}</span>`).join("");

    const columns = dates.map((date, index) => {
      const item = byDate.get(date);
      const day = new Date(date + "T12:00:00Z");
      const weekday = "周" + "日一二三四五六"[day.getUTCDay()];
      const label = dense
        ? (index % 7 === 0 || index === span - 1 ? shortDate(date) : "")
        : `${day.getUTCDate()}日<em> · ${weekday}</em>`;
      if (!item) {
        const missing = date >= (firstDate || items[0].date);
        return `<div class="review-night blank" role="note" aria-label="${date}，${missing ? "未记录" : "记录开始前"}">
          <span class="trajectory">${missing ? "×" : ""}</span><span class="night-foot"><span>${label}</span></span>
        </div>`;
      }
      const actualWake = item.bedNorm + item.duration;
      const target = targets[items.indexOf(item)];
      const pin = (minutes, kind, color, offset) => {
        const point = y(minutes);
        const mark = matchesReason(item, "late-" + kind);
        const line = same(kind) ? "" : `<i class="night-target ${color}" style="top:${y(target[kind])}"></i>`;
        const text = dense ? "" : `<span class="night-time ${color}" style="top:calc(${point} + ${offset}px)">${clock(minutes)}</span>`;
        return `${line}<i class="night-pin ${color}${mark ? " is-late" : ""}" style="top:${point}"></i>${text}`;
      };
      const selected = selectedDate === date;
      const short = matchesReason(item, "short-sleep");
      const tag = html(item.tags[0] || "");
      const description = `${date} ${weekday}，${bedLabel([item])} ${item.bedTime}，离床 ${item.wakeTime}，记录时段 ${duration(item.duration)}，${describeReasons(item).join("，") || "未触发标记"}`;
      return `<button type="button" class="review-night" data-review-date="${date}" aria-pressed="${selected}" aria-label="${html(description)}" tabindex="${selected || (!visible.includes(selectedDate) && date === visible[0]) ? 0 : -1}">
        <span class="trajectory" aria-hidden="true">
          <i class="night-stem" style="top:${y(item.bedNorm)};bottom:calc(100% - ${y(actualWake)})"></i>
          ${pin(item.bedNorm, "bed", "sleep-text", -21)}${pin(actualWake, "wake", "wake-text", 21)}
          ${short ? `<span class="night-short" style="top:${y(item.bedNorm + item.duration / 2)}">&lt;6h</span>` : ""}
        </span>
        <span class="night-foot" aria-hidden="true"><span>${label}</span><small>${tag}</small></span>
      </button>`;
    }).join("");
    return {
      dates,
      dense,
      body: `<div class="review-axis" aria-hidden="true">${axis}</div><div class="night-columns" style="--days:${span}">${columns}</div>`,
    };
  }

  function reading(item, { page, previous, next, modal, extra = "" }) {
    const date = new Date(item.date + "T12:00:00Z");
    const weekday = "周" + "日一二三四五六"[date.getUTCDay()];
    const reasons = describeReasons(item);
    const target = item.appliedTarget;
    const tags = item.tags.map((tag) => `<span>${html(tag)}</span>`).join("");
    return `<div class="review-leaf">
      <div class="folio"><span>第 ${page} 页　·　${date.getUTCFullYear()}</span><div class="turn">
        <button type="button" data-read-step="-1" aria-label="上一晚" ${previous ? "" : "disabled"}>←</button>
        <button type="button" data-read-step="1" aria-label="下一晚" ${next ? "" : "disabled"}>→</button>
        ${modal ? '<button type="button" data-reader-close aria-label="关闭当晚详情" autofocus>×</button>' : ""}
      </div></div>
      <h3>${date.getUTCMonth() + 1} 月 ${date.getUTCDate()} 日<small>${weekday}</small></h3>
      <div class="detail-times">
        <div><small>${bedLabel([item])}</small><b class="sleep-text">${item.bedTime}</b></div>
        <div><small>离床</small><b class="wake-text">${item.wakeTime}</b></div>
        <div><small>记录时段</small><b>${duration(item.duration)}</b></div>
      </div>
      <div class="review-reasons">${reasons.length ? reasons.map((reason) =>
        `<p><i class="review-ring" aria-hidden="true"></i>${html(reason)}</p>`).join("") : '<p class="muted">当晚没有触发时间标记。</p>'}</div>
      <p class="note-title">生活备注${tags}</p>
      <p class="detail-note note-copy">${html(item.note) || "这晚没有填写备注。"}</p>
      ${extra}
      <p class="review-target">当晚目标　${target.targetBed} / ${target.targetWake} · 延后超过 ${target.driftThreshold} 分钟标记</p>
      <button type="button" class="detail-edit" data-read-edit="${item.date}">编辑这一晚 <span aria-hidden="true">↗</span></button>
    </div>`;
  }

  return { clock, duration, summary, context, graph, weekOf, bedLabel, filters, markList, matchesReason, reading };
});
