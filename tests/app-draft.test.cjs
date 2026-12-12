const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const core = require("../trend-core.js");
const entryDetails = require("../entry-details.js");

const SETTINGS_KEY = "sleep-rhythm.settings.v1";
const ENTRY_KEY = "sleep-rhythm.entries.v1";
const target = (bed = "23:00", wake = "06:20") => ({
  targetBed: bed, targetWake: wake, driftThreshold: 30, targetHistoryVersion: 1,
  targetHistory: [{ effectiveFrom: "2026-08-31", targetBed: bed, targetWake: wake, driftThreshold: 30 }],
});
const record = (id, date, bedTime = "23:10", wakeTime = "06:25") => ({
  id, date, bedTime, wakeTime, note: "原始备注", tags: ["运动"],
  targetSnapshot: target().targetHistory[0], updatedAt: "2026-10-04T01:00:00.000Z",
});
const plain = (value) => JSON.parse(JSON.stringify(value));

// Runs the actual application functions with in-memory DOM/storage/Firestore.
// Startup and view markup are isolated, while real model building, dialog,
// navigation, validation and synchronization code remain under test. No Firebase
// request, authentication, real browser storage or almanac renderer is needed.
function harness(entries = [], today = "") {
  const stored = new Map([[ENTRY_KEY, JSON.stringify(entries)], [SETTINGS_KEY, JSON.stringify(target())]]);
  const elements = new Map();
  const documentListeners = new Map();
  const fixture = {
    tags: [], confirms: [], confirmResult: true, renders: 0, chartRenders: 0,
    cloudEntries: entries, cloudSettings: target("22:45", "06:10"),
    animationFrames: [], scrolls: [], dialogOpens: [], dialogCloses: [],
    activeElement: null, renderedDates: new Set(), today,
  };
  class TestDate extends Date {
    constructor(...args) {
      super(...(args.length || !fixture.today ? args : [`${fixture.today}T12:00:00`]));
    }
  }
  fixture.writeBatch = () => {
    const operations = [];
    return {
      set(ref, data, options = {}) { operations.push({ type: "set", ref, data: plain(data), options }); },
      delete(ref) { operations.push({ type: "delete", ref }); },
      async commit() {
        for (const operation of operations) {
          const id = operation.ref.at(-1);
          if (operation.ref.at(-2) === "profile") {
            fixture.cloudSettings = operation.options.merge ? { ...fixture.cloudSettings, ...operation.data } : operation.data;
            continue;
          }
          const old = fixture.cloudEntries.find((entry) => entry.id === id);
          fixture.cloudEntries = fixture.cloudEntries.filter((entry) => entry.id !== id);
          if (operation.type === "set") fixture.cloudEntries.push(operation.options.merge ? { ...old, ...operation.data } : operation.data);
        }
      },
    };
  };
  function eventFor(name, targetElement, properties = {}) {
    return {
      type: name, target: targetElement, defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; },
      ...properties,
    };
  }
  function element(selector) {
    if (!elements.has(selector)) {
      const listeners = new Map();
      const attributes = new Map();
      const classes = new Set();
      const node = {
        selector, tagName: /^#(?:record|settings)Dialog$/.test(selector) ? "DIALOG" : "DIV",
        value: "", checked: false, dataset: {}, textContent: "", innerHTML: "",
        hidden: false, open: false, disabled: false, parentElement: null,
        addEventListener(name, fn) { if (!listeners.has(name)) listeners.set(name, []); listeners.get(name).push(fn); },
        dispatch(name, targetElement = this, properties = {}) {
          const event = eventFor(name, targetElement, properties);
          (listeners.get(name) || []).forEach((fn) => fn(event));
          // Native dialog Escape dispatches cancel and closes unless prevented.
          if (name === "cancel" && !event.defaultPrevented && this.open) this.close();
          return event;
        },
        querySelector(child) {
          const date = /^\[data-date="([^"]+)"\]$/.exec(child)?.[1];
          if (selector === "#monthCharts" && date && !fixture.renderedDates.has(date)) return null;
          const childElement = element(`${selector} ${child}`);
          childElement.parentElement = this;
          return childElement;
        },
        querySelectorAll(child) {
          if (selector === ".period-switch" && child === "[data-summary-days]") return summaryButtons;
          return [];
        },
        closest(match) {
          if (match === "dialog" && this.tagName === "DIALOG") return this;
          if (match === selector) return this;
          const dataAttribute = /^\[data-([\w-]+)\]$/.exec(match)?.[1];
          const dataKey = dataAttribute?.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
          if (dataKey && Object.hasOwn(this.dataset, dataKey)) return this;
          return this.parentElement?.closest(match) || null;
        },
        getBoundingClientRect() { return { left: 0, top: 0, right: 300, bottom: 400, width: 300, height: 400 }; },
        scrollIntoView(options) { fixture.scrolls.push({ selector, options }); },
        focus() { fixture.activeElement = this; },
        showModal() {
          assert.equal(this.tagName, "DIALOG", "only a dialog can become modal");
          assert.equal(this.open, false, "showModal must not reopen an open dialog");
          this.open = true;
          fixture.dialogOpens.push(selector);
        },
        close() {
          if (!this.open) return;
          this.open = false;
          fixture.dialogCloses.push(selector);
          this.dispatch("close");
        },
        setCustomValidity() {}, reportValidity() { return true; }, checkValidity() { return true; },
        setAttribute(name, value) { attributes.set(name, String(value)); this[name] = String(value); },
        getAttribute(name) { return attributes.get(name) ?? null; },
        removeAttribute(name) { attributes.delete(name); delete this[name]; },
        classList: {
          add(...values) { values.forEach((value) => classes.add(value)); },
          remove(...values) { values.forEach((value) => classes.delete(value)); },
          contains(value) { return classes.has(value); },
          toggle(value, force) {
            const shouldAdd = force == null ? !classes.has(value) : Boolean(force);
            if (shouldAdd) classes.add(value); else classes.delete(value);
            return shouldAdd;
          },
        },
      };
      const date = /\[data-date="([^"]+)"\]$/.exec(selector)?.[1];
      if (date) node.dataset.date = date;
      elements.set(selector, node);
    }
    return elements.get(selector);
  }
  const pageButtons = ["journal", "ledger", "archive"].map((page) => {
    const button = element(`[data-page-target="${page}"]`);
    button.dataset.pageTarget = page;
    return button;
  });
  const recordButton = element("[data-open-record]");
  const recordButtons = [recordButton, element(".ledger-create"), element(".record-link")];
  const settingsButton = element("[data-open-settings]");
  const closeButtons = ["record", "settings"].map((kind) => {
    const button = element(`#${kind}Dialog [data-close-dialog]`);
    button.parentElement = element(`#${kind}Dialog`);
    return button;
  });
  const summaryButtons = [7, 28].map((days) => {
    const button = element(`[data-summary-days="${days}"]`);
    button.dataset.summaryDays = String(days);
    return button;
  });
  element("#monthCharts").parentElement = element("#trendWorkspace");
  element("#entryForm").parentElement = element("#recordDialog");
  element("#settingsForm").parentElement = element("#settingsDialog");
  const querySelectorAll = (selector) => {
    if (selector === 'input[name="tags"]:checked') return fixture.tags.map((value) => ({ value }));
    if (selector === "[data-page-target]") return pageButtons;
    if (selector === "[data-open-record]") return recordButtons;
    if (selector === "[data-open-settings]") return [settingsButton];
    if (selector === "[data-close-dialog]") return closeButtons;
    return [];
  };
  const requestAnimationFrame = (callback) => fixture.animationFrames.push(callback);
  const context = {
    window: {
      location: { hash: "" }, SleepTrendCore: core, SleepEntryDetails: entryDetails,
      SleepReviewView: require("../review-view.js"), SleepAlmanacView: require("../almanac-view.js"),
      addEventListener: element("window").addEventListener, crypto: { randomUUID: () => "generated-id" }, requestAnimationFrame,
      scrollTo(options) { fixture.scrolls.push({ selector: "window", options }); },
    },
    document: {
      querySelector: element, querySelectorAll,
      addEventListener(name, fn) { if (!documentListeners.has(name)) documentListeners.set(name, []); documentListeners.get(name).push(fn); },
      get activeElement() { return fixture.activeElement; },
    },
    localStorage: { getItem: (key) => stored.get(key) || null, setItem: (key, value) => stored.set(key, value) },
    confirm(message) { fixture.confirms.push(message); return fixture.confirmResult; },
    alert(message) { throw new Error(`Unexpected alert: ${message}`); },
    console, Date: TestDate, setTimeout: () => 1, clearTimeout() {}, requestAnimationFrame, __fixture: fixture,
  };
  let source = fs.readFileSync(path.join(__dirname, "../app.js"), "utf8");
  assert.match(source, /^  init\(\);$/m, "test harness must disable startup");
  source = source.replace(/^  init\(\);$/m, "");
  source = source.replace(/\}\)\(\);\s*$/, `
    renderChart = () => {
      trendUi.model = buildTrendModel(analyzeEntries());
      __fixture.chartRenders += 1;
      __fixture.renderedDates = new Set(trendUi.model.items.map(item => item.date));
    };
    render = () => { __fixture.renders += 1; renderChart(); renderRecordAction(); };
    renderTags = (selected = []) => { __fixture.tags = Array.from(selected); };
    renderTargetHistory = () => {};
    updateTrendSourceStatus = () => {};
    setCloudUi = () => {};
    syncState.ready = true;
    syncState.user = { uid: "isolated-test" };
    syncState.firebase = { firestore: {
      doc: (...parts) => parts, collection: (...parts) => parts,
      getDoc: async () => ({ exists: () => true, data: () => __fixture.cloudSettings }),
      getDocs: async () => ({ docs: __fixture.cloudEntries.map(entry => ({ id: entry.id, data: () => entry })) }),
      writeBatch: __fixture.writeBatch,
    } };
    globalThis.appTest = { els, state, cloudQueue, formDraftState, trendUi, workspaceUi, bindEvents, hydrateForms,
      saveEntry, saveSettings, resetEntryForm, editEntry, deleteEntry, loadCloudData, normalizeEntryForSave, flushCloudQueue,
      openRecordDialog, openDialog, closeDialog, renderRecordHeading, renderRecordAction, showPage,
      handleTrendKeydown, selectTrendDate, clearTrendSelection, buildTrendModel, analyzeEntries, renderChart };
  })();`);
  vm.runInNewContext(source, context, { filename: "app.js" });
  const app = context.appTest;
  app.hydrateForms();
  app.bindEvents();
  app.renderChart();
  const day = (date) => app.els.monthCharts.querySelector(`[data-date="${date}"]`);
  return {
    ...app, fixture, stored, element, pageButtons, recordButton, recordButtons, settingsButton, closeButtons, day,
    submit: { preventDefault() {} }, refresh: () => app.loadCloudData({ flushPending: false }),
    flushAnimationFrames() { while (fixture.animationFrames.length) fixture.animationFrames.shift()(0); },
    dispatchDocument(name, targetElement, properties = {}) {
      const event = eventFor(name, targetElement, properties);
      (documentListeners.get(name) || []).forEach((listener) => listener(event));
      return event;
    },
  };
}

