import { colorEnabled, createPalette, MIN_COLUMNS, MIN_ROWS } from "./color.mjs";
import { decodeChunk, KEY } from "./keys.mjs";
import { helpOpen, initialState, reduce } from "./reducer.mjs";
import { renderFrame, renderOutput } from "./render.mjs";

export const INPUT_SETTLE_MS = 30;
export const ACTIVITY_FRAME_MS = 100;

const ACTIVITY_FRAMES = ["|", "/", "-", "\\"];
const ACTIVITY_STOP_KEYS = new Set([KEY.BACK, KEY.QUIT, KEY.INTERRUPT]);

const ALTERNATE_SCREEN_ENTER = "\x1b[?1049h";
const ALTERNATE_SCREEN_LEAVE = "\x1b[?1049l";
const CURSOR_HOME = "\x1b[H";
const CURSOR_HIDE = "\x1b[?25l";
const CURSOR_SHOW = "\x1b[?25h";
const CLEAR_SCREEN = "\x1b[2J";
const INTERRUPT = Object.freeze({ type: "interrupt" });
const INTERRUPT_SIGNALS = ["SIGTERM", "SIGHUP"];

function write(stream, text) {
  return new Promise((resolve, reject) => {
    try {
      stream.write(text, (error) => {
        if (error) reject(error);
        else resolve();
      });
    } catch (error) {
      reject(error);
    }
  });
}

function discardBufferedInput(stdin) {
  while (stdin.readableLength > 0) stdin.read();
}

