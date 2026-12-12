import { KEY } from "./keys.mjs";

const CHECKBOX_EMPTY_ERROR = "! Select at least one skill.";
const BACK_DISABLED_ERROR = "! Back is not available on this screen.";
const CONFIRM_ERROR = "! Press y to confirm or n to cancel.";
const APPLY_CONFIRM_ERROR = "! Press y to apply or n to cancel.";
const SCROLL_SCREENS = new Set(["review", "confirm", "notice"]);
const HELP_SCREEN = Object.freeze({
  kind: "notice",
  title: "Help",
  back: false,
  footer: "up/down scroll · any other key goes back",
  lines: [
    { text: "Keys", tone: "heading" },
    "  up/down   move",
    "  space     select or clear the focused row, or apply to remaining",
    "  pgup/pgdn scroll the details",
    "  a         select all or none",
    "  enter     continue",
    "  esc       go back",
    "  d         plan detail or summary",
    "  y / n     confirm or cancel",
    "  ?         open this help",
    "  q         quit",
    "",
    { text: "Words", tone: "heading" },
    "  on disk, not tracked: this tool did not install it",
    "  take over: install over it, saving your copy first",
    "  saved copy: a backup kept until you delete it",
    "  update skipped: your edits stay, the update waits",
    "  yours, never overwritten: files this tool leaves alone",
  ],
});

function outcome(state, value) {
  return { ...state, error: null, outcome: value };
}

function error(state, message) {
  return { ...state, error: message };
}

function hasOptions(screen) {
  return screen.kind === "select" || screen.kind === "checkbox";
}

function disabledOptionError(state, option) {
  const reason = option.disabledReason ?? "This option is not available";
  return error(state, `! ${reason}${reason.endsWith(".") ? "" : "."}`);
}

function scrollLineCount(state) {
  const { screen } = state;
  if (screen.kind === "review") return (state.showDetail ? screen.detail : screen.summary).length;
  return screen.scrollLineCount ?? screen.lines.length;
}

function nextEnabledCursor(options, from, delta) {
  for (let index = from + delta; index >= 0 && index < options.length; index += delta) {
    if (!options[index].disabled) return index;
  }
  return from;
}

function move(state, delta) {
  const options = hasOptions(state.screen);
  if (!options && !SCROLL_SCREENS.has(state.screen.kind)) return state;
  if (options) return { ...state, cursor: nextEnabledCursor(state.screen.options, state.cursor, delta), error: null };
  const last = Math.max(0, scrollLineCount(state) - 1);
  const cursor = Math.min(last, Math.max(0, state.cursor + delta));
  return { ...state, cursor, error: null };
}

function toggleRepeat(state) {
  const selected = state.screen.options[state.cursor];
  if (!selected?.repeat) return state;
  return { ...state, applyToRemaining: !state.applyToRemaining, error: null };
}

function scrollPayload(state, direction) {
  if (!state.screen.scrollPayload) return state;
  const maxStart = state.screen.payloadMaxStart();
  const current = Math.min(maxStart, state.payloadCursor);
  const payloadCursor = Math.min(maxStart, Math.max(0, current + direction));
  return { ...state, payloadCursor, error: null };
}

function toggle(state) {
  if (state.screen.kind !== "checkbox") return state;
  const selected = state.screen.options[state.cursor];
  if (!selected) return state;
  if (selected.disabled) return { ...state, error: null };
  const checked = new Set(state.checked);
  if (checked.has(selected.value)) checked.delete(selected.value);
  else checked.add(selected.value);
  return {
    ...state,
    checked: state.screen.options.filter((option) => checked.has(option.value)).map((option) => option.value),
    error: null,
  };
}

function toggleAll(state) {
  if (state.screen.kind !== "checkbox") return state;
  const enabled = state.screen.options.filter((option) => !option.disabled);
  const allChecked = enabled.length > 0 && state.checked.length === enabled.length;
  const checked = allChecked ? [] : enabled.map((option) => option.value);
  return { ...state, checked, error: null };
}

function submit(state) {
  const { screen } = state;
  if (screen.kind === "checkbox") {
    if (state.checked.length === 0) return error(state, CHECKBOX_EMPTY_ERROR);
    return outcome(state, { type: "submit", value: [...state.checked] });
  }
  if (screen.kind === "select") {
    const selected = screen.options[state.cursor];
    if (!selected) return state;
    if (selected.disabled) return disabledOptionError(state, selected);
    if (selected.repeat) return toggleRepeat(state);
    const value = { type: "submit", value: selected.value };
    if (screen.repeatOffer) value.repeat = state.applyToRemaining;
    return outcome(state, value);
  }
  if (screen.kind === "review" || screen.kind === "notice") {
    return outcome(state, { type: "submit", value: "continue" });
  }
  if (screen.kind === "confirm") return error(state, screen.apply ? APPLY_CONFIRM_ERROR : CONFIRM_ERROR);
  return state;
}

export function helpOpen(state) {
  return Boolean(state.previous);
}

function reduceHelp(state, key) {
  if (key === KEY.UP) return move(state, -1);
  if (key === KEY.DOWN) return move(state, 1);
  return state.previous;
}

export function initialState(screen) {
  const options = screen.options ?? [];
  const initial = options.findIndex((option) => option.value === screen.initial && !option.disabled);
  const firstEnabled = options.findIndex((option) => !option.disabled);
  const checked = options.filter((option) => option.checked && !option.disabled).map((option) => option.value);
  return {
    screen,
    cursor: initial < 0 ? Math.max(firstEnabled, 0) : initial,
    checked,
    showDetail: false,
    applyToRemaining: Boolean(screen.initialRepeat),
    payloadCursor: 0,
    error: null,
    outcome: null,
  };
}

export function reduce(state, key) {
  if (state.outcome) return state;
  if (key === KEY.INTERRUPT) return outcome(state, { type: "interrupt" });
  if (helpOpen(state)) return reduceHelp(state, key);
  if (key === KEY.HELP) return { ...initialState(HELP_SCREEN), previous: state };
  if (key === KEY.QUIT) return outcome(state, { type: "quit" });
  if (key === KEY.BACK) {
    if (state.screen.back === false) return error(state, BACK_DISABLED_ERROR);
    return outcome(state, { type: "back" });
  }
  if (key === KEY.UP) return move(state, -1);
  if (key === KEY.DOWN) return move(state, 1);
  if (key === KEY.PAGE_UP) return scrollPayload(state, -1);
  if (key === KEY.PAGE_DOWN) return scrollPayload(state, 1);
  if (key === KEY.SPACE) {
    if (state.screen.kind === "select") return toggleRepeat(state);
    return toggle(state);
  }
  if (key === KEY.ALL) return toggleAll(state);
  if (key === KEY.ENTER) return submit(state);
  if (key === KEY.DETAIL && state.screen.kind === "review") {
    return { ...state, showDetail: !state.showDetail, cursor: 0, error: null };
  }
  if (state.screen.kind === "confirm" && key === KEY.YES) {
    return outcome(state, { type: "submit", value: true });
  }
  if (state.screen.kind === "confirm" && key === KEY.NO) {
    return outcome(state, { type: "submit", value: false });
  }
  return state;
}