test("cloud hydration initializes pristine fields with downloaded settings", async () => {
  const h = harness();
  assert.equal(await h.refresh(), true);
  assert.equal(h.els.bedTime.value, "22:45");
  assert.equal(h.els.wakeTime.value, "06:10");
  assert.equal(h.els.targetBed.value, "22:45");
});

test("cloud refresh preserves an old record's identity, date and fields before saving", async () => {
  const old = record("old", "2026-09-18");
  const h = harness([old]);
  h.editEntry(h.state.entries[0]);
  assert.equal(await h.refresh(), true);
  assert.equal(h.els.editingId.value, "old");
  assert.equal(h.els.sleepDate.value, old.date);
  assert.equal(h.els.bedTime.value, old.bedTime);
  assert.equal(h.els.wakeTime.value, old.wakeTime);
  assert.equal(h.els.note.value, old.note);
  h.saveEntry(h.submit);
  assert.equal(h.state.entries.length, 1);
  assert.equal(h.state.entries[0].date, old.date);
  assert.equal(h.fixture.confirms.length, 0);
});

test("note input and tag changes each protect a new draft during cloud refresh", async () => {
  for (const eventName of ["input", "change"]) {
    const h = harness();
    h.els.sleepDate.value = "2026-10-03";
    h.els.note.value = "尚未保存的新备注";
    h.fixture.tags = ["失眠"];
    h.els.form.dispatch(eventName, eventName === "input" ? h.els.note : h.els.tagGrid);
    assert.equal(await h.refresh(), true);
    assert.equal(h.els.sleepDate.value, "2026-10-03");
    assert.equal(h.els.bedTime.value, "23:00");
    assert.equal(h.els.note.value, "尚未保存的新备注");
    assert.deepEqual(h.fixture.tags, ["失眠"]);
    assert.equal(h.els.targetBed.value, "22:45", "the untouched settings form still hydrates");
  }
});