export function createTerminal({ stdin, stdout, env, signal, onInterrupt }) {
  const colored = colorEnabled({ env, stream: stdout });
  const palette = createPalette(colored);
  let closed = false;
  let activePrompt = null;
  let activeActivity = null;
  let currentHeader = null;
  let pendingSummary = [];
  let deferredLines = [];
  let deferredSummary = [];

  function onSignal() {
    onInterrupt?.();
    close();
  }

  function close() {
    if (closed) return;
    closed = true;
    activePrompt?.cancel();
    activeActivity?.cancel();
    try {
      stdin.setRawMode(false);
    } finally {
      try {
        stdout.write(`${ALTERNATE_SCREEN_LEAVE}${CURSOR_SHOW}`);
      } finally {
        stdin.pause();
        process.removeListener("exit", close);
        for (const signalName of INTERRUPT_SIGNALS) process.removeListener(signalName, onSignal);
      }
    }
  }

  function takeDeferredLines() {
    const lines = deferredLines;
    deferredLines = [];
    return lines;
  }

  async function print(lines, header) {
    if (closed) throw new Error("Terminal is closed.");
    if (header) currentHeader = header;
    const output = renderOutput({
      header: currentHeader,
      lines: [...takeDeferredLines(), ...lines],
      columns: stdout.columns ?? MIN_COLUMNS,
      rows: stdout.rows ?? MIN_ROWS,
      palette,
    });
    pendingSummary = [...lines];
    await write(stdout, `${CURSOR_HOME}${CLEAR_SCREEN}${output.join("\n")}`);
  }

  async function activity({ lines, hint, header, work }) {
    if (closed) throw new Error("Terminal is closed.");
    if (header) currentHeader = header;
    const activityHeader = currentHeader;
    const activityLines = [...takeDeferredLines(), ...lines, { text: hint, tone: "dim" }];
    let frameIndex = 0;
    let stopped = false;
    let timer = null;
    let inFlight = Promise.resolve();
    let framesDrawn = 0;

    function frameLines() {
      if (!colored) return activityLines;
      const [first, ...rest] = activityLines;
      return [{ ...first, text: `${ACTIVITY_FRAMES[frameIndex]} ${first.text}` }, ...rest];
    }

    function draw() {
      const reposition = framesDrawn === 0 ? `${CURSOR_HOME}${CLEAR_SCREEN}` : CURSOR_HOME;
      framesDrawn += 1;
      const output = renderOutput({
        header: activityHeader,
        lines: frameLines(),
        columns: stdout.columns ?? MIN_COLUMNS,
        rows: stdout.rows ?? MIN_ROWS,
        palette,
      });
      return write(stdout, `${reposition}${output.join("\n")}`);
    }

    function scheduleNextFrame() {
      if (stopped) return;
      timer = setTimeout(() => {
        if (stopped) return;
        frameIndex = (frameIndex + 1) % ACTIVITY_FRAMES.length;
        inFlight = draw().then(scheduleNextFrame, () => {
          stop();
          onInterrupt?.();
        });
      }, ACTIVITY_FRAME_MS);
    }

    function onActivityData(chunk) {
      if (ACTIVITY_STOP_KEYS.has(decodeChunk(chunk))) onInterrupt?.();
    }

    function stop() {
      stopped = true;
      clearTimeout(timer);
      return inFlight;
    }

    pendingSummary = [...lines];
    activeActivity = { cancel: stop };
    stdin.on("data", onActivityData);
    try {
      await draw();
      if (colored) scheduleNextFrame();
      return await work();
    } finally {
      await stop();
      activeActivity = null;
      stdin.removeListener("data", onActivityData);
    }
  }

  function deferOutput(lines) {
    deferredLines.push(...lines);
    deferredSummary.push(...lines);
  }

  function summary() {
    return [...pendingSummary, ...deferredSummary];
  }

  function getDeferredSummary() {
    return [...deferredSummary];
  }

  function resetSummary() {
    pendingSummary = [];
    deferredSummary = [];
  }

  function setHeader(header) {
    currentHeader = header;
  }

  function prompt(screen, header) {
    if (closed) return Promise.reject(new Error("Terminal is closed."));
    if (activePrompt) return Promise.reject(new Error("A terminal prompt is already active."));
    if (signal?.aborted) return Promise.resolve({ ...INTERRUPT });
    currentHeader = header;
    pendingSummary = [];
    const promptDeferredLines = takeDeferredLines();
    const promptScreen = screen.payloadMaxStart
      ? { ...screen, payloadMaxStart: () => screen.payloadMaxStart(promptDeferredLines) }
      : screen;

    return new Promise((resolve, reject) => {
      let state = initialState(promptScreen);
      let accepting = false;
      let finished = false;
      let settleTimer = null;

      function cleanup() {
        if (settleTimer) clearTimeout(settleTimer);
        stdin.removeListener("data", onData);
        signal?.removeEventListener("abort", onAbort);
        activePrompt = null;
      }

      function finish(value) {
        if (finished) return;
        finished = true;
        cleanup();
        resolve(value);
      }

      function fail(error) {
        if (finished) return;
        finished = true;
        cleanup();
        reject(error);
      }

      function onAbort() {
        finish({ ...INTERRUPT });
      }

      async function draw() {
        const lines = renderFrame({
          header,
          state,
          deferredLines: promptDeferredLines,
          columns: stdout.columns ?? MIN_COLUMNS,
          rows: stdout.rows ?? MIN_ROWS,
          palette,
        });
        const frame = `${CURSOR_HOME}${CLEAR_SCREEN}${lines.join("\n")}`;
        await write(stdout, frame);
        if (finished) return;
        settleTimer = setTimeout(() => {
          if (finished) return;
          discardBufferedInput(stdin);
          accepting = true;
        }, INPUT_SETTLE_MS);
      }

      function onData(chunk) {
        if (finished || !accepting) return;
        const key = decodeChunk(chunk) ?? (helpOpen(state) ? KEY.HELP : null);
        if (!key) return;
        accepting = false;
        state = reduce(state, key);
        if (state.outcome) {
          finish(state.outcome);
          return;
        }
        void draw().catch(fail);
      }

      activePrompt = { cancel: onAbort };
      stdin.on("data", onData);
      signal?.addEventListener("abort", onAbort, { once: true });
      void draw().catch(fail);
    });
  }

  try {
    stdin.setRawMode(true);
    stdin.resume();
    stdout.write(ALTERNATE_SCREEN_ENTER);
    stdout.write(`${CURSOR_HOME}${CLEAR_SCREEN}`);
    stdout.write(CURSOR_HIDE);
    process.once("exit", close);
    for (const signalName of INTERRUPT_SIGNALS) process.once(signalName, onSignal);
  } catch (error) {
    close();
    throw error;
  }

  function isClosed() {
    return closed;
  }

  return { prompt, print, activity, isClosed, deferOutput, summary, deferredSummary: getDeferredSummary, resetSummary, setHeader, close };
}
