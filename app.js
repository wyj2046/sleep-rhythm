(function () {
  const STORAGE_KEY = "sleep-rhythm.entries.v1";
  const SETTINGS_KEY = "sleep-rhythm.settings.v1";
  const CHART_PREFS_KEY = "sleep-rhythm.chart-prefs.v1";
  const CLOUD_QUEUE_KEY = "sleep-rhythm.cloud-queue.v1";
  const FIREBASE_SDK_VERSION = "12.13.0";
  const TARGET_HISTORY_VERSION = 1;
  const WAKE_620_EFFECTIVE_FROM = "2026-08-31";
  const tags = ["工作", "娱乐", "运动", "社交", "补觉", "折腾", "去医院", "生病", "失眠"];
  const legacyDefaultSettings = {
    targetBed: "23:30",
    targetWake: "07:30",
    driftThreshold: 45,
  };
  const defaultSettings = {
    targetBed: "23:00",
    targetWake: "06:20",
    driftThreshold: 30,
  };
  const knownTargetHistory = [
    { effectiveFrom: "2026-05-29", targetBed: "23:00", targetWake: "06:50", driftThreshold: 30 },
    { effectiveFrom: "2026-07-11", targetBed: "23:00", targetWake: "06:30", driftThreshold: 30 },
    { effectiveFrom: WAKE_620_EFFECTIVE_FROM, ...defaultSettings },
  ];
  const trendCore = window.SleepTrendCore;
  const entryDetails = window.SleepEntryDetails;
  const almanacView = window.SleepAlmanacView;
  const reviewView = window.SleepReviewView;

  if (!trendCore) {
    throw new Error("SleepTrendCore failed to load.");
  }

  let pendingLocalSnapshotHistory = null;
  const state = {
    entries: loadEntries(),
    settings: loadSettings(),
  };
  if (pendingLocalSnapshotHistory) {
    const localSnapshotBackfill = backfillTargetSnapshots(state.entries, pendingLocalSnapshotHistory);
    state.entries = localSnapshotBackfill.entries;
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(state.settings));
    if (localSnapshotBackfill.upserts.length) {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state.entries));
    }
  }
  const syncState = {
    configured: false,
    ready: false,
    loading: false,
    user: null,
    auth: null,
    db: null,
    provider: null,
    firebase: null,
    pendingTimer: 0,
    googleReady: false,
    lastSyncAt: "",
    flushPromise: null,
  };
  const trendUi = {
    selectedDate: "",
    activeMonth: "",
    showHistory: false,
    summaryDays: 7,
    showMedian: loadChartPreferences().showMedian !== false,
    followLatest: true,
  };
  const workspaceUi = { page: "journal", noticeTimer: 0 };
  const reviewUi = { current: null, date: "", week: 0, markFilter: "marked", followLatest: true };
  const ledgerUi = { monthCount: 1, matches: [] };
  const readerUi = { source: "", date: "" };
  const cloudQueue = loadCloudQueue();
  const formDraftState = { entryDirty: false, settingsDirty: false };

  const $ = (selector) => document.querySelector(selector);
  const els = {
    form: $("#entryForm"),
    settingsForm: $("#settingsForm"),
    editingId: $("#editingId"),
    sleepDate: $("#sleepDate"),
    bedTime: $("#bedTime"),
    wakeTime: $("#wakeTime"),
    bedTimeKind: $("#bedTimeKind"),
    sleepOnsetTime: $("#sleepOnsetTime"),
    finalWakeTime: $("#finalWakeTime"),
    awakeMinutes: $("#awakeMinutes"),
    morningFeeling: $("#morningFeeling"),
    sleepDetails: $("#sleepDetails"),
    entryMessage: $("#entryMessage"),
    note: $("#note"),
    tagGrid: $("#tagGrid"),
    targetBed: $("#targetBed"),
    targetWake: $("#targetWake"),
    driftThreshold: $("#driftThreshold"),
    driftValue: $("#driftValue"),
    targetEffectiveStatus: $("#targetEffectiveStatus"),
    targetHistoryList: $("#targetHistoryList"),
    statsGrid: $("#statsGrid"),
    summaryText: $("#summaryText"),
    periodSwitch: $(".period-switch"),
    dataFreshness: $("#dataFreshness"),
    recordCoverage: $("#recordCoverage"),
    checkSyncBtn: $("#checkSyncBtn"),
    historyToggle: $("#historyToggle"),
    entrySearch: $("#entrySearch"),
    recordTodayLink: $(".record-link"),
    chart: $("#trendChart"),
    rangeLabel: $("#rangeLabel"),
    trendTitle: $("#trendTitle"),
    trendDescription: $("#trendDescription"),
    trendSourceStatus: $("#trendSourceStatus"),
    medianToggle: $("#medianToggle"),
    monthJump: $("#monthJump"),
    monthCharts: $("#monthCharts"),
    dayDetail: $("#dayDetail"),
    anomalyList: $("#anomalyList"),
    entryList: $("#entryList"),
    resetFormBtn: $("#resetFormBtn"),
    clearAllBtn: $("#clearAllBtn"),
    exportCsvBtn: $("#exportCsvBtn"),
    exportJsonBtn: $("#exportJsonBtn"),
    importJsonInput: $("#importJsonInput"),
    cloudBadge: $("#cloudBadge"),
    cloudStatus: $("#cloudStatus"),
    signInBtn: $("#signInBtn"),
    signOutBtn: $("#signOutBtn"),
    syncNowBtn: $("#syncNowBtn"),
    googleButtonHost: $("#googleButtonHost"),
    recordDialog: $("#recordDialog"),
    settingsDialog: $("#settingsDialog"),
    recordDialogTitle: $("#recordDialogTitle"),
    journalPage: $("#journalPage"),
    ledgerPage: $("#ledgerPage"),
    archivePage: $("#archivePage"),
    trendWorkspace: $("#trendWorkspace"),
    journalTitle: $("#journalTitle"),
    recentWorkspace: $("#recentWorkspace"),
    reviewGraph: $("#reviewGraph"),
    reviewDetail: $("#reviewDetail"),
    reviewContext: $("#reviewContext"),
    weekSteps: $("#weekSteps"),
    readRecent: $("#readRecent"),
    monthInfo: $("#monthInfo"),
    monthRows: $("#monthRows"),
    miniArchive: $("#miniArchive"),
    readerDialog: $("#readerDialog"),
    readerBody: $("#readerBody"),
    marksDialog: $("#marksDialog"),
    markFilters: $("#markFilters"),
    reasonFilter: $("#reasonFilter"),
    tagFilter: $("#tagFilter"),
    ledgerScope: $("#ledgerScope"),
    loadEntriesBtn: $("#loadEntriesBtn"),
    headerDate: $("#headerDate"),
    journalIntro: $("#journalIntro"),
    archiveTitle: $("#archiveTitle"),
    consecutiveSummary: $("#consecutiveSummary"),
    monthPreviousBtn: $("#monthPreviousBtn"),
    monthNextBtn: $("#monthNextBtn"),
    continuousOverview: $("#continuousOverview"),
    appNotice: $("#appNotice"),
    backupMenu: $("#backupMenu"),
  };

  init();

  function init() {
    if (!almanacView || !reviewView) throw new Error("Sleep journal views failed to load.");
    els.tagFilter.innerHTML = '<option value="">全部标签</option>' + tags.map((tag) => `<option>${escapeHtml(tag)}</option>`).join("");
    ensureCloudElements();
    renderTags();
    hydrateForms();
    updateTrendSourceStatus("local");
    els.medianToggle.checked = trendUi.showMedian;
    bindEvents();
    showPage("journal");
    render();
    initCloudSync();
  }

  function bindEvents() {
    els.form.addEventListener("submit", saveEntry);
    els.form.addEventListener("input", () => {
      els.entryMessage.hidden = true;
      renderEntryTiming();
    });
    els.form.addEventListener("change", renderEntryTiming);
    els.resetFormBtn.addEventListener("click", () => {
      if (resetEntryForm()) renderRecordHeading();
    });
    els.settingsForm.addEventListener("submit", saveSettings);
    ["input", "change"].forEach((eventName) => {
      els.form.addEventListener(eventName, () => { formDraftState.entryDirty = true; renderRecordAction(); });
      els.settingsForm.addEventListener(eventName, () => { formDraftState.settingsDirty = true; });
    });
    els.sleepDate.addEventListener("change", renderRecordHeading);
    document.querySelectorAll("[data-page-target]").forEach((button) => {
      button.addEventListener("click", () => showPage(button.dataset.pageTarget));
    });
    let currentDay = todayString();
    function refreshDay() {
      if (document.hidden) return;
      const today = todayString();
      if (today === currentDay) return;
      currentDay = today;
      if (!formDraftState.entryDirty && !els.editingId.value) els.sleepDate.value = today;
      renderEntryTiming();
      const analysis = analyzeEntries();
      renderStats(analysis);
      renderAnomalies();
    }
    document.addEventListener("visibilitychange", refreshDay);
    window.addEventListener("pageshow", refreshDay);
    window.addEventListener("focus", refreshDay);
    document.querySelectorAll("[data-open-record]").forEach((button) => {
      button.addEventListener("click", (event) => {
        event.preventDefault();
        refreshDay();
        openTodayOrDraft();
      });
    });
    document.querySelectorAll("[data-open-settings]").forEach((button) => {
      button.addEventListener("click", () => openDialog(els.settingsDialog));
    });
    document.querySelectorAll("[data-close-dialog]").forEach((button) => {
      button.addEventListener("click", () => closeDialog(button.closest("dialog")));
    });
    [els.recordDialog, els.settingsDialog, els.readerDialog, els.marksDialog].forEach((dialog) => {
      dialog.addEventListener("click", (event) => {
        if (event.target !== dialog) return;
        const bounds = dialog.getBoundingClientRect();
        if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) closeDialog(dialog);
      });
    });
    els.monthPreviousBtn.addEventListener("click", () => moveMonth(-1));
    els.monthNextBtn.addEventListener("click", () => moveMonth(1));
    els.continuousOverview.addEventListener("toggle", () => {
      if (els.continuousOverview.open && trendUi.model) renderOverviewChart(trendUi.model);
    });
    els.driftThreshold.addEventListener("input", () => {
      els.driftValue.textContent = `${Number(els.driftThreshold.value) || defaultSettings.driftThreshold} 分钟`;
    });
    els.clearAllBtn.addEventListener("click", clearAll);
    for (const [button, action] of [[els.exportCsvBtn, exportCsv], [els.exportJsonBtn, exportJson]]) {
      button.addEventListener("click", () => {
        action();
        els.backupMenu.open = false;
        els.backupMenu.querySelector("summary").focus();
      });
    }
    document.addEventListener("click", (event) => {
      if (els.backupMenu.open && !event.target.closest("#backupMenu")) els.backupMenu.open = false;
    });
    els.importJsonInput.addEventListener("change", importJson);
    els.signInBtn.addEventListener("click", signInWithGoogle);
    els.signOutBtn.addEventListener("click", signOutCloud);
    els.syncNowBtn.addEventListener("click", refreshCloudData);
    els.checkSyncBtn.addEventListener("click", refreshCloudData);
    els.periodSwitch.addEventListener("click", (event) => {
      const button = event.target.closest("[data-summary-days]");
      if (!button) return;
      trendUi.summaryDays = Number(button.dataset.summaryDays);
      reviewUi.followLatest = true;
      const analysis = analyzeEntries();
      renderStats(analysis);
      renderAnomalies();
    });
    els.historyToggle.addEventListener("click", () => {
      trendUi.showHistory = !trendUi.showHistory;
      renderChart();
    });
    bindReviewEvents();
    els.entrySearch.addEventListener("input", refilterLedger);
    for (const field of [els.reasonFilter, els.tagFilter, els.ledgerScope]) field.addEventListener("change", refilterLedger);
    els.entryList.addEventListener("click", handleLedgerClick);
    els.loadEntriesBtn.addEventListener("click", () => {
      ledgerUi.monthCount++;
      renderLedgerRows({ append: true });
    });
    els.medianToggle.addEventListener("change", toggleMedian);
    els.monthJump.addEventListener("click", handleMonthJump);
    els.monthRows.addEventListener("click", handleMonthJump);
    els.miniArchive.addEventListener("toggle", () => {
      if (els.miniArchive.open && trendUi.model) renderMonthJump(trendUi.model);
    });
    els.monthInfo.addEventListener("click", (event) => {
      const key = event.target.closest("[data-month-read]")?.dataset.monthRead;
      if (!key) return;
      const section = $("#month-" + key);
      section?.querySelector("[data-date]")?.focus({ preventScroll: true });
      section?.scrollIntoView({ block: "start", behavior: prefersReducedMotion() ? "instant" : "smooth" });
    });
    els.monthCharts.addEventListener("click", handleTrendClick);
    els.monthCharts.addEventListener("keydown", handleTrendKeydown);
    els.dayDetail.addEventListener("click", handleDetailAction);
    let width = window.innerWidth;
    window.addEventListener("resize", debounce(() => {
      if (width === window.innerWidth) return;
      width = window.innerWidth;
      if (workspaceUi.page === "journal") renderRecentGraph();
      if (els.continuousOverview.open && trendUi.model) renderOverviewChart(trendUi.model);
    }, 120));
    document.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || !event.target.closest) return;
      if (els.backupMenu.open) {
        els.backupMenu.open = false;
        els.backupMenu.querySelector("summary").focus();
      } else if (trendUi.selectedDate && (event.target.closest("#monthCharts") || event.target.closest("#dayDetail"))) {
        clearTrendSelection();
      }
    });
  }

  function showPage(page) {
    workspaceUi.page = ["archive", "ledger"].includes(page) ? page : "journal";
    els.trendWorkspace.hidden = workspaceUi.page === "ledger";
    els.archivePage.hidden = workspaceUi.page !== "archive";
    els.journalPage.hidden = workspaceUi.page !== "journal";
    els.ledgerPage.hidden = workspaceUi.page !== "ledger";
    document.querySelectorAll("[data-page-target]").forEach((button) => {
      const active = button.dataset.pageTarget === workspaceUi.page;
      button.classList.toggle("active", active);
      button.classList.toggle("is-active", active);
      if (active) button.setAttribute("aria-current", "page");
      else button.removeAttribute("aria-current");
    });
    if (trendUi.model) {
      if (workspaceUi.page === "ledger") renderEntries(trendUi.model);
      else if (workspaceUi.page === "archive") renderChart();
      else {
        renderRecentGraph();
        if (els.continuousOverview.open) renderOverviewChart(trendUi.model);
      }
    }
    if (typeof window.scrollTo === "function") window.scrollTo({ top: 0, behavior: "instant" });
  }

  function openDialog(dialog) {
    if (dialog && !dialog.open && typeof dialog.showModal === "function") dialog.showModal();
  }

  function closeDialog(dialog) {
    // Closing a sheet keeps its draft, including the identity of an edited night.
    if (dialog && dialog.open && typeof dialog.close === "function") dialog.close();
  }

  function renderRecordHeading() {
    const editing = Boolean(els.editingId.value);
    els.recordDialogTitle.textContent = editing ? "编辑这一晚" : "记下这一晚";
    renderRecordAction();
  }

  function renderRecordAction() {
    const todayRecorded = state.entries.some((entry) => entry.date === todayString());
    const label = els.editingId.value ? "继续编辑" : formDraftState.entryDirty ? "继续记录" : todayRecorded ? "查看今天" : "记下昨夜";
    els.recordTodayLink.innerHTML = `${label} <span aria-hidden="true">↗</span>`;
  }

  function openTodayOrDraft() {
    if (formDraftState.entryDirty || els.editingId.value) return openRecordDialog();
    const today = todayString();
    const todayEntry = state.entries.find((entry) => entry.date === today);
    if (todayEntry) return editEntry(todayEntry);
    if (resetEntryForm()) openRecordDialog();
  }

  function openRecordDialog() {
    renderRecordHeading();
    renderEntryTiming();
    openDialog(els.recordDialog);
    els.recordDialog.scrollTop = 0;
    els.sleepDate.focus({ preventScroll: true });
  }

  function notify(message, tone = "success") {
    els.appNotice.textContent = message;
    els.appNotice.dataset.tone = tone;
    els.appNotice.hidden = false;
    clearTimeout(workspaceUi.noticeTimer);
    workspaceUi.noticeTimer = setTimeout(() => { els.appNotice.hidden = true; }, 6500);
  }

  function moveMonth(delta) {
    const model = trendUi.model;
    if (!model || !model.chronologicalMonths.length) return;
    const index = model.chronologicalMonths.findIndex((month) => month.key === trendUi.activeMonth);
    const month = model.chronologicalMonths[clamp(index + delta, 0, model.chronologicalMonths.length - 1)];
    if (!month) return;
    const latest = month.days.filter((day) => day.item).at(-1);
    trendUi.followLatest = false;
    trendUi.activeMonth = month.key;
    trendUi.selectedDate = latest ? latest.date : "";
    renderChart();
  }

  function ensureCloudElements() {
    if (!els.googleButtonHost && els.signInBtn) {
      els.googleButtonHost = document.createElement("div");
      els.googleButtonHost.className = "google-button-host";
      els.googleButtonHost.id = "googleButtonHost";
      els.googleButtonHost.hidden = true;
      els.signInBtn.before(els.googleButtonHost);
    }
  }

  function renderTags(selected = []) {
    els.tagGrid.innerHTML = tags
      .map(
        (tag) => `
          <label class="tag-chip">
            <input type="checkbox" name="tags" value="${escapeHtml(tag)}" ${selected.includes(tag) ? "checked" : ""}>
            <span>${escapeHtml(tag)}</span>
          </label>
        `,
      )
      .join("");
  }

  function hydrateForms() {
    // Cloud refreshes may finish after the user has started typing or editing.
    if (!formDraftState.entryDirty && !els.editingId.value) {
      els.sleepDate.value = todayString();
      els.bedTime.value = state.settings.targetBed;
      els.wakeTime.value = state.settings.targetWake;
    }
    if (!formDraftState.settingsDirty) {
      els.targetBed.value = state.settings.targetBed;
      els.targetWake.value = state.settings.targetWake;
      els.driftThreshold.value = state.settings.driftThreshold;
      els.driftValue.textContent = `${state.settings.driftThreshold} 分钟`;
    }
    renderTargetHistory();
    renderEntryTiming();
  }

  function renderEntryTiming() {
    const bed = els.bedTime.value;
    const wake = els.wakeTime.value;
    const finalWake = els.finalWakeTime.value;
    const valid = trendCore.isValidTimeString(bed) && trendCore.isValidTimeString(wake);
    const minutes = valid ? trendCore.sleepDuration(bed, wake) : 0;
    $("#bedFieldLabel").textContent = els.bedTimeKind.value === "asleep" ? "估计睡着" : els.bedTimeKind.value === "unspecified" ? "就寝时间" : "上床时间";
    $("#dateHint").textContent = els.sleepDate.value === todayString()
      ? "昨晚到今早的这一晚，记在今天。"
      : "按离床当天的日期记录，跨过午夜也一样。";
    $("#targetDefaultHint").hidden = Boolean(els.editingId.value) || bed !== state.settings.targetBed || wake !== state.settings.targetWake;
    $("#entryDuration").textContent = minutes > 0 && minutes <= 1440
      ? `记录时段 ${formatDurationLong(minutes)}，包含清醒时间。` : "请确认两个时间。";
    const gap = valid && trendCore.isValidTimeString(finalWake)
      ? (trendCore.timeToMinutes(wake) - trendCore.timeToMinutes(finalWake) + 1440) % 1440 : null;
    $("#wakeGap").textContent = gap == null ? "" : gap <= minutes ? `醒来到离床 ${gap} 分钟` : "请确认醒来时刻在记录时段内。";
  }

  function renderTargetHistory() {
    if (!els.targetEffectiveStatus || !els.targetHistoryList) return;
    const activeTarget = trendCore.resolveTargetForDate({ date: todayString() }, state.settings);
    els.targetEffectiveStatus.textContent = `${formatHistoryDate(activeTarget.effectiveFrom)}起生效；只影响该日及以后，之前按当时目标计算。`;
    els.targetHistoryList.innerHTML = state.settings.targetHistory
      .slice()
      .reverse()
      .map(
        (target) => `
          <div class="target-history-item">
            <time datetime="${target.effectiveFrom}">${formatHistoryDate(target.effectiveFrom)}</time>
            <strong>${target.targetBed} → ${target.targetWake}</strong>
            <span>晚于目标超过 ${target.driftThreshold} 分钟时标记</span>
          </div>
        `,
      )
      .join("");
  }

  function saveEntry(event) {
    event.preventDefault();
    const date = els.sleepDate.value;
    const details = {
      bedTimeKind: els.bedTimeKind.value,
      sleepOnsetTime: els.sleepOnsetTime.value,
      finalWakeTime: els.finalWakeTime.value,
      awakeMinutes: els.awakeMinutes.value,
      morningFeeling: els.morningFeeling.value,
    };
    const error = entryDetails.validate({ ...details, bedTime: els.bedTime.value, wakeTime: els.wakeTime.value });
    if (error) {
      els.entryMessage.hidden = false;
      els.entryMessage.textContent = error.message;
      els.entryMessage.dataset.tone = "error";
      if (["sleepOnsetTime", "finalWakeTime", "awakeMinutes"].includes(error.field)) els.sleepDetails.open = true;
      els[error.field].focus();
      return;
    }
    const requestedId = els.editingId.value || makeId();
    const currentIndex = state.entries.findIndex((item) => item.id === requestedId);
    const currentEntry = currentIndex >= 0 ? state.entries[currentIndex] : null;
    const sameDateEntry = state.entries.find((item) => item.date === date);
    const collidingEntry = state.entries.find((item) => item.date === date && item.id !== requestedId);
    if (collidingEntry && !confirm(`${formatDate(date)} 已有记录：${collidingEntry.bedTime} → ${collidingEntry.wakeTime}。保存将替换这条记录，是否继续？`)) {
      return;
    }
    const snapshotSource = currentEntry && currentEntry.date === date ? currentEntry : sameDateEntry;
    const entry = {
      id: requestedId,
      date,
      bedTime: els.bedTime.value,
      wakeTime: els.wakeTime.value,
      ...entryDetails.normalize(details),
      tags: Array.from(document.querySelectorAll('input[name="tags"]:checked')).map((input) => input.value),
      note: els.note.value.trim(),
      targetSnapshot: makeTargetSnapshot(date, snapshotSource && snapshotSource.targetSnapshot),
      updatedAt: new Date().toISOString(),
    };

    let savedEntry = entry;
    const replacedIds = [];
    if (currentIndex >= 0) {
      const collidingEntry = state.entries.find((item) => item.id !== entry.id && item.date === entry.date);
      if (collidingEntry) replacedIds.push(collidingEntry.id);
      state.entries[currentIndex] = entry;
      state.entries = state.entries.filter((item) => item.id === entry.id || item.date !== entry.date);
      savedEntry = entry;
    } else {
      const sameDateIndex = state.entries.findIndex((item) => item.date === entry.date);
      if (sameDateIndex >= 0) {
        state.entries[sameDateIndex] = { ...entry, id: state.entries[sameDateIndex].id };
        savedEntry = state.entries[sameDateIndex];
      } else {
        state.entries.push(entry);
        savedEntry = entry;
      }
    }

    sortEntries();
    reviewUi.date = date;
    reviewUi.followLatest = date === state.entries.at(-1)?.date;
    trendUi.selectedDate = date;
    trendUi.activeMonth = date.slice(0, 7);
    trendUi.followLatest = date === state.entries.at(-1)?.date;
    persistEntries();
    replacedIds.forEach(queueCloudDelete);
    queueCloudUpsert(savedEntry);
    resetEntryForm({ force: true });
    els.entryMessage.textContent = `${formatDate(date)}的记录已保存。`;
    els.entryMessage.dataset.tone = "success";
    els.entryMessage.hidden = false;
    render();
    closeDialog(els.recordDialog);
    notify(`${formatDate(date)}的记录已保存。`);
  }

  function saveSettings(event) {
    event.preventDefault();
    const previousTargetBed = state.settings.targetBed;
    const previousTargetWake = state.settings.targetWake;
    const nextTarget = {
      targetBed: els.targetBed.value || defaultSettings.targetBed,
      targetWake: els.targetWake.value || defaultSettings.targetWake,
      driftThreshold: Number(els.driftThreshold.value) || defaultSettings.driftThreshold,
    };
    state.settings = sanitizeSettings(
      {
        ...nextTarget,
        targetHistoryVersion: TARGET_HISTORY_VERSION,
        targetHistory: trendCore.upsertTargetHistory(state.settings.targetHistory, nextTarget, todayString()),
      },
      { migrateKnownHistory: false },
    );
    if (!formDraftState.entryDirty && !els.editingId.value && (!els.bedTime.value || els.bedTime.value === previousTargetBed)) {
      els.bedTime.value = state.settings.targetBed;
    }
    if (!formDraftState.entryDirty && !els.editingId.value && (!els.wakeTime.value || els.wakeTime.value === previousTargetWake)) {
      els.wakeTime.value = state.settings.targetWake;
    }
    els.driftValue.textContent = `${state.settings.driftThreshold} 分钟`;
    renderTargetHistory();
    renderEntryTiming();
    persistSettings();
    queueCloudSettings(state.settings);
    formDraftState.settingsDirty = false;
    render();
    closeDialog(els.settingsDialog);
    notify("新目标已从今天起使用，历史记录仍按当晚目标判断。");
  }

  function hydrateEntryDetails(entry = null) {
    els.bedTimeKind.value = entry ? entry.bedTimeKind || "unspecified" : "bed";
    for (const key of ["sleepOnsetTime", "finalWakeTime", "awakeMinutes", "morningFeeling"]) {
      els[key].value = entry && entry[key] != null ? entry[key] : "";
    }
    els.sleepDetails.open = Boolean(entry && ["sleepOnsetTime", "finalWakeTime", "awakeMinutes", "morningFeeling"].some((key) => entry[key] != null));
    els.entryMessage.hidden = true;
  }

  function resetEntryForm(options = {}) {
    if (!options.force && formDraftState.entryDirty && !confirm("当前记录有未保存的修改。放弃修改并新建记录？")) return false;
    els.editingId.value = "";
    els.sleepDate.value = todayString();
    els.bedTime.value = state.settings.targetBed;
    els.wakeTime.value = state.settings.targetWake;
    els.note.value = "";
    hydrateEntryDetails();
    renderTags();
    formDraftState.entryDirty = false;
    renderEntryTiming();
    els.form.querySelector(".primary-button").textContent = "保存记录";
    return true;
  }

  function render() {
    sortEntries();
    const analysis = analyzeEntries();
    renderStats(analysis);
    renderChart(analysis);
    renderAnomalies();
    if (workspaceUi.page === "ledger") renderEntries(analysis);
    if (els.readerDialog.open) renderReader();
  }

  function renderStats(analysis) {
    const options = { asOfDate: todayString(), windowDays: trendUi.summaryDays };
    const summary = trendCore.getRecentSummary(analysis.items, options);
    const comparison = trendCore.getPeriodComparison(analysis.items, options);
    const { current } = comparison;
    const view = reviewView.summary(comparison);
    reviewUi.current = current;
    reviewUi.items = analysis.items;
    if (reviewUi.followLatest || !current.items.some((entry) => entry.date === reviewUi.date)) {
      reviewUi.date = current.endDate || "";
      reviewUi.followLatest = true;
    }
    reviewUi.week = current.count ? reviewView.weekOf(current, reviewUi.date) : 0;
    els.journalTitle.innerHTML = view.title;
    els.journalIntro.textContent = view.intro;
    els.summaryText.innerHTML = view.range || "个人作息档案";
    els.statsGrid.innerHTML = view.stats;
    els.statsGrid.hidden = !current.count;
    els.periodSwitch.hidden = !current.count;
    els.periodSwitch.querySelectorAll("[data-summary-days]").forEach((button) =>
      button.setAttribute("aria-pressed", String(Number(button.dataset.summaryDays) === trendUi.summaryDays)));
    els.recentWorkspace.hidden = !current.count;
    $("#emptyReview").hidden = Boolean(current.count);
    const streak = `连续 ${summary.consecutiveWithinRules} 晚未触发规则`;
    els.consecutiveSummary.textContent = summary.count
      ? `平均记录时段 ${formatDuration(summary.averageDuration)} · 平均离床 ${reviewView.clock(summary.averageWake)} · 规则内 ${summary.withinRuleCount}/${summary.count} 晚 · ${streak}。` : "";
    const today = todayString();
    const latestLabel = summary.latestDate && summary.latestDate.slice(0, 4) !== today.slice(0, 4)
      ? summary.latestDate : shortDate(summary.latestDate || today);
    els.headerDate.dateTime = today;
    els.headerDate.textContent = new Date().toLocaleDateString("zh-CN", { year: "numeric", month: "long", day: "numeric" });
    $("#headerLatest").textContent = summary.latestDate ? `最新 ${latestLabel}` : "";
    els.dataFreshness.textContent = summary.latestDate ? `最新记录 ${summary.latestDate} · 共 ${analysis.items.length} 晚` : "尚无记录";
    const coverage = [];
    if (summary.unrecordedSinceLatest) coverage.push(`截至昨天还有 ${summary.unrecordedSinceLatest} 天未见记录，请先刷新核对`);
    if (summary.missingDatesInWindow.length) coverage.push(`摘要期间缺 ${summary.missingDatesInWindow.length} 天：${summary.missingDatesInWindow.map(shortDate).join("、")}`);
    coverage.push(summary.todayRecorded ? "今天已记录" : "今天待记录");
    els.recordCoverage.textContent = coverage.join(" · ");
    if (summary.unrecordedSinceLatest) {
      els.journalIntro.textContent = `最近一条记录在 ${summary.latestDate}。以下比较截至该日，请先核对同步情况。`;
    }
    const thresholds = new Set(current.items.map((item) => item.appliedTarget.driftThreshold));
    $("#thresholdLabel").textContent = thresholds.size === 1 ? `延后超 ${[...thresholds][0]} 分` : "延后标记";
    $("#reviewBedLabel").textContent = reviewView.bedLabel(current.items);
    $("#markCount").textContent = current.markedCount
      ? `${current.markedCount} 晚有标记 · 就寝偏晚 ${current.lateBedCount} 晚，离床偏晚 ${current.lateWakeCount} 晚${current.shortCount ? `，时段不足 6h 的有 ${current.shortCount} 晚` : ""}` : "已记录的夜晚均在规则内";
    $("#ledgerMarks").textContent = `近 ${trendUi.summaryDays} 天标记 · ${current.markedCount} ↗`;
    els.reviewContext.innerHTML = reviewView.context(current);
    els.reviewContext.hidden = !els.reviewContext.innerHTML;
    renderRecentGraph();
    renderRecordAction();
  }

  function renderRecentGraph() {
    const { current, date, items } = reviewUi;
    if (!current?.count) {
      els.reviewGraph.innerHTML = "";
      els.reviewDetail.innerHTML = "";
      return;
    }
    const paged = current.expectedDays > 7 && window.innerWidth <= 1120;
    const week = paged ? reviewUi.week : null;
    const plot = reviewView.graph(current, { selectedDate: date, firstDate: items[0].date, week });
    els.reviewGraph.classList.toggle("dense", plot.dense);
    els.reviewGraph.innerHTML = plot.body;
    els.weekSteps.hidden = !paged;
    if (paged) {
      $("#weekRange").textContent = `${shortDate(plot.dates[0])} — ${shortDate(plot.dates.at(-1))}　·　第 ${week + 1} 周`;
      $('[data-week-step="-1"]').disabled = week === 0;
      $('[data-week-step="1"]').disabled = week === 3;
    }
    const chosen = current.items.find((entry) => entry.date === date);
    const visible = chosen && (!paged || plot.dates.includes(date));
    els.readRecent.disabled = !visible;
    els.readRecent.textContent = visible ? `${shortDate(date)}　${chosen.bedTime} — ${chosen.wakeTime}　　读这一晚 ↗` : "本周暂无记录";
    els.reviewDetail.innerHTML = visible ? readingPage(chosen, current.items, false) : '<p class="muted">本周暂无记录。</p>';
  }

  function readingPage(item, list, modal) {
    const index = list.findIndex((entry) => entry.date === item.date);
    return reviewView.reading(item, {
      page: reviewUi.items.findIndex((entry) => entry.date === item.date) + 1,
      previous: index > 0, next: index + 1 < list.length, modal, extra: renderOptionalDetails(item),
    });
  }

  function scrollNear(element) {
    element?.scrollIntoView({ block: "nearest", behavior: prefersReducedMotion() ? "instant" : "smooth" });
  }

  function selectRecent(date, { read = true, focus = false } = {}) {
    if (!reviewUi.current?.items.some((item) => item.date === date)) return;
    reviewUi.date = date;
    reviewUi.followLatest = false;
    reviewUi.week = reviewView.weekOf(reviewUi.current, date);
    renderRecentGraph();
    const target = els.reviewGraph.querySelector(`[data-review-date="${date}"]`);
    if (focus || (read && window.innerWidth <= 830)) target?.focus({ preventScroll: true });
    if (read) {
      if (window.innerWidth <= 830) openReader(date, "recent");
      else scrollNear(els.reviewDetail);
    }
    if (els.continuousOverview.open && trendUi.model) renderOverviewChart(trendUi.model);
  }

  function readerItems() {
    if (readerUi.source === "recent") return reviewUi.current.items;
    if (readerUi.source === "ledger") return ledgerUi.matches;
    return trendUi.model.items;
  }

  function renderReader() {
    const list = readerItems();
    const item = list.find((entry) => entry.date === readerUi.date);
    if (!item) { closeDialog(els.readerDialog); return false; }
    els.readerBody.innerHTML = readingPage(item, list, true);
    els.readerDialog.scrollTop = 0;
    return true;
  }

  function openReader(date, source) {
    readerUi.date = date;
    readerUi.source = source;
    if (renderReader()) openDialog(els.readerDialog);
  }

  function stepReader(delta, modal) {
    const list = modal ? readerItems() : reviewUi.current.items;
    const from = modal ? readerUi.date : reviewUi.date;
    const item = list[list.findIndex((entry) => entry.date === from) + delta];
    if (!item) return;
    if (!modal || readerUi.source === "recent") selectRecent(item.date, { read: false });
    if (modal) {
      readerUi.date = item.date;
      renderReader();
    }
    const parent = modal ? els.readerBody : els.reviewDetail;
    const button = parent.querySelector(`[data-read-step="${delta}"]:not(:disabled)`) || parent.querySelector("[data-read-step]:not(:disabled)");
    button?.focus({ preventScroll: true });
  }

  function handleReadAction(event) {
    const button = event.target.closest("button");
    if (!button) return;
    const modal = Boolean(button.closest("#readerDialog"));
    const data = button.dataset;
    if (data.readerClose != null) closeDialog(els.readerDialog);
    if (data.readStep) stepReader(Number(data.readStep), modal);
    if (data.readEdit) {
      const entry = state.entries.find((item) => item.date === data.readEdit);
      if (entry && editEntry(entry) && modal) closeDialog(els.readerDialog);
    }
  }

  function bindReviewEvents() {
    els.reviewGraph.addEventListener("click", (event) => {
      const button = event.target.closest("[data-review-date]");
      if (button) selectRecent(button.dataset.reviewDate, { focus: true });
    });
    els.reviewGraph.addEventListener("keydown", (event) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const button = event.target.closest("[data-review-date]");
      if (!button) return;
      const items = reviewUi.current.items;
      const index = items.findIndex((item) => item.date === button.dataset.reviewDate);
      const next = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: items.length - 1 }[event.key];
      if (next == null) return;
      event.preventDefault();
      if (items[next]) selectRecent(items[next].date, { read: false, focus: true });
    });
    els.weekSteps.addEventListener("click", (event) => {
      const delta = Number(event.target.closest("[data-week-step]")?.dataset.weekStep);
      if (!delta) return;
      reviewUi.week = clamp(reviewUi.week + delta, 0, 3);
      const period = reviewUi.current;
      const latest = period.items.filter((item) => reviewView.weekOf(period, item.date) === reviewUi.week).at(-1);
      if (latest) selectRecent(latest.date, { read: false });
      else renderRecentGraph();
    });
    els.readRecent.addEventListener("click", () => openReader(reviewUi.date, "recent"));
    els.reviewDetail.addEventListener("click", handleReadAction);
    els.readerBody.addEventListener("click", handleReadAction);
    els.readerDialog.addEventListener("keydown", (event) => {
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      if (["ArrowLeft", "ArrowRight"].includes(event.key)) {
        event.preventDefault();
        stepReader(event.key === "ArrowLeft" ? -1 : 1, true);
      }
    });
    els.readerDialog.addEventListener("close", () => {
      els.readerBody.innerHTML = "";
      if (els.recordDialog.open) return;
      if (readerUi.source === "recent" && workspaceUi.page === "journal") els.reviewGraph.querySelector(`[data-review-date="${reviewUi.date}"]`)?.focus({ preventScroll: true });
      if (readerUi.source === "archive") els.monthCharts.querySelector(`[data-date="${trendUi.selectedDate}"]`)?.focus({ preventScroll: true });
    });
    els.reviewContext.addEventListener("click", (event) => {
      const target = event.target.closest("button");
      if (!target) return;
      if (target.dataset.readDate) selectRecent(target.dataset.readDate);
      if (target.dataset.contextTag) {
        els.ledgerScope.value = String(trendUi.summaryDays);
        els.tagFilter.value = target.dataset.contextTag;
        els.reasonFilter.value = "";
        els.entrySearch.value = "";
        ledgerUi.monthCount = 1;
        showPage("ledger");
      }
    });
    document.querySelectorAll("[data-open-marks]").forEach((button) => {
      button.addEventListener("click", () => {
        reviewUi.markFilter = "marked";
        renderAnomalies();
        openDialog(els.marksDialog);
        els.marksDialog.scrollTop = 0;
      });
    });
    els.markFilters.addEventListener("click", (event) => {
      const filter = event.target.closest("[data-mark-filter]")?.dataset.markFilter;
      if (!filter) return;
      reviewUi.markFilter = filter;
      renderAnomalies();
      els.markFilters.querySelector('[aria-pressed="true"]')?.focus({ preventScroll: true });
    });
    els.anomalyList.addEventListener("click", (event) => {
      const date = event.target.closest("[data-read-date]")?.dataset.readDate;
      if (!date) return;
      closeDialog(els.marksDialog);
      if (workspaceUi.page === "journal") selectRecent(date);
      else openReader(date, "recent");
    });
  }


  function renderChart(analysis = analyzeEntries()) {
    const model = buildTrendModel(analysis);
    trendUi.model = model;
    renderTrendHeader(model);
    if (workspaceUi.page !== "archive") {
      if (els.continuousOverview.open && workspaceUi.page === "journal") renderOverviewChart(model);
      return;
    }
    const comparison = almanacView.renderMonthComparison(model, trendUi.activeMonth, trendCore);
    els.monthRows.innerHTML = comparison.rows;
    els.monthInfo.innerHTML = comparison.info;
    $("#monthIntro").textContent = comparison.intro || "保存第一晚记录后，可以在这里逐月回看。";
    $("#monthsLayout").hidden = !model.items.length;
    els.miniArchive.hidden = !model.items.length;

    if (!model.items.length) {
      const width = Math.max(280, Math.round(els.chart.getBoundingClientRect().width || 720));
      els.chart.setAttribute("viewBox", `0 0 ${width} 100`);
      els.chart.innerHTML = `<text x="${width / 2}" y="54" text-anchor="middle" class="empty-state">还没有记录</text>`;
      els.monthJump.innerHTML = "";
      els.archiveTitle.textContent = "从第一章开始";
      els.monthPreviousBtn.disabled = true;
      els.monthNextBtn.disabled = true;
      els.monthCharts.innerHTML = '<p class="trend-empty">保存第一晚记录后，这里会按月展示完整节律。</p>';
      els.dayDetail.innerHTML = "";
      els.dayDetail.hidden = true;
      return;
    }

    if (els.continuousOverview.open) renderOverviewChart(model);
    renderMonthJump(model);
    renderMonthCharts(model);
    renderDayDetail(model);
  }

  function buildTrendModel(analysis) {
    const items = trendCore.dedupeEntriesByDate(analysis.items).sort(byDateValue);
    const timeline = trendCore.addRollingMedians(trendCore.buildCalendarTimeline(items));
    const chronologicalMonths = trendCore.groupTimelineByMonth(timeline);
    const months = trendCore.sortMonthsNewestFirst(chronologicalMonths);
    const itemByDate = new Map(items.map((item) => [item.date, item]));
    const anomalies = items.filter((item) => item.targetReasons.length);
    const range = trendCore.getChartRange(items, state.settings);

    if (trendUi.followLatest && items.length) {
      trendUi.selectedDate = items.at(-1).date;
      trendUi.activeMonth = items.at(-1).date.slice(0, 7);
    }
    if (trendUi.selectedDate && !itemByDate.has(trendUi.selectedDate)) trendUi.selectedDate = "";
    if (!months.some((month) => month.key === trendUi.activeMonth)) trendUi.activeMonth = months[0]?.key || "";

    return {
      items,
      timeline,
      chronologicalMonths,
      months,
      itemByDate,
      anomalies,
      range,
      selectedItem: trendUi.selectedDate ? itemByDate.get(trendUi.selectedDate) || null : null,
    };
  }

  function renderTrendHeader(model) {
    els.continuousOverview.hidden = !model.items.length;
    els.historyToggle.hidden = model.months.length < 2;
    els.historyToggle.setAttribute("aria-expanded", String(trendUi.showHistory));
    els.historyToggle.textContent = trendUi.showHistory ? "收起历史月份" : "展开全部月份";
    if (!model.items.length) {
      els.rangeLabel.textContent = "";
      els.trendDescription.textContent = "还没有睡眠记录。";
      return;
    }
    const first = model.items[0];
    const latest = model.items.at(-1);
    els.rangeLabel.textContent = `${first.date} → ${latest.date} · ${model.items.length} 晚`;
    els.trendDescription.textContent = `全部历史共 ${model.items.length} 晚。蓝线表示就寝，珊瑚线表示离床，圆环标出延后的时刻，菱形表示记录时段短于 6 小时，叉号表示缺记；背景为目标至延后阈值。点击月份查看，点击日期读备注。`;
  }

  function renderOverviewChart(model) {
    const width = Math.max(280, Math.round(els.chart.getBoundingClientRect().width || 720));
    const height = window.innerWidth <= 760 ? 96 : 112;
    const margin = { top: 8, right: 10, bottom: 24, left: 38 };
    const plotWidth = width - margin.left - margin.right;
    const plotHeight = height - margin.top - margin.bottom;
    const x = (index) => margin.left + (model.timeline.length === 1 ? plotWidth / 2 : (index / (model.timeline.length - 1)) * plotWidth);
    const y = (minutes) => margin.top + ((minutes - model.range.min) / (model.range.max - model.range.min)) * plotHeight;
    const bedPath = trendCore.makeContinuousPath(model.timeline.map((day, index) => (day.item ? [x(index), y(day.item.bedNorm)] : null)));
    const wakePath = trendCore.makeContinuousPath(model.timeline.map((day, index) => (day.item ? [x(index), y(day.item.wakeNorm)] : null)));
    const bedMedian = trendCore.makeContinuousPath(
      model.timeline.map((day, index) => (trendUi.showMedian && Number.isFinite(day.bedMedian) ? [x(index), y(day.bedMedian)] : null)),
    );
    const wakeMedian = trendCore.makeContinuousPath(
      model.timeline.map((day, index) => (trendUi.showMedian && Number.isFinite(day.wakeMedian) ? [x(index), y(day.wakeMedian)] : null)),
    );
    // Reserve the two ends first. A month may cover just one day of the series.
    const spansYears = new Set(model.chronologicalMonths.map((month) => month.year)).size > 1;
    const labels = model.chronologicalMonths.map((month, index) => {
      const label = spansYears && (month.month === 1 || index === 0) ? `${month.year}年${month.month}月` : `${month.month}月`;
      const size = label.length > 3 ? 70 : 28;
      const start = x(trendCore.dateToDayNumber(month.days[0].date) - trendCore.dateToDayNumber(model.timeline[0].date));
      const left = Math.min(start, width - size - 2);
      return { left, right: left + size, label };
    });
    let lastEdge = 0;
    const monthLabels = labels.map(({ left, right, label }, index) => {
      if (index > 0 && index < labels.length - 1 && (left < lastEdge + 16 || right > labels.at(-1).left - 16)) return "";
      lastEdge = right;
      return `<text class="overview-date-label" x="${left}" y="${height - 6}" text-anchor="start">${label}</text>`;
    }).join("");
    const anomalyMarks = almanacView.renderOverviewMarks(model.timeline, x, y, margin.top + plotHeight / 2);
    const focusDate = workspaceUi.page === "journal" ? reviewUi.date : trendUi.selectedDate;
    const selectedIndex = model.timeline.findIndex((day) => day.date === focusDate);
    const selectedMark =
      selectedIndex >= 0
        ? `<line class="overview-selection" x1="${x(selectedIndex)}" y1="${margin.top}" x2="${x(selectedIndex)}" y2="${height - margin.bottom}"></line>`
        : "";

    els.chart.setAttribute("viewBox", `0 0 ${width} ${height}`);
    els.chart.innerHTML = `
      ${targetBandTimelineMarkup(model.timeline, x, y, model.range, margin.left, plotWidth)}
      <line class="overview-guide" x1="${margin.left}" y1="${y(model.range.min)}" x2="${width - margin.right}" y2="${y(model.range.min)}"></line>
      <line class="overview-guide" x1="${margin.left}" y1="${y(model.range.max)}" x2="${width - margin.right}" y2="${y(model.range.max)}"></line>
      <text class="overview-axis-label" x="${margin.left - 7}" y="${y(model.range.min) + 3}" text-anchor="end">${formatAxisTime(model.range.min)}</text>
      <text class="overview-axis-label" x="${margin.left - 7}" y="${y(model.range.max) + 3}" text-anchor="end">${formatAxisTime(model.range.max)}</text>
      <path class="overview-line sleep" d="${bedPath}"></path>
      <path class="overview-line wake" d="${wakePath}"></path>
      ${trendUi.showMedian ? `<path class="overview-median sleep" d="${bedMedian}"></path><path class="overview-median wake" d="${wakeMedian}"></path>` : ""}
      ${anomalyMarks}
      ${selectedMark}
      ${monthLabels}
    `;
  }

  function renderMonthJump(model) {
    if (els.miniArchive.open) els.monthJump.innerHTML = almanacView.renderArchive(model, { selectedMonth: trendUi.activeMonth, selectedDate: trendUi.selectedDate });
    els.archiveTitle.textContent = `${model.chronologicalMonths.length} 个章节，${model.items.length} 晚`;
    const index = model.chronologicalMonths.findIndex((month) => month.key === trendUi.activeMonth);
    els.monthPreviousBtn.disabled = index <= 0;
    els.monthNextBtn.disabled = index < 0 || index >= model.chronologicalMonths.length - 1;
  }

  function renderMonthCharts(model) {
    const months = trendUi.showHistory ? model.months : model.months.filter((month) => month.key === trendUi.activeMonth);
    els.monthCharts.innerHTML = months.map((month) => renderMonthSection(month, model)).join("");
  }

  function renderMonthSection(month, model) {
    return almanacView.renderMonthSection(month, model, {
      selectedDate: trendUi.selectedDate,
      chapterIndex: model.chronologicalMonths.findIndex((candidate) => candidate.key === month.key),
    });
  }

  function targetBandTimelineMarkup(days, x, y, range, left, width) {
    if (!days.length) return "";
    const targets = days.map((day) =>
      day.item && day.item.appliedTarget
        ? day.item.appliedTarget
        : trendCore.resolveTargetForDate({ date: day.date }, state.settings),
    );
    const segments = [];
    targets.forEach((target, index) => {
      const key = [target.targetBed, target.targetWake, target.driftThreshold].join("|");
      const previous = segments.at(-1);
      if (previous && previous.key === key) {
        previous.end = index;
      } else {
        segments.push({ key, start: index, end: index, target });
      }
    });

    const step = days.length > 1 ? Math.abs(x(1) - x(0)) : width;
    const band = (targetValue, threshold, className, segmentLeft, segmentWidth) => {
      const target = trendCore.normalizeNightTime(targetValue, className === "bed" ? "bed" : "wake");
      const start = clamp(target, range.min, range.max);
      const end = clamp(target + threshold, range.min, range.max);
      return `<rect class="target-band ${className}" x="${segmentLeft.toFixed(2)}" y="${y(start).toFixed(2)}" width="${segmentWidth.toFixed(2)}" height="${Math.max(2, y(end) - y(start)).toFixed(2)}"></rect>`;
    };

    return segments
      .map((segment, index) => {
        const segmentLeft = segment.start === 0 ? left : Math.max(left, x(segment.start) - step / 2);
        const segmentRight = segment.end === days.length - 1 ? left + width : Math.min(left + width, x(segment.end) + step / 2);
        const segmentWidth = Math.max(1, segmentRight - segmentLeft);
        const changeLine = index
          ? `<line class="target-change" x1="${segmentLeft.toFixed(2)}" y1="${y(range.min).toFixed(2)}" x2="${segmentLeft.toFixed(2)}" y2="${y(range.max).toFixed(2)}"></line>`
          : "";
        return `${band(segment.target.targetBed, segment.target.driftThreshold, "bed", segmentLeft, segmentWidth)}${band(segment.target.targetWake, segment.target.driftThreshold, "wake", segmentLeft, segmentWidth)}${changeLine}`;
      })
      .join("");
  }

  function makeTimeTicks(min, max, step) {
    const ticks = [];
    const first = Math.ceil(min / step) * step;
    for (let tick = first; tick <= max; tick += step) ticks.push(tick);
    if (!ticks.includes(min)) ticks.unshift(min);
    if (!ticks.includes(max)) ticks.push(max);
    return ticks;
  }

  function renderDayDetail(model) {
    const item = model.selectedItem;
    els.dayDetail.hidden = false;
    if (!item) {
      els.dayDetail.classList.add("is-empty");
      els.dayDetail.innerHTML = '<p class="detail-eyebrow">每一晚，都有它的背景</p><h3>读这一页。</h3><p class="detail-note muted">点选左侧的一天，查看真实时刻、当晚目标和生活备注。</p>';
      return;
    }
    const index = model.items.findIndex((candidate) => candidate.date === item.date);
    const previous = model.items[index - 1];
    const next = model.items[index + 1];
    const reasons = item.targetReasons.length
      ? item.targetReasons.map((reason) => `<span class="reason-pill">${escapeHtml(reason)}</span>`).join("")
      : '<span class="reason-pill stable">当晚时间规则内</span>';
    const tagsMarkup = item.tags.length
      ? `<div class="detail-tags">${item.tags.map((tag) => `<span>${escapeHtml(tag)}</span>`).join("")}</div>`
      : "";
    const weekday = new Date(`${item.date}T12:00:00`).toLocaleDateString("zh-CN", { weekday: "long" });
    const date = item.date.slice(5).replace("-", ".");
    els.dayDetail.classList.remove("is-empty");
    els.dayDetail.innerHTML = `
      <div class="page-index"><span>第 ${index + 1} 页${index === model.items.length - 1 ? " · 最新记录" : ""}</span><span>${item.date.slice(0, 4)}</span></div>
      <header class="night-detail-header">
        <div><h3>${date}</h3><span class="detail-weekday">${weekday}</span></div>
        <button class="detail-close" type="button" data-detail-action="close" aria-label="关闭日期详情">×</button>
      </header>
      <div class="night-detail-stats">
        <div><strong class="sleep-text">${item.bedTime}</strong><span>${entryDetails.bedtimeLabel(item)}</span></div>
        <div><strong class="wake-text">${item.wakeTime}</strong><span>离床</span></div>
        <div><span>记录时段</span><strong>${formatDuration(item.duration)}</strong></div>
      </div>
      ${tagsMarkup}
      <div class="detail-section detail-life-note"><span class="detail-label">生活备注</span><p class="detail-note">${item.note ? escapeHtml(item.note) : "这晚没有填写备注。"}</p></div>
      ${renderOptionalDetails(item)}
      <div class="detail-section"><span class="detail-label">当晚目标</span><p class="detail-note detail-target-copy">${item.appliedTarget.targetBed} / ${item.appliedTarget.targetWake} · 晚于目标超过 ${item.appliedTarget.driftThreshold} 分钟时标记</p><div class="reason-list">${reasons}</div></div>
      <button class="detail-edit" type="button" data-detail-action="edit">编辑这一晚 <span aria-hidden="true">↗</span></button>
      <div class="detail-pager">
        <button type="button" data-detail-action="previous" ${previous ? "" : "disabled"}>← 上一晚</button>
        <span>${index + 1} / ${model.items.length}</span>
        <button type="button" data-detail-action="next" ${next ? "" : "disabled"}>下一晚 →</button>
      </div>`;
  }

  function renderOptionalDetails(item) {
    const values = [];
    if (item.sleepOnsetTime) values.push(`估计睡着 ${item.sleepOnsetTime}`);
    if (item.finalWakeTime) values.push(`最终醒来 ${item.finalWakeTime}`);
    if (item.awakeMinutes != null) values.push(`夜间清醒 ${item.awakeMinutes} 分钟`);
    if (item.morningFeeling) values.push(`晨起感受：${entryDetails.feelings[item.morningFeeling]}`);
    return values.length ? `<div class="detail-section"><span class="detail-label">补充记录</span><p class="detail-note">${values.map(escapeHtml).join(" · ")}</p></div>` : "";
  }

  function handleTrendClick(event) {
    const day = event.target.closest("[data-date]");
    if (day) selectTrendDate(day.dataset.date, { read: true });
  }

  function handleTrendKeydown(event) {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const day = event.target.closest("[data-date]");
    if (!day) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      selectTrendDate(day.dataset.date, { focus: true, read: true });
    } else if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) {
      event.preventDefault();
      const delta = event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 1;
      moveTrendSelection(delta, "", day.dataset.date);
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      selectMonthEdge(day.dataset.date.slice(0, 7), event.key === "Home" ? "first" : "last");
    }
  }

  function selectTrendDate(date, options = {}) {
    if (!trendUi.model.itemByDate.has(date)) return;
    trendUi.followLatest = false;
    trendUi.selectedDate = date;
    trendUi.activeMonth = date.slice(0, 7);
    renderChart();
    if (options.read && window.innerWidth <= 700 && workspaceUi.page === "archive") {
      openReader(date, "archive");
      return;
    }
    if (options.focus) {
      requestAnimationFrame(() => {
        const target = els.monthCharts.querySelector(`[data-date="${date}"]`);
        target && target.focus();
      });
    }
  }

  function moveTrendSelection(delta, monthKey = "", fromDate = trendUi.selectedDate) {
    const items = monthKey ? trendUi.model.items.filter((item) => item.date.startsWith(monthKey)) : trendUi.model.items;
    if (!items.length) return;
    let index = items.findIndex((item) => item.date === fromDate);
    if (index < 0) index = delta > 0 ? -1 : items.length;
    const next = items[clamp(index + delta, 0, items.length - 1)];
    if (next) selectTrendDate(next.date, { focus: true });
  }

  function selectMonthEdge(monthKey, edge) {
    const items = trendUi.model.items.filter((item) => item.date.startsWith(monthKey));
    const item = edge === "last" ? items.at(-1) : items[0];
    if (item) selectTrendDate(item.date, { focus: true });
  }

  function clearTrendSelection() {
    const restoreDate = trendUi.selectedDate;
    trendUi.followLatest = false;
    trendUi.selectedDate = "";
    renderChart();
    if (restoreDate) {
      requestAnimationFrame(() => {
        const target = els.monthCharts.querySelector(`[data-date="${restoreDate}"]`);
        target && target.focus();
      });
    }
  }

  function handleDetailAction(event) {
    const button = event.target.closest("[data-detail-action]");
    if (!button) return;
    const action = button.dataset.detailAction;
    if (action === "close") clearTrendSelection();
    if (action === "previous") moveTrendSelection(-1);
    if (action === "next") moveTrendSelection(1);
    if (action === "edit" && trendUi.model.selectedItem) editEntry(trendUi.model.selectedItem);
  }

  function handleMonthJump(event) {
    const day = event.target.closest("[data-archive-date]");
    if (day) { selectTrendDate(day.dataset.archiveDate, { read: true }); return; }
    const button = event.target.closest("[data-month-target]");
    if (!button) return;
    trendUi.followLatest = false;
    trendUi.activeMonth = button.dataset.monthTarget;
    const month = trendUi.model.chronologicalMonths.find((candidate) => candidate.key === trendUi.activeMonth);
    const latest = month && month.days.filter((candidate) => candidate.item).at(-1);
    trendUi.selectedDate = latest ? latest.date : "";
    renderChart();
    const container = event.currentTarget || els.monthRows;
    container.querySelector(`[data-month-target="${trendUi.activeMonth}"]`)?.focus({ preventScroll: true });
    if (window.innerWidth <= 830) scrollNear(els.monthInfo);
  }

  function toggleMedian() {
    trendUi.showMedian = els.medianToggle.checked;
    localStorage.setItem(CHART_PREFS_KEY, JSON.stringify({ showMedian: trendUi.showMedian }));
    if (trendUi.model) renderOverviewChart(trendUi.model);
  }

  function formatDurationLong(minutes) {
    const rounded = Math.round(minutes);
    const hours = Math.floor(rounded / 60);
    const mins = rounded % 60;
    return mins ? `${hours}小时${mins}分钟` : `${hours}小时`;
  }

  function prefersReducedMotion() {
    return window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  }

  function renderAnomalies() {
    const period = reviewUi.current;
    if (!period) return;
    $("#marksTitle").textContent = `近 ${trendUi.summaryDays} 天的标记`;
    els.markFilters.innerHTML = reviewView.filters(period, reviewUi.markFilter);
    els.anomalyList.innerHTML = reviewView.markList(period, reviewUi.markFilter);
  }

  function renderEntryNote(note) {
    if (!note) return "";
    if (note.length <= 80) return `<p class="note-text">${escapeHtml(note)}</p>`;
    return `<details class="entry-note"><summary>${escapeHtml(note.slice(0, 72))}… <span>展开</span></summary><p class="note-text">${escapeHtml(note)}</p></details>`;
  }

  function refilterLedger() {
    ledgerUi.monthCount = 1;
    renderEntries(trendUi.model);
  }

  function renderEntries(analysis) {
    const query = els.entrySearch.value.trim().toLocaleLowerCase();
    const scope = Number(els.ledgerScope.value);
    const items = scope ? trendCore.getPeriodComparison(analysis.items, {
      asOfDate: todayString(), windowDays: scope,
    }).current.items : analysis.items;
    ledgerUi.matches = items.filter((item) =>
      (!els.tagFilter.value || item.tags.includes(els.tagFilter.value)) &&
      reviewView.matchesReason(item, els.reasonFilter.value) &&
      (!query || [item.date, shortDate(item.date), item.note, ...item.tags].join(" ").toLocaleLowerCase().includes(query)));
    renderLedgerRows();
  }

  function renderLedgerRows({ append = false } = {}) {
    const results = ledgerUi.matches;
    const months = [...new Set(results.map((item) => item.date.slice(0, 7)))].reverse();
    const visible = new Set(months.slice(0, ledgerUi.monthCount));
    const rows = results.filter((item) => visible.has(item.date.slice(0, 7))).reverse();
    $("#entryCount").textContent = rows.length < results.length ? `显示 ${rows.length} / ${results.length} 晚` : `共 ${results.length} 晚`;
    els.loadEntriesBtn.hidden = rows.length === results.length;
    els.loadEntriesBtn.textContent = `继续查看 ${months[ledgerUi.monthCount] || ""} 的记录`;
    if (!results.length) {
      els.entryList.innerHTML = state.entries.length
        ? '<p class="muted">没有匹配的记录。请调整筛选条件或搜索词。</p>'
        : '<p class="muted">暂无记录。</p>';
      return;
    }
    const previousCount = append ? els.entryList.childElementCount : 0;
    const markup = rows.slice(previousCount)
      .map(
        (item) => `
          <article class="entry-item">
            <div class="item-row">
              <div>
                <p class="item-title"><button class="ledger-read" type="button" data-read-date="${item.date}">${item.date.slice(0, 4)}年${formatDate(item.date)} ↗</button></p>
                <p class="item-meta">${entryDetails.bedtimeLabel(item)} ${item.bedTime} · 离床 ${item.wakeTime} · 记录 ${formatDuration(item.duration)}</p>
              </div>
              <div class="entry-actions">
                <button class="mini-button" type="button" data-action="edit" data-id="${escapeHtml(item.id)}" title="编辑" aria-label="编辑">
                  编辑
                </button>
                <button class="mini-button delete" type="button" data-action="delete" data-id="${escapeHtml(item.id)}" title="删除" aria-label="删除">
                  删除
                </button>
              </div>
            </div>
            ${item.targetReasons.length ? `<div class="reason-list">${item.targetReasons.map((reason) => `<span class="reason-pill">${escapeHtml(reason)}</span>`).join("")}</div>` : ""}
            ${item.tags.length ? `<div class="tag-row">${item.tags.map((tag) => `<button type="button" data-ledger-tag="${escapeHtml(tag)}" aria-pressed="${els.tagFilter.value === tag}">${escapeHtml(tag)}</button>`).join("")}</div>` : ""}
            ${renderEntryNote(item.note)}
          </article>
        `,
      )
      .join("");
    if (append) {
      els.entryList.insertAdjacentHTML("beforeend", markup);
      els.entryList.children[previousCount]?.querySelector(".ledger-read")?.focus({ preventScroll: true });
    } else {
      els.entryList.innerHTML = markup;
    }
  }

  function handleLedgerClick(event) {
    const button = event.target.closest("button");
    if (!button) return;
    const { readDate, ledgerTag, id, action } = button.dataset;
    if (readDate) return openReader(readDate, "ledger");
    if (ledgerTag) {
      els.tagFilter.value = ledgerTag === els.tagFilter.value ? "" : ledgerTag;
      refilterLedger();
      els.tagFilter.focus();
      return;
    }
    const entry = state.entries.find((item) => item.id === id);
    if (!entry) return;
    if (action === "edit") editEntry(entry);
    if (action === "delete") deleteEntry(entry.id);
  }

  function editEntry(entry) {
    if (formDraftState.entryDirty && !confirm("当前记录有未保存的修改。放弃修改并打开所选记录？")) return false;
    els.editingId.value = entry.id;
    els.sleepDate.value = entry.date;
    els.bedTime.value = entry.bedTime;
    els.wakeTime.value = entry.wakeTime;
    els.note.value = entry.note || "";
    hydrateEntryDetails(entry);
    renderTags(entry.tags || []);
    formDraftState.entryDirty = false;
    els.form.querySelector(".primary-button").textContent = "更新记录";
    openRecordDialog();
    return true;
  }

  function deleteEntry(id) {
    const entry = state.entries.find((item) => item.id === id);
    if (!entry) return;
    const editing = els.editingId.value === id;
    const warning = editing && formDraftState.entryDirty ? "这晚未保存的修改也会一并删除。" : "";
    if (!confirm(`删除 ${formatDate(entry.date)} 的记录？${warning}`)) return;
    state.entries = state.entries.filter((item) => item.id !== id);
    persistEntries();
    queueCloudDelete(id);
    if (editing) resetEntryForm({ force: true });
    render();
  }

  function clearAll() {
    if (!state.entries.length) return;
    if (!confirm("清空所有记录？")) return;
    const deletedIds = state.entries.map((entry) => entry.id);
    state.entries = [];
    persistEntries();
    queueCloudDeletes(deletedIds);
    resetEntryForm({ force: true });
    render();
  }

  async function initCloudSync() {
    setCloudUi("checking", "正在检查云同步配置...");
    try {
      const configModule = await import("./firebase-config.js");
      const config = configModule.firebaseConfig;
      if (!config || !config.apiKey || !config.projectId || !config.appId) {
        setCloudUi("local", "未配置 Firebase，当前使用本地保存。");
        return;
      }

      const [{ initializeApp }, authModule, firestoreModule] = await Promise.all([
        import(`https://www.gstatic.com/firebasejs/${FIREBASE_SDK_VERSION}/firebase-app.js`),
        import(`https://www.gstatic.com/firebasejs/${FIREBASE_SDK_VERSION}/firebase-auth.js`),
        import(`https://www.gstatic.com/firebasejs/${FIREBASE_SDK_VERSION}/firebase-firestore.js`),
      ]);

      const app = initializeApp(config);
      syncState.auth = authModule.getAuth(app);
      syncState.db = firestoreModule.getFirestore(app);
      syncState.provider = new authModule.GoogleAuthProvider();
      syncState.firebase = { auth: authModule, firestore: firestoreModule };
      syncState.configured = true;
      await initGoogleIdentity(config.googleClientId);

      authModule.onAuthStateChanged(syncState.auth, async (user) => {
        syncState.user = user;
        syncState.ready = Boolean(user);
        renderCloudUi();
        if (user) {
          await loadCloudData();
        }
      });
      renderCloudUi();
    } catch (error) {
      console.error(error);
      setCloudUi("error", "云同步初始化失败，请检查 Firebase 配置。");
    }
  }

  async function signInWithGoogle() {
    if (!syncState.configured) return;
    setCloudUi("checking", "正在打开 Google 登录...");
    try {
      await syncState.firebase.auth.signInWithPopup(syncState.auth, syncState.provider);
    } catch (error) {
      console.error(error);
      setCloudUi("error", authErrorMessage(error));
    }
  }

  async function initGoogleIdentity(clientId) {
    if (!clientId) return;
    try {
      await loadScript("https://accounts.google.com/gsi/client");
      window.google.accounts.id.initialize({
        client_id: clientId,
        callback: handleGoogleIdentityCredential,
      });
      window.google.accounts.id.renderButton(els.googleButtonHost, {
        shape: "rectangular",
        size: "large",
        text: "signin_with",
        theme: "outline",
        width: 245,
      });
      syncState.googleReady = true;
    } catch (error) {
      console.error(error);
      syncState.googleReady = false;
    }
  }

  async function handleGoogleIdentityCredential(response) {
    if (!response || !response.credential || !syncState.firebase) {
      setCloudUi("error", "Google 登录没有返回凭证，请重试。");
      return;
    }
    setCloudUi("checking", "正在完成登录...");
    try {
      const credential = syncState.firebase.auth.GoogleAuthProvider.credential(response.credential);
      await syncState.firebase.auth.signInWithCredential(syncState.auth, credential);
    } catch (error) {
      console.error(error);
      setCloudUi("error", authErrorMessage(error));
    }
  }

  async function signOutCloud() {
    if (!syncState.auth) return;
    await syncState.firebase.auth.signOut(syncState.auth);
    syncState.ready = false;
    syncState.user = null;
    renderCloudUi();
  }

  async function refreshCloudData() {
    if (!syncState.ready || !syncState.firebase) return;
    clearTimeout(syncState.pendingTimer);
    const flushed = await flushCloudQueue();
    await loadCloudData({ flushPending: false });
    if (!flushed && hasPendingCloudOperations()) {
      setCloudUi("error", "已重新读取云端，但待处理更改尚未同步。");
    }
  }

  async function loadCloudData(options = {}) {
    if (!syncState.ready || syncState.loading) return false;
    syncState.loading = true;
    setCloudUi("checking", "正在读取云端记录...");
    let shouldFlush = false;
    try {
      const { collection, doc, getDoc, getDocs } = syncState.firebase.firestore;
      const settingsRef = doc(syncState.db, "users", syncState.user.uid, "profile", "settings");
      const entriesRef = collection(syncState.db, "users", syncState.user.uid, "entries");
      const [settingsSnapshot, entriesSnapshot] = await Promise.all([getDoc(settingsRef), getDocs(entriesRef)]);
      const rawCloudSettings = settingsSnapshot.exists() ? settingsSnapshot.data() : null;
      const cloudSettings = sanitizeSettings(rawCloudSettings || defaultSettings, {
        migrateLegacyThreshold: true,
      });
      const shouldUpgradeCloudSettings = !rawCloudSettings || settingsNeedCloudUpgrade(rawCloudSettings, cloudSettings);
      const shouldBackfillCloudSnapshots = Boolean(
        rawCloudSettings && !trendCore.sanitizeTargetHistory(rawCloudSettings.targetHistory).length,
      );
      const legacyTargetHistory = shouldBackfillCloudSnapshots
        ? legacyTargetHistoryForSettings(rawCloudSettings)
        : [];
      const cloudEntries = entriesSnapshot.docs
        .map((entryDoc) => ({ ...entryDoc.data(), id: entryDoc.id }))
        .filter(isValidEntry)
        .map(normalizeEntryForSave);
      const overlay = applyPendingCloudOperations(cloudEntries, cloudSettings);
      const snapshotBackfill = shouldBackfillCloudSnapshots
        ? backfillTargetSnapshots(overlay.entries, legacyTargetHistory)
        : { entries: overlay.entries, upserts: [] };

      state.settings = overlay.settings;
      state.entries = snapshotBackfill.entries;
      sortEntries();
      persistLocalOnly();
      hydrateForms();
      render();
      if (snapshotBackfill.upserts.length) queueCloudUpserts(snapshotBackfill.upserts);
      if (shouldUpgradeCloudSettings) queueCloudSettings(state.settings);
      syncState.lastSyncAt = new Date().toISOString();
      shouldFlush = hasPendingCloudOperations();
      setCloudUi("synced", `已读取云端：${cloudUserLabel(syncState.user)}`);
      return true;
    } catch (error) {
      console.error(error);
      setCloudUi("error", "读取云端记录失败，请检查 Firestore 是否已开启并配置规则。");
      return false;
    } finally {
      syncState.loading = false;
      if (shouldFlush && options.flushPending !== false) {
        await flushCloudQueue();
      }
    }
  }

  async function flushCloudQueue() {
    if (!syncState.ready || !syncState.firebase) {
      updateTrendSourceStatus("local");
      return false;
    }
    if (syncState.flushPromise) return syncState.flushPromise;
    if (syncState.loading) {
      scheduleCloudSave();
      return false;
    }

    const promise = performCloudQueueFlush();
    syncState.flushPromise = promise;
    try {
      return await promise;
    } finally {
      if (syncState.flushPromise === promise) syncState.flushPromise = null;
    }
  }

  async function performCloudQueueFlush() {
    clearTimeout(syncState.pendingTimer);
    const snapshot = cloudQueue.operations.slice();
    if (!snapshot.length) {
      updateTrendSourceStatus("synced");
      return true;
    }

    const compacted = compactCloudOperations(snapshot);
    const writes = [...compacted.entryOperations];
    if (compacted.settingsOperation) writes.push(compacted.settingsOperation);
    setCloudUi("checking", `正在同步 ${writes.length} 项更改...`);

    try {
      const { collection, doc, writeBatch } = syncState.firebase.firestore;
      const settingsRef = doc(syncState.db, "users", syncState.user.uid, "profile", "settings");
      const entriesRef = collection(syncState.db, "users", syncState.user.uid, "entries");
      const batchSize = 450;

      for (let offset = 0; offset < writes.length; offset += batchSize) {
        const batch = writeBatch(syncState.db);
        writes.slice(offset, offset + batchSize).forEach((operation) => {
          if (operation.type === "upsert") {
            // Entry operations contain complete snapshots; replacement also clears omitted optional fields.
            batch.set(doc(entriesRef, operation.entry.id), operation.entry);
          }
          if (operation.type === "delete") {
            batch.delete(doc(entriesRef, operation.id));
          }
          if (operation.type === "settings") {
            batch.set(settingsRef, operation.settings, { merge: true });
          }
        });
        await batch.commit();
      }

      cloudQueue.operations.splice(0, snapshot.length);
      persistCloudQueue();
      syncState.lastSyncAt = new Date().toISOString();
      setCloudUi("synced", "云端已同步。");
      if (hasPendingCloudOperations()) scheduleCloudSave();
      return true;
    } catch (error) {
      console.error(error);
      setCloudUi("error", "同步失败，请稍后重试。");
      return false;
    }
  }

  function scheduleCloudSave(delay = 650) {
    clearTimeout(syncState.pendingTimer);
    if (!syncState.ready || !syncState.firebase) {
      updateTrendSourceStatus("local");
      return;
    }
    syncState.pendingTimer = setTimeout(() => flushCloudQueue(), delay);
    setCloudUi("checking", "等待同步...");
  }

  function renderCloudUi() {
    if (!syncState.configured) {
      setCloudUi("local", "未配置 Firebase，当前使用本地保存。");
      return;
    }
    if (!syncState.user) {
      setCloudUi("local", "登录后可在不同设备同步记录。");
      els.googleButtonHost.hidden = !syncState.googleReady;
      els.signInBtn.hidden = syncState.googleReady;
      els.signOutBtn.hidden = true;
      els.syncNowBtn.hidden = true;
      return;
    }
    setCloudUi("checking", `已登录：${cloudUserLabel(syncState.user)}，正在读取云端...`);
    els.signInBtn.hidden = true;
    els.googleButtonHost.hidden = true;
    els.signOutBtn.hidden = false;
    els.syncNowBtn.hidden = false;
  }

  function setCloudUi(status, message) {
    const badgeText = {
      checking: "同步中",
      error: "异常",
      local: "本地",
      synced: "云端",
    };
    els.cloudBadge.textContent = badgeText[status] || "本地";
    els.cloudBadge.dataset.status = status;
    els.cloudStatus.textContent = message;
    updateTrendSourceStatus(status);
    if (!syncState.configured) {
      els.signInBtn.hidden = true;
      els.googleButtonHost.hidden = true;
      els.signOutBtn.hidden = true;
      els.syncNowBtn.hidden = true;
      return;
    }
    if (status !== "local" || syncState.configured) {
      els.signInBtn.hidden = syncState.ready;
      els.googleButtonHost.hidden = syncState.ready || !syncState.googleReady;
      els.signOutBtn.hidden = !syncState.ready;
      els.syncNowBtn.hidden = !syncState.ready;
    }
  }

  function updateTrendSourceStatus(status = "local") {
    if (!els.trendSourceStatus) return;
    els.checkSyncBtn.hidden = !syncState.ready;
    els.checkSyncBtn.disabled = status === "checking";
    els.checkSyncBtn.textContent = status === "checking" ? "核对中…" : "刷新核对";
    const pendingCount = pendingCloudOperationCount();
    const syncedAt = syncState.lastSyncAt
      ? new Date(syncState.lastSyncAt).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })
      : "";
    let label = "本地缓存";

    if (status === "checking") label = pendingCount ? `正在同步 · ${pendingCount} 项待处理` : "正在读取云端";
    if (status === "error") label = pendingCount ? `同步异常 · ${pendingCount} 项待处理` : "云端读取异常";
    if (status === "local" && syncState.configured && !syncState.user) label = "本机记录 · 登录同步";
    if (status === "local" && pendingCount) label = `本地缓存 · ${pendingCount} 项待同步`;
    if (status === "local" && !syncState.configured) label = "本地保存 · 未启用云同步";
    if (status === "synced") {
      label = pendingCount ? `云端数据 · ${pendingCount} 项待同步` : `云端数据${syncedAt ? ` · ${syncedAt}` : ""}`;
    }

    els.trendSourceStatus.dataset.status = status;
    els.trendSourceStatus.textContent = label;
  }

  function cloudUserLabel(user) {
    if (!user) return "当前账号";
    if (user.isAnonymous) return "匿名账号";
    return user.displayName || user.email || "Google 账号";
  }

  function authErrorMessage(error) {
    const code = error && error.code ? `（${error.code}）` : "";
    if (error && error.code === "auth/popup-blocked") {
      return "登录弹窗被浏览器拦截，请允许弹窗后重试。";
    }
    if (error && error.code === "auth/popup-closed-by-user") {
      return "登录窗口已关闭，请重新点击 Google 登录。";
    }
    return `登录失败${code}。请确认 Firebase 已启用 Google 登录，并添加 GitHub Pages 授权域名。`;
  }

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const existing = document.querySelector(`script[src="${src}"]`);
      if (existing) {
        existing.addEventListener("load", resolve, { once: true });
        if (window.google) resolve();
        return;
      }
      const script = document.createElement("script");
      script.src = src;
      script.async = true;
      script.defer = true;
      script.onload = resolve;
      script.onerror = reject;
      document.head.append(script);
    });
  }

  function analyzeEntries() {
    const normalizedEntries = trendCore.dedupeEntriesByDate(state.entries);
    const analysis = trendCore.analyzeEntries(normalizedEntries, state.settings);
    return {
      items: analysis.items.map((item) => ({
        ...item,
        targetReasonDetails: item.targetReasons,
        targetReasons: item.targetReasons.map(formatTargetReason),
      })),
    };
  }

  function formatTargetReason(reason) {
    if (reason.type === "late-bed") return `就寝延后 ${formatDelta(reason.minutes)}`;
    if (reason.type === "late-wake") return `离床延后 ${formatDelta(reason.minutes)}`;
    if (reason.type === "short-sleep") return "记录时段不足 6 小时";
    return "偏离目标";
  }

  function exportCsv() {
    const header = ["日期", "就寝时间", "起床时间", "记录时段", "当日目标就寝", "当日目标起床", "延后阈值", "影响因素", "备注", "就寝含义", "估计睡着", "最终醒来", "夜间清醒分钟", "晨起感受"];
    const rows = analyzeEntries().items.map((item) => [
      item.date,
      item.bedTime,
      item.wakeTime,
      formatDuration(item.duration),
      item.appliedTarget.targetBed,
      item.appliedTarget.targetWake,
      item.appliedTarget.driftThreshold,
      item.tags.join("；"),
      item.note || "",
      entryDetails.bedtimeLabel(item),
      item.sleepOnsetTime || "",
      item.finalWakeTime || "",
      item.awakeMinutes ?? "",
      entryDetails.feelings[item.morningFeeling] || "",
    ]);
    const csv = [header, ...rows].map((row) => row.map(csvCell).join(",")).join("\n");
    download(`sleep-rhythm-${todayString()}.csv`, `\uFEFF${csv}`, "text/csv;charset=utf-8");
  }

  function exportJson() {
    const payload = {
      version: 3,
      exportedAt: new Date().toISOString(),
      settings: state.settings,
      entries: state.entries,
    };
    download(`sleep-rhythm-${todayString()}.json`, JSON.stringify(payload, null, 2), "application/json");
  }

  function importJson(event) {
    const file = event.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const payload = JSON.parse(reader.result);
        if (!Array.isArray(payload.entries)) throw new Error("missing entries");
        const previousByDate = new Map(state.entries.map((entry) => [entry.date, entry]));
        const importedEntries = trendCore
          .dedupeEntriesByDate(payload.entries.filter(isValidEntry).map(normalizeEntryForSave));
        const importedWinners = importedEntries.filter((entry) => {
          const current = previousByDate.get(entry.date);
          return !current || (Date.parse(entry.updatedAt || "") || 0) >= (Date.parse(current.updatedAt || "") || 0);
        });
        state.entries = mergeEntries(state.entries, importedEntries);
        state.settings = sanitizeSettings(payload.settings || state.settings);
        persistEntries();
        persistSettings();
        queueCloudImport(importedWinners, state.settings);
        hydrateForms();
        render();
        if (els.backupMenu) els.backupMenu.open = false;
        notify(`备份已恢复，共 ${state.entries.length} 晚记录。`);
      } catch (error) {
        alert("导入失败，请检查 JSON 文件。");
      } finally {
        event.target.value = "";
      }
    };
    reader.readAsText(file);
  }

  function loadEntries() {
    try {
      const entries = JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");
      return Array.isArray(entries)
        ? trendCore.dedupeEntriesByDate(entries.filter(isValidEntry).map(normalizeEntryForSave))
        : [];
    } catch {
      return [];
    }
  }

  function loadSettings() {
    try {
      const stored = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}");
      if (!trendCore.sanitizeTargetHistory(stored.targetHistory).length) {
        pendingLocalSnapshotHistory = legacyTargetHistoryForSettings(stored);
      }
      return sanitizeSettings(stored, { migrateLegacyThreshold: true });
    } catch {
      return sanitizeSettings(defaultSettings);
    }
  }

  function loadChartPreferences() {
    try {
      const stored = JSON.parse(localStorage.getItem(CHART_PREFS_KEY) || "{}");
      return { showMedian: stored.showMedian !== false };
    } catch {
      return { showMedian: true };
    }
  }

  function loadCloudQueue() {
    try {
      const stored = JSON.parse(localStorage.getItem(CLOUD_QUEUE_KEY) || "{}");
      const candidates = Array.isArray(stored) ? stored : Array.isArray(stored.operations) ? stored.operations : [];

      if (!candidates.length && stored && typeof stored === "object") {
        const legacyUpserts = Array.isArray(stored.upserts)
          ? stored.upserts
          : stored.upserts && typeof stored.upserts === "object"
            ? Object.values(stored.upserts)
            : [];
        legacyUpserts.forEach((entry) => candidates.push({ type: "upsert", entry }));
        const legacyDeletes = Array.isArray(stored.deletes)
          ? stored.deletes
          : stored.deletes && typeof stored.deletes === "object"
            ? Object.keys(stored.deletes)
            : [];
        legacyDeletes.forEach((id) => candidates.push({ type: "delete", id }));
        if (stored.settings) candidates.push({ type: "settings", settings: stored.settings });
      }

      return {
        version: 1,
        operations: candidates.map(sanitizeCloudOperation).filter(Boolean),
      };
    } catch {
      return { version: 1, operations: [] };
    }
  }

  function sanitizeCloudOperation(operation) {
    if (!operation || typeof operation !== "object") return null;
    if (operation.type === "upsert" && isValidEntry(operation.entry)) {
      return { type: "upsert", entry: normalizeEntryForSave(operation.entry) };
    }
    if (operation.type === "delete" && typeof operation.id === "string" && operation.id) {
      return { type: "delete", id: operation.id };
    }
    if (operation.type === "settings" && operation.settings && typeof operation.settings === "object") {
      return { type: "settings", settings: sanitizeSettings(operation.settings) };
    }
    return null;
  }

  function persistCloudQueue() {
    try {
      localStorage.setItem(CLOUD_QUEUE_KEY, JSON.stringify(cloudQueue));
    } catch (error) {
      console.warn("无法保存云同步队列。", error);
    }
  }

  function enqueueCloudOperations(operations) {
    const validOperations = operations.map(sanitizeCloudOperation).filter(Boolean);
    if (!validOperations.length) return;
    cloudQueue.operations.push(...validOperations);
    persistCloudQueue();
    scheduleCloudSave();
  }

  function queueCloudUpsert(entry) {
    enqueueCloudOperations([{ type: "upsert", entry }]);
  }

  function queueCloudUpserts(entries) {
    enqueueCloudOperations(entries.map((entry) => ({ type: "upsert", entry })));
  }

  function queueCloudDelete(id) {
    enqueueCloudOperations([{ type: "delete", id }]);
  }

  function queueCloudDeletes(ids) {
    enqueueCloudOperations(ids.map((id) => ({ type: "delete", id })));
  }

  function queueCloudSettings(settings) {
    enqueueCloudOperations([{ type: "settings", settings }]);
  }

  function queueCloudImport(importedEntries, settings) {
    const operations = [];
    importedEntries.forEach((entry) => operations.push({ type: "upsert", entry }));
    operations.push({ type: "settings", settings });
    enqueueCloudOperations(operations);
  }

  function compactCloudOperations(operations = cloudQueue.operations) {
    const entryById = new Map();
    let settingsOperation = null;
    operations.map(sanitizeCloudOperation).filter(Boolean).forEach((operation) => {
      if (operation.type === "upsert") entryById.set(operation.entry.id, operation);
      if (operation.type === "delete") entryById.set(operation.id, operation);
      if (operation.type === "settings") settingsOperation = operation;
    });
    return {
      entryOperations: Array.from(entryById.values()),
      settingsOperation,
    };
  }

  function hasPendingCloudOperations() {
    return cloudQueue.operations.length > 0;
  }

  function pendingCloudOperationCount() {
    const compacted = compactCloudOperations();
    return compacted.entryOperations.length + (compacted.settingsOperation ? 1 : 0);
  }

  function applyPendingCloudOperations(cloudEntries, cloudSettings) {
    const baseEntries = mergeEntries([], cloudEntries);
    const entriesById = new Map(baseEntries.map((entry) => [entry.id, normalizeEntryForSave(entry)]));
    let settings = sanitizeSettings(cloudSettings, { migrateLegacyThreshold: true });

    cloudQueue.operations.map(sanitizeCloudOperation).filter(Boolean).forEach((operation) => {
      if (operation.type === "delete") entriesById.delete(operation.id);
      if (operation.type === "upsert") {
        entriesById.forEach((entry, id) => {
          if (id !== operation.entry.id && entry.date === operation.entry.date) entriesById.delete(id);
        });
        entriesById.set(operation.entry.id, operation.entry);
      }
      if (operation.type === "settings") settings = operation.settings;
    });

    return {
      entries: Array.from(entriesById.values()).sort(byDateValue),
      settings,
    };
  }

  function isValidEntry(entry) {
    return (
      entry &&
      entry.id &&
      trendCore.isValidDateString(entry.date) &&
      trendCore.isValidTimeString(entry.bedTime) &&
      trendCore.isValidTimeString(entry.wakeTime)
    );
  }

  function persistEntries() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state.entries));
  }

  function persistSettings() {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(state.settings));
  }

  function persistLocalOnly() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state.entries));
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(state.settings));
  }

  function mergeEntries(localEntries, cloudEntries) {
    return trendCore.dedupeEntriesByDate(
      [...localEntries, ...cloudEntries].filter(isValidEntry).map(normalizeEntryForSave),
    );
  }

  function sanitizeSettings(settings = {}, options = {}) {
    const source = settings && typeof settings === "object" ? settings : {};
    const rawThreshold = Number(source.driftThreshold);
    const threshold = Number.isFinite(rawThreshold)
      ? clamp(rawThreshold, 15, 120)
      : defaultSettings.driftThreshold;
    let currentTarget = {
      targetBed: trendCore.isValidTimeString(source.targetBed) ? source.targetBed : defaultSettings.targetBed,
      targetWake: trendCore.isValidTimeString(source.targetWake) ? source.targetWake : defaultSettings.targetWake,
      driftThreshold:
        options.migrateLegacyThreshold && threshold === legacyDefaultSettings.driftThreshold
          ? defaultSettings.driftThreshold
          : threshold,
    };
    let targetHistory = trendCore
      .sanitizeTargetHistory(source.targetHistory)
      .map((target) => ({ ...target, driftThreshold: clamp(target.driftThreshold, 15, 120) }));
    const hasExplicitTarget =
      trendCore.isValidTimeString(source.targetBed) && trendCore.isValidTimeString(source.targetWake);
    const shouldRestoreKnownHistory =
      options.migrateKnownHistory !== false &&
      !targetHistory.length &&
      currentTarget.targetBed === "23:00" &&
      ["06:30", "06:50", "07:00"].includes(currentTarget.targetWake) &&
      currentTarget.driftThreshold === 30;

    if (shouldRestoreKnownHistory) {
      targetHistory = knownTargetHistory.map((target) => ({ ...target }));
      currentTarget = { ...defaultSettings };
    } else if (!targetHistory.length) {
      targetHistory = [
        {
          effectiveFrom: hasExplicitTarget ? "0001-01-01" : WAKE_620_EFFECTIVE_FROM,
          ...currentTarget,
        },
      ];
      if (currentTarget.targetWake !== defaultSettings.targetWake) {
        currentTarget = { ...currentTarget, targetWake: defaultSettings.targetWake };
        targetHistory = trendCore.upsertTargetHistory(
          targetHistory,
          currentTarget,
          WAKE_620_EFFECTIVE_FROM,
        );
      }
    }

    const activeTarget = trendCore.resolveTargetForDate({ date: todayString() }, { targetHistory });
    return {
      targetBed: activeTarget.targetBed,
      targetWake: activeTarget.targetWake,
      driftThreshold: activeTarget.driftThreshold,
      targetHistoryVersion: TARGET_HISTORY_VERSION,
      targetHistory,
    };
  }

  function legacyTargetHistoryForSettings(settings = {}) {
    const rawThreshold = Number(settings.driftThreshold);
    const threshold = Number.isFinite(rawThreshold)
      ? clamp(
          rawThreshold === legacyDefaultSettings.driftThreshold
            ? defaultSettings.driftThreshold
            : rawThreshold,
          15,
          120,
        )
      : defaultSettings.driftThreshold;
    const legacyTarget = {
      targetBed: trendCore.isValidTimeString(settings.targetBed) ? settings.targetBed : defaultSettings.targetBed,
      targetWake: trendCore.isValidTimeString(settings.targetWake) ? settings.targetWake : defaultSettings.targetWake,
      driftThreshold: threshold,
    };
    const matchesKnownHistory =
      legacyTarget.targetBed === "23:00" &&
      ["06:30", "06:50", "07:00"].includes(legacyTarget.targetWake) &&
      legacyTarget.driftThreshold === 30;
    return matchesKnownHistory
      ? knownTargetHistory.slice(0, -1).map((target) => ({ ...target }))
      : [{ effectiveFrom: "0001-01-01", ...legacyTarget }];
  }

  function backfillTargetSnapshots(entries, targetHistory) {
    const upserts = [];
    const migratedEntries = entries.map((entry) => {
      if (normalizeTargetSnapshot(entry.targetSnapshot)) return entry;
      const target = trendCore.resolveTargetForDate({ date: entry.date }, { targetHistory });
      const migrated = {
        ...entry,
        targetSnapshot: {
          targetBed: target.targetBed,
          targetWake: target.targetWake,
          driftThreshold: target.driftThreshold,
          effectiveFrom: target.effectiveFrom || entry.date,
        },
      };
      upserts.push(migrated);
      return migrated;
    });
    return { entries: migratedEntries, upserts };
  }

  function normalizeEntryForSave(entry) {
    const normalized = {
      id: entry.id,
      date: entry.date,
      bedTime: entry.bedTime,
      wakeTime: entry.wakeTime,
      ...entryDetails.normalize(entry),
      tags: Array.isArray(entry.tags) ? entry.tags.filter((tag) => tags.includes(tag)) : [],
      note: entry.note || "",
      updatedAt: entry.updatedAt || new Date().toISOString(),
    };
    const targetSnapshot = normalizeTargetSnapshot(entry.targetSnapshot);
    if (targetSnapshot) normalized.targetSnapshot = targetSnapshot;
    return normalized;
  }

  function normalizeTargetSnapshot(targetSnapshot) {
    if (!trendCore.isValidTargetConfig(targetSnapshot)) return null;
    const normalized = {
      targetBed: targetSnapshot.targetBed,
      targetWake: targetSnapshot.targetWake,
      driftThreshold: clamp(Number(targetSnapshot.driftThreshold), 15, 120),
    };
    if (trendCore.isValidDateString(targetSnapshot.effectiveFrom)) {
      normalized.effectiveFrom = targetSnapshot.effectiveFrom;
    }
    return normalized;
  }

  function makeTargetSnapshot(date, existingSnapshot) {
    const existing = normalizeTargetSnapshot(existingSnapshot);
    if (existing) return existing;
    const target = trendCore.resolveTargetForDate({ date }, state.settings);
    return {
      targetBed: target.targetBed,
      targetWake: target.targetWake,
      driftThreshold: target.driftThreshold,
      effectiveFrom: target.effectiveFrom || date,
    };
  }

  function settingsNeedCloudUpgrade(raw, sanitized) {
    const rawHistory = trendCore.sanitizeTargetHistory(raw && raw.targetHistory);
    return Boolean(
      !raw ||
        raw.targetHistoryVersion !== TARGET_HISTORY_VERSION ||
        raw.targetBed !== sanitized.targetBed ||
        raw.targetWake !== sanitized.targetWake ||
        Number(raw.driftThreshold) !== Number(sanitized.driftThreshold) ||
        JSON.stringify(rawHistory) !== JSON.stringify(sanitized.targetHistory),
    );
  }

  function sortEntries() {
    state.entries.sort(byDateValue);
  }

  function byDateValue(a, b) {
    return a.date.localeCompare(b.date);
  }

  function average(values) {
    if (!values.length) return 0;
    return values.reduce((sum, value) => sum + value, 0) / values.length;
  }

  function formatDuration(minutes) {
    const rounded = Math.round(minutes);
    const hours = Math.floor(rounded / 60);
    const mins = rounded % 60;
    return `${hours}h${String(mins).padStart(2, "0")}`;
  }

  function formatDelta(minutes) {
    if (minutes < 60) return `${Math.round(minutes)} 分钟`;
    const rounded = Math.round(minutes);
    const hours = Math.floor(rounded / 60);
    const mins = rounded % 60;
    return mins ? `${hours} 小时 ${mins} 分钟` : `${hours} 小时`;
  }

  function formatAxisTime(minutes) {
    const normalized = minutes % (24 * 60);
    return `${String(Math.floor(normalized / 60)).padStart(2, "0")}:00`;
  }

  function formatDate(date) {
    const parsed = new Date(`${date}T00:00:00`);
    return parsed.toLocaleDateString("zh-CN", { month: "short", day: "numeric", weekday: "short" });
  }

  function formatHistoryDate(date) {
    if (!trendCore.isValidDateString(date)) return "今天";
    const [year, month, day] = date.split("-").map(Number);
    if (date === "0001-01-01") return "最早记录";
    return `${year}年${month}月${day}日`;
  }

  function shortDate(date) {
    const [, month, day] = date.split("-");
    return `${Number(month)}/${Number(day)}`;
  }

  function todayString() {
    const now = new Date();
    const year = now.getFullYear();
    const month = String(now.getMonth() + 1).padStart(2, "0");
    const day = String(now.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  }

  function clamp(value, min, max) {
    return Math.min(Math.max(value, min), max);
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (char) => {
      const map = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" };
      return map[char];
    });
  }

  function makeId() {
    if (window.crypto && typeof window.crypto.randomUUID === "function") {
      return window.crypto.randomUUID();
    }
    return `entry-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  }

  function csvCell(value) {
    const text = String(value ?? "");
    return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  }

  function download(filename, content, type) {
    const blob = new Blob([content], { type });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  function debounce(fn, delay) {
    let timer = 0;
    return (...args) => {
      clearTimeout(timer);
      timer = setTimeout(() => fn(...args), delay);
    };
  }
})();