test("unsaved settings survive cloud refresh while untouched entry defaults hydrate", async () => {
  const h = harness();
  h.els.targetBed.value = "22:30";
  h.els.driftThreshold.value = "45";
  h.els.driftValue.textContent = "45 分钟";
  h.els.settingsForm.dispatch("input", h.els.targetBed);
  assert.equal(await h.refresh(), true);
  assert.equal(h.els.targetBed.value, "22:30");
  assert.equal(h.els.driftThreshold.value, "45");
  assert.equal(h.els.driftValue.textContent, "45 分钟");
  assert.equal(h.els.bedTime.value, "22:45");
});

test("cancelling a same-date replacement leaves entries, queue, storage and draft intact", () => {
  const h = harness([record("existing", "2026-10-03")]);
  h.els.sleepDate.value = "2026-10-03";
  h.els.bedTime.value = "23:50";
  h.els.note.value = "替换草稿";
  h.els.form.dispatch("input");
  h.fixture.confirmResult = false;
  const before = JSON.stringify(h.state.entries);
  const storageBefore = Array.from(h.stored);
  h.saveEntry(h.submit);
  assert.equal(JSON.stringify(h.state.entries), before);
  assert.deepEqual(Array.from(h.stored), storageBefore);
  assert.equal(h.cloudQueue.operations.length, 0);
  assert.equal(h.els.note.value, "替换草稿");
  assert.equal(h.formDraftState.entryDirty, true);
  assert.match(h.fixture.confirms[0], /23:10 → 06:25/);
});

test("confirmed same-date replacement retains the existing id and clears the saved draft", () => {
  const h = harness([record("existing", "2026-10-03")]);
  h.els.sleepDate.value = "2026-10-03";
  h.els.bedTime.value = "23:50";
  h.els.form.dispatch("input");
  h.saveEntry(h.submit);
  assert.equal(h.state.entries.length, 1);
  assert.equal(h.state.entries[0].id, "existing");
  assert.equal(h.state.entries[0].bedTime, "23:50");
  assert.deepEqual(plain(h.cloudQueue.operations.map((op) => op.type)), ["upsert"]);
  assert.equal(h.fixture.confirms.length, 1, "successful save must not ask to discard the same draft");
  assert.equal(h.formDraftState.entryDirty, false);
});

test("moving an edit onto another date confirms before replacing its record", () => {
  const h = harness([record("edited", "2026-10-02"), record("destination", "2026-10-03")]);
  h.editEntry(h.state.entries.find((entry) => entry.id === "edited"));
  h.els.sleepDate.value = "2026-10-03";
  h.els.form.dispatch("change");
  h.fixture.confirmResult = false;
  h.saveEntry(h.submit);
  assert.equal(h.state.entries.length, 2);
  assert.equal(h.cloudQueue.operations.length, 0);
  h.fixture.confirmResult = true;
  h.saveEntry(h.submit);
  assert.equal(h.state.entries.length, 1);
  assert.equal(h.state.entries[0].id, "edited");
  assert.equal(h.state.entries[0].date, "2026-10-03");
  assert.deepEqual(plain(h.cloudQueue.operations.map((op) => [op.type, op.id || op.entry.id])), [["delete", "destination"], ["upsert", "edited"]]);
});

test("discarding a dirty draft to reset or switch records is cancellable", () => {
  const h = harness([record("existing", "2026-10-03")]);
  h.els.note.value = "保留我";
  h.els.form.dispatch("input");
  h.fixture.confirmResult = false;
  assert.equal(h.resetEntryForm(), false);
  assert.equal(h.editEntry(h.state.entries[0]), false);
  assert.equal(h.els.note.value, "保留我");
  assert.equal(h.els.editingId.value, "");
  assert.equal(h.formDraftState.entryDirty, true);
  h.fixture.confirmResult = true;
  assert.equal(h.editEntry(h.state.entries[0]), true);
  assert.equal(h.els.editingId.value, "existing");
  assert.equal(h.formDraftState.entryDirty, false);
});

test("saving settings preserves a dirty entry even if its time still equals the old target", () => {
  const h = harness();
  h.els.note.value = "已开始填写";
  h.els.form.dispatch("input", h.els.note);
  h.els.targetBed.value = "22:45";
  h.els.settingsForm.dispatch("input", h.els.targetBed);
  h.saveSettings(h.submit);
  assert.equal(h.els.bedTime.value, "23:00");
  assert.equal(h.els.note.value, "已开始填写");
  assert.equal(h.formDraftState.entryDirty, true);
  assert.equal(h.formDraftState.settingsDirty, false);
});

test("optional sleep details survive save, cloud normalization, download and editing", async () => {
  const h = harness();
  const details = { bedTimeKind: "bed", sleepOnsetTime: "23:35", finalWakeTime: "06:00", awakeMinutes: 0, morningFeeling: "tired" };
  h.els.sleepDate.value = "2026-10-03";
  h.els.bedTime.value = "23:10";
  h.els.wakeTime.value = "06:25";
  for (const [field, value] of Object.entries(details)) h.els[field].value = String(value);
  h.els.form.dispatch("input", h.els.awakeMinutes);
  h.saveEntry(h.submit);
  assert.equal(h.state.entries.length, 1);
  for (const [field, value] of Object.entries(details)) assert.equal(h.state.entries[0][field], value);
  const normalized = h.normalizeEntryForSave(h.state.entries[0]);
  for (const [field, value] of Object.entries(details)) assert.equal(normalized[field], value);
  const queued = h.cloudQueue.operations.find((operation) => operation.type === "upsert").entry;
  for (const [field, value] of Object.entries(details)) assert.equal(queued[field], value);

  // Clear pending writes so the download must reconstruct from the cloud snapshot.
  h.cloudQueue.operations.splice(0);
  h.fixture.cloudEntries = [plain(normalized)];
  h.state.entries = [];
  assert.equal(await h.refresh(), true);
  assert.equal(h.state.entries.length, 1);
  for (const [field, value] of Object.entries(details)) assert.equal(h.state.entries[0][field], value);
  h.editEntry(h.state.entries[0]);
  for (const [field, value] of Object.entries(details)) assert.equal(String(h.els[field].value), String(value));
  assert.equal(h.els.sleepDate.value, "2026-10-03");
});

test("cleared optional fields stay empty after uploading and reading the cloud record", async () => {
  const h = harness([{ ...record("existing", "2026-10-03"), bedTimeKind: "bed", sleepOnsetTime: "23:35", finalWakeTime: "06:00", awakeMinutes: 0, morningFeeling: "tired" }]);
  h.editEntry(h.state.entries[0]);
  const clearedFields = ["sleepOnsetTime", "finalWakeTime", "awakeMinutes", "morningFeeling"];
  for (const field of clearedFields) h.els[field].value = "";
  h.els.form.dispatch("input", h.els.awakeMinutes);
  h.saveEntry(h.submit);
  for (const field of clearedFields) assert.equal(h.state.entries[0][field], undefined);
  assert.equal(await h.flushCloudQueue(), true);
  assert.equal(h.cloudQueue.operations.length, 0);
  assert.equal(await h.refresh(), true);
  for (const field of clearedFields) assert.equal(h.state.entries[0][field], undefined, `${field} must not return from a stale cloud value`);
  h.editEntry(h.state.entries[0]);
  for (const field of clearedFields) assert.equal(h.els[field].value, "");
});

function entryDraft(h) {
  const fields = ["editingId", "sleepDate", "bedTime", "wakeTime", "bedTimeKind",
    "sleepOnsetTime", "finalWakeTime", "awakeMinutes", "morningFeeling", "note"];
  return {
    ...Object.fromEntries(fields.map((field) => [field, h.els[field].value])),
    tags: plain(h.fixture.tags), dirty: h.formDraftState.entryDirty,
  };
}

test("all three record actions use today's date even if a tab stayed open overnight", () => {
  const yesterday = record("old", "2026-12-31");
  for (let i = 0; i < 3; i++) {
    const h = harness([yesterday], yesterday.date);
    h.fixture.today = "2027-01-01";
    const click = h.recordButtons[i].dispatch("click");
    assert.equal(click.defaultPrevented, true);
    assert.deepEqual(h.fixture.dialogOpens, ["#recordDialog"]);
    assert.equal(h.els.sleepDate.value, h.fixture.today);
    assert.equal(h.els.editingId.value, "");
    h.saveEntry(h.submit);
    assert.deepEqual(plain(h.state.entries.map((item) => item.date)), [yesterday.date, h.fixture.today]);
    assert.equal(h.fixture.confirms.length, 0);
  }
});

test("all three record actions edit today's saved night instead of offering a blank replacement", () => {
  const today = { ...record("saved", "2027-01-01"), awakeMinutes: 0 };
  for (let i = 0; i < 3; i++) {
    const h = harness([today], today.date);
    h.recordButtons[i].dispatch("click");
    assert.deepEqual(h.fixture.dialogOpens, ["#recordDialog"]);
    assert.equal(h.els.editingId.value, today.id);
    assert.equal(h.els.note.value, today.note);
    assert.equal(h.els.awakeMinutes.value, 0);
    assert.deepEqual(plain(h.fixture.tags), today.tags);
    assert.equal(h.cloudQueue.operations.length, 0);
  }
});

test("resuming a tab refreshes the day once without changing drafts or an open historical edit", () => {
  const old = record("old", "2026-12-31");
  for (const mode of ["pristine", "draft", "editing"]) {
    const h = harness([old], old.date);
    if (mode === "editing") h.editEntry(h.state.entries[0]);
    if (mode === "draft") {
      h.els.note.value = "还有几句话没写完";
      h.els.form.dispatch("input", h.els.note);
    }
    const before = entryDraft(h);
    h.fixture.today = "2027-01-01";
    h.dispatchDocument("visibilitychange");
    if (mode === "pristine") {
      assert.equal(h.els.sleepDate.value, h.fixture.today);
      assert.match(h.els.recordTodayLink.innerHTML, /记下昨夜/);
    } else {
      assert.deepEqual(entryDraft(h), before);
    }
    assert.match(h.els.headerDate.textContent, /2027年1月1日/);
    h.els.headerDate.textContent = "unchanged";
    h.element("window").dispatch("focus");
    h.element("window").dispatch("pageshow");
    assert.equal(h.els.headerDate.textContent, "unchanged");
    assert.equal(h.cloudQueue.operations.length, 0);
  }
});

test("deleting a saved night clears its closed edit only after confirmation", () => {
  for (const dirty of [false, true]) {
    const old = record("old", "2026-12-30");
    const other = record("other", "2026-12-31");
    const h = harness([old, other], "2027-01-01");
    h.editEntry(h.state.entries[0]);
    if (dirty) {
      h.els.note.value = "未保存";
      h.els.form.dispatch("input", h.els.note);
    }
    h.closeDialog(h.els.recordDialog);
    const draft = entryDraft(h);
    h.deleteEntry(other.id);
    assert.deepEqual(entryDraft(h), draft);
    h.fixture.confirmResult = false;
    h.deleteEntry(old.id);
    assert.deepEqual(entryDraft(h), draft);
    assert.equal(h.state.entries.length, 1);
    if (dirty) assert.match(h.fixture.confirms.at(-1), /未保存/);
    h.fixture.confirmResult = true;
    h.deleteEntry(old.id);
    assert.equal(h.fixture.confirms.length, 3);
    assert.equal(h.formDraftState.entryDirty, false);
    assert.equal(h.els.editingId.value, "");
    assert.match(h.els.recordTodayLink.innerHTML, /记下昨夜/);
    h.els.recordTodayLink.dispatch("click");
    assert.equal(h.els.note.value, "");
    assert.equal(h.els.sleepDate.value, h.fixture.today);
    h.saveEntry(h.submit);
    assert.deepEqual(plain(h.state.entries.map((item) => item.date)), [h.fixture.today]);
    assert.deepEqual(plain(h.cloudQueue.operations.map((op) => op.type)), ["delete", "delete", "upsert"]);
  }
});

test("closing a record dialog by close action, button, Escape or backdrop retains its whole draft", () => {
  const h = harness();
  h.openRecordDialog();
  h.els.sleepDate.value = "2026-10-03";
  h.els.note.value = "尚未保存\n第二行备注";
  h.els.bedTimeKind.value = "bed";
  h.els.sleepOnsetTime.value = "00:10";
  h.els.finalWakeTime.value = "06:00";
  h.els.awakeMinutes.value = "0";
  h.els.morningFeeling.value = "tired";
  h.fixture.tags = ["生病", "失眠"];
  h.els.form.dispatch("input", h.els.note);
  const draft = entryDraft(h);
  const storageBefore = Array.from(h.stored);
  const closers = [
    () => h.closeDialog(h.els.recordDialog),
    () => h.closeButtons[0].dispatch("click"),
    () => h.els.recordDialog.dispatch("cancel"),
    () => h.els.recordDialog.dispatch("click", h.els.recordDialog, { clientX: -1, clientY: -1 }),
  ];
  for (const close of closers) {
    assert.equal(h.els.recordDialog.open, true);
    close();
    assert.equal(h.els.recordDialog.open, false);
    assert.deepEqual(entryDraft(h), draft);
    h.recordButton.dispatch("click");
    assert.equal(h.els.recordDialog.open, true);
    assert.deepEqual(entryDraft(h), draft);
    assert.equal(h.els.recordDialogTitle.textContent, "记下这一晚");
    assert.equal(h.fixture.activeElement, h.els.sleepDate);
  }
  assert.equal(h.fixture.confirms.length, 0);
  assert.equal(h.cloudQueue.operations.length, 0);
  assert.deepEqual(Array.from(h.stored), storageBefore);
});

test("the main record action resumes a closed historical edit even before any field is dirty", () => {
  const old = record("historical-id", "2026-09-18");
  const h = harness([old]);
  assert.equal(h.editEntry(h.state.entries[0]), true);
  assert.equal(h.els.recordDialog.open, true);
  assert.equal(h.formDraftState.entryDirty, false);
  const draft = entryDraft(h);
  h.closeDialog(h.els.recordDialog);
  assert.match(h.els.recordTodayLink.innerHTML, /继续编辑/);
  const click = h.els.recordTodayLink.dispatch("click");
  assert.equal(click.defaultPrevented, true);
  assert.equal(h.els.recordDialog.open, true);
  assert.deepEqual(entryDraft(h), draft);
  assert.equal(h.els.editingId.value, old.id);
  assert.equal(h.els.recordDialogTitle.textContent, "编辑这一晚");
  assert.equal(h.fixture.confirms.length, 0);
  assert.equal(h.cloudQueue.operations.length, 0);
  assert.deepEqual(h.fixture.scrolls, [], "editing opens a dialog instead of scrolling a hidden form");
});

test("the main record action resumes a closed new draft without asking to discard it", () => {
  const h = harness();
  h.openRecordDialog();
  h.els.sleepDate.value = "2026-10-03";
  h.els.note.value = "主按钮也应该继续这份草稿";
  h.els.form.dispatch("input", h.els.note);
  const draft = entryDraft(h);
  h.closeDialog(h.els.recordDialog);
  assert.match(h.els.recordTodayLink.innerHTML, /继续记录/);
  h.els.recordTodayLink.dispatch("click");
  assert.equal(h.els.recordDialog.open, true);
  assert.deepEqual(entryDraft(h), draft);
  assert.equal(h.fixture.confirms.length, 0);
});

test("saving targets and then refreshing cloud data preserves a closed new or historical draft", async () => {
  for (const editing of [false, true]) {
    const h = harness([record("old", "2026-09-18")]);
    if (editing) h.editEntry(h.state.entries[0]); else h.openRecordDialog();
    h.els.note.value = "时刻仍等于旧目标，但草稿已经开始填写";
    h.els.bedTime.value = "23:00";
    h.els.wakeTime.value = "06:20";
    h.els.awakeMinutes.value = "0";
    h.fixture.tags = ["生病"];
    h.els.form.dispatch("input", h.els.note);
    const draft = entryDraft(h);
    h.closeDialog(h.els.recordDialog);
    h.settingsButton.dispatch("click");
    h.els.targetBed.value = "22:30";
    h.els.targetWake.value = "06:05";
    h.els.settingsForm.dispatch("input", h.els.targetBed);
    h.saveSettings(h.submit);
    h.closeDialog(h.els.settingsDialog);
    assert.deepEqual(entryDraft(h), draft);
    assert.equal(await h.refresh(), true);
    assert.equal(h.els.recordDialog.open, false);
    assert.deepEqual(entryDraft(h), draft);
    assert.equal(h.state.settings.targetBed, "22:30");
    h.openRecordDialog();
    assert.deepEqual(entryDraft(h), draft);
    assert.equal(h.els.recordDialogTitle.textContent, editing ? "编辑这一晚" : "记下这一晚");
  }
});

test("a closed settings draft survives cloud refresh independently of pristine record defaults", async () => {
  const h = harness();
  h.settingsButton.dispatch("click");
  assert.equal(h.els.settingsDialog.open, true);
  h.els.targetBed.value = "22:30";
  h.els.targetWake.value = "06:00";
  h.els.driftThreshold.value = "45";
  h.els.settingsForm.dispatch("input", h.els.driftThreshold);
  h.closeDialog(h.els.settingsDialog);
  assert.equal(await h.refresh(), true);
  assert.equal(h.els.settingsDialog.open, false);
  assert.equal(h.els.targetBed.value, "22:30");
  assert.equal(h.els.targetWake.value, "06:00");
  assert.equal(h.els.driftThreshold.value, "45");
  assert.equal(h.formDraftState.settingsDirty, true);
  assert.equal(h.els.bedTime.value, "22:45", "untouched record defaults still hydrate from the downloaded target");
  assert.equal(h.els.wakeTime.value, "06:10");
  h.settingsButton.dispatch("click");
  assert.equal(h.els.settingsDialog.open, true);
  assert.equal(h.els.targetBed.value, "22:30");
});

test("page navigation updates its visible view and aria-current without resetting a closed draft", () => {
  const h = harness([record("old", "2026-09-18")]);
  h.openRecordDialog();
  h.els.note.value = "从记录簿回来后继续写";
  h.els.form.dispatch("input", h.els.note);
  const draft = entryDraft(h);
  h.closeDialog(h.els.recordDialog);
  const [journal, ledger] = h.pageButtons;
  ledger.dispatch("click");
  assert.equal(h.workspaceUi.page, "ledger");
  assert.equal(h.els.journalPage.hidden, true);
  assert.equal(h.els.ledgerPage.hidden, false);
  assert.equal(ledger.getAttribute("aria-current"), "page");
  assert.equal(journal.getAttribute("aria-current"), null);
  assert.equal(ledger.classList.contains("active"), true);
  journal.dispatch("click");
  assert.equal(h.workspaceUi.page, "journal");
  assert.equal(h.els.journalPage.hidden, false);
  assert.equal(h.els.ledgerPage.hidden, true);
  assert.equal(journal.getAttribute("aria-current"), "page");
  assert.equal(ledger.getAttribute("aria-current"), null);
  assert.equal(h.fixture.scrolls.at(-1).selector, "window");
  assert.deepEqual(entryDraft(h), draft);
  h.recordButton.dispatch("click");
  assert.deepEqual(entryDraft(h), draft);
});

test("saving from a real record dialog closes only after saving and leaves visible success feedback", () => {
  const h = harness();
  h.openRecordDialog();
  h.els.sleepDate.value = "2026-10-03";
  h.els.bedTimeKind.value = "bed";
  h.els.note.value = "这一晚已经保存";
  h.els.form.dispatch("input", h.els.note);
  h.els.form.dispatch("submit");
  assert.equal(h.els.recordDialog.open, false);
  assert.equal(h.formDraftState.entryDirty, false);
  assert.equal(h.els.note.value, "");
  assert.equal(h.state.entries.length, 1);
  assert.equal(h.state.entries[0].date, "2026-10-03");
  assert.equal(h.state.entries[0].note, "这一晚已经保存");
  assert.equal(h.cloudQueue.operations.filter((operation) => operation.type === "upsert").length, 1);
  assert.equal(h.els.appNotice.hidden, false);
  assert.match(h.els.appNotice.textContent, /已保存/);
  assert.equal(h.fixture.confirms.length, 0);
});

const navigationRecords = () => [
  record("jun-22", "2026-06-22"), record("jun-24", "2026-06-24"),
  record("jun-30", "2026-06-30"), record("jul-01", "2026-07-01"),
  record("jul-03", "2026-07-03"), record("aug-01", "2026-08-01"),
];

test("all arrow keys start at the focused date, cross month boundaries and skip missing observations", () => {
  const cases = [
    ["ArrowLeft", "2026-07-01", "2026-06-30"],
    ["ArrowUp", "2026-07-01", "2026-06-30"],
    ["ArrowRight", "2026-06-30", "2026-07-01"],
    ["ArrowDown", "2026-06-30", "2026-07-01"],
    ["ArrowRight", "2026-06-22", "2026-06-24"],
    ["ArrowUp", "2026-06-24", "2026-06-22"],
  ];
  for (const [key, focused, expected] of cases) {
    const h = harness(navigationRecords());
    h.selectTrendDate("2026-08-01");
    const row = h.day(focused);
    row.focus();
    const event = h.els.monthCharts.dispatch("keydown", row.querySelector(".day-date"), { key });
    assert.equal(event.defaultPrevented, true, key);
    assert.equal(h.trendUi.selectedDate, expected, key);
    assert.equal(h.trendUi.activeMonth, expected.slice(0, 7), key);
    assert.equal(h.trendUi.model.selectedItem.date, expected, key);
    h.flushAnimationFrames();
    assert.equal(h.fixture.activeElement.dataset.date, expected, `${key} restores focus after rerender`);
  }
});

test("Home and End select the focused row's month edges rather than the old selected month", () => {
  for (const [key, focused, expected] of [
    ["Home", "2026-06-24", "2026-06-22"],
    ["End", "2026-06-24", "2026-06-30"],
    ["Home", "2026-07-03", "2026-07-01"],
    ["End", "2026-07-01", "2026-07-03"],
  ]) {
    const h = harness(navigationRecords());
    h.selectTrendDate("2026-08-01");
    const event = h.els.monthCharts.dispatch("keydown", h.day(focused), { key });
    assert.equal(event.defaultPrevented, true);
    assert.equal(h.trendUi.selectedDate, expected);
    h.flushAnimationFrames();
    assert.equal(h.fixture.activeElement.dataset.date, expected);
  }
});

test("Enter and Space activate the focused night while modified arrows keep browser shortcuts intact", () => {
  for (const key of ["Enter", " "]) {
    const h = harness(navigationRecords());
    const event = h.els.monthCharts.dispatch("keydown", h.day("2026-06-24"), { key });
    assert.equal(event.defaultPrevented, true);
    assert.equal(h.trendUi.selectedDate, "2026-06-24");
    h.flushAnimationFrames();
    assert.equal(h.fixture.activeElement.dataset.date, "2026-06-24");
  }
  for (const modifier of ["metaKey", "ctrlKey", "altKey"]) {
    const h = harness(navigationRecords());
    const selected = h.trendUi.selectedDate;
    const event = h.els.monthCharts.dispatch("keydown", h.day("2026-06-24"), { key: "ArrowRight", [modifier]: true });
    assert.equal(event.defaultPrevented, false);
    assert.equal(h.trendUi.selectedDate, selected);
    assert.equal(h.fixture.animationFrames.length, 0);
  }
});

test("default selection follows available latest data until the user explicitly chooses a historical night", async () => {
  const h = harness();
  assert.equal(h.trendUi.selectedDate, "");
  h.fixture.cloudEntries = navigationRecords();
  assert.equal(await h.refresh(), true);
  assert.equal(h.trendUi.selectedDate, "2026-08-01");
  assert.equal(h.trendUi.model.selectedItem.date, "2026-08-01");
  h.selectTrendDate("2026-06-24");
  h.fixture.cloudEntries = [...navigationRecords(), record("sep-01", "2026-09-01")];
  assert.equal(await h.refresh(), true);
  assert.equal(h.trendUi.selectedDate, "2026-06-24");
  assert.equal(h.trendUi.activeMonth, "2026-06");
  assert.equal(h.trendUi.model.selectedItem.date, "2026-06-24");
});

test("manually clearing the default latest selection survives rerenders, navigation and newer cloud data", async () => {
  const h = harness(navigationRecords());
  assert.equal(h.trendUi.selectedDate, "2026-08-01");
  h.dispatchDocument("keydown", h.day("2026-08-01"), { key: "Escape" });
  assert.equal(h.trendUi.selectedDate, "");
  assert.equal(h.trendUi.model.selectedItem, null);
  h.flushAnimationFrames();
  assert.equal(h.fixture.activeElement.dataset.date, "2026-08-01");
  h.renderChart();
  h.showPage("ledger");
  h.showPage("journal");
  assert.equal(h.trendUi.selectedDate, "");
  h.fixture.cloudEntries = [...navigationRecords(), record("sep-01", "2026-09-01")];
  assert.equal(await h.refresh(), true);
  assert.equal(h.trendUi.selectedDate, "");
  assert.equal(h.buildTrendModel(h.analyzeEntries()).selectedItem, null);
});

test("the date hint follows a historical edit and the live interval clears after invalid input is fixed", () => {
  const h = harness([record("older", "2026-10-15")], "2026-10-20");
  h.editEntry(h.state.entries[0]);
  assert.doesNotMatch(h.element("#dateHint").textContent, /今天/);
  h.els.bedTime.value = "23:40";
  h.els.wakeTime.value = "07:05";
  h.els.finalWakeTime.value = "07:20";
  h.els.form.dispatch("input", h.els.finalWakeTime);
  assert.match(h.element("#entryDuration").textContent, /7小时25分钟/);
  assert.match(h.element("#wakeGap").textContent, /请确认/);
  h.els.form.dispatch("submit");
  assert.equal(h.els.entryMessage.hidden, false);
  h.els.finalWakeTime.value = "06:45";
  h.els.form.dispatch("input", h.els.finalWakeTime);
  assert.equal(h.els.entryMessage.hidden, true);
  assert.match(h.element("#wakeGap").textContent, /20 分钟/);
  h.els.finalWakeTime.value = "23:55";
  h.els.form.dispatch("input", h.els.finalWakeTime);
  assert.match(h.element("#wakeGap").textContent, /430 分钟/);
  h.els.finalWakeTime.value = "";
  h.els.form.dispatch("input", h.els.finalWakeTime);
  assert.equal(h.element("#wakeGap").textContent, "");
});

test("the ledger searches across unloaded months, intersecting scope, tag and reason", () => {
  const h = harness([
    { ...record("first", "2026-09-01"), note: "旧书" },
    record("middle", "2026-10-13", "22:55", "07:20"),
    { ...record("last", "2026-10-16", "23:00", "07:20"), tags: ["工作"] },
  ], "2026-10-16");
  assert.equal(h.els.entryList.innerHTML || "", "");
  h.showPage("ledger");
  assert.match(h.element("#entryCount").textContent, /2 \/ 3/);
  assert.doesNotMatch(h.els.entryList.innerHTML, /旧书/);
  h.els.entrySearch.value = "旧书";
  h.els.entrySearch.dispatch("input");
  assert.match(h.els.entryList.innerHTML, /旧书/);
  h.els.ledgerScope.value = "7";
  h.els.ledgerScope.dispatch("change");
  assert.match(h.els.entryList.innerHTML, /没有匹配/);
  h.els.entrySearch.value = "";
  h.els.tagFilter.value = "运动";
  h.els.reasonFilter.value = "late-wake";
  h.els.reasonFilter.dispatch("change");
  assert.match(h.els.entryList.innerHTML, /data-read-date="2026-10-13"/);
  assert.doesNotMatch(h.els.entryList.innerHTML, /2026-10-16/);
  h.els.reasonFilter.value = "late-bed";
  h.els.reasonFilter.dispatch("change");
  assert.match(h.els.entryList.innerHTML, /没有匹配/);
});

test("Escape in recent review does not clear the selected archive date", () => {
  const h = harness(navigationRecords());
  const date = h.trendUi.selectedDate;
  h.els.reviewGraph.parentElement = h.els.trendWorkspace;
  h.dispatchDocument("keydown", h.els.reviewGraph, { key: "Escape" });
  assert.equal(h.trendUi.selectedDate, date);
});
