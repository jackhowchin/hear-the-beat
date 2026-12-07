/**
 * End-to-end session check in headless Chrome against a RUNNING rig server (`npm run session`).
 *
 * It starts its own Chrome for the participant tab (fake camera and microphone) and another for the operator
 * page, logs a participant in, then plays the operator: it presses Next on the real operator page whenever the
 * app says Next is possible, answers the vibration check, fills the forms on the participant tab, and prints one
 * line per step. A headless phone (the Swift app's own protocol code) can be attached with `--phone`.
 *
 *   npx tsx tools/e2e-session.ts --server http://127.0.0.1:8080 --participant 7 [options]
 *
 *   --query "fake=head"          URL flags for the participant tab (see src/app/session/flags.ts)
 *   --phone <binary>             headless phone stand-in (built by ios/Headless/run.sh), connected to the server
 *   --calibration                run the latency calibration in the setup (full length)
 *   --until <state|segment>      stop when this segment has ended ("B3") or the session is done (default: done)
 *   --abort <B3@40>              abort that block 40 s after it starts, then redo it (attempt 2)
 *   --reload-after <B3>          after that block, reload the participant tab and log in again with resume
 *   --fake-mic-file <wav>        play this file as the fake microphone
 *   --timeout-min <n>            give up after this many minutes (default 60)
 *   --screenshot-dir <dir>       for the end form and each kind of post-block form, save 1280x800 screenshots (top, then scrolled to the bottom) to <dir>
 *   --skip-extras                leave every optional end-of-session item unanswered (default: fill them in)
 *   --keep-open                  leave the browsers running at the end (default: close them)
 *
 * Only the processes this script starts are killed. Nothing here attaches to an existing Chrome.
 */
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import WebSocket from "ws";
import type { AppStatus } from "../src/shared/protocols/operator";
import { Chrome, sleep, type Page } from "./e2e/browser";

interface Args {
  server: string;
  participant: number;
  query: string;
  phone: string | null;
  calibration: boolean;
  until: string;
  abort: { segment: string; afterS: number } | null;
  reloadAfter: string | null;
  fakeMicFile: string | null;
  timeoutMin: number;
  keepOpen: boolean;
  skipExtras: boolean;
  screenshotDir: string | null;
}

function parseArgs(argv: string[]): Args {
  const get = (name: string): string | null => {
    const i = argv.indexOf(name);
    return i >= 0 ? (argv[i + 1] ?? null) : null;
  };
  const has = (name: string): boolean => argv.includes(name);
  const abort = get("--abort");
  const [seg, after] = abort ? abort.split("@") : [null, null];
  return {
    server: (get("--server") ?? "http://127.0.0.1:8080").replace(/\/$/, ""),
    participant: Number(get("--participant") ?? "7"),
    query: get("--query") ?? "",
    phone: get("--phone"),
    calibration: has("--calibration"),
    until: get("--until") ?? "done",
    abort: seg ? { segment: seg, afterS: Number(after ?? "30") } : null,
    reloadAfter: get("--reload-after"),
    fakeMicFile: get("--fake-mic-file"),
    timeoutMin: Number(get("--timeout-min") ?? "60"),
    keepOpen: has("--keep-open"),
    skipExtras: has("--skip-extras"),
    screenshotDir: get("--screenshot-dir"),
  };
}

const args = parseArgs(process.argv.slice(2));
const t00 = Date.now();
const stamp = (): string => `${((Date.now() - t00) / 1000).toFixed(0).padStart(5)}s`;
const say = (s: string): void => console.log(`${stamp()}  ${s}`);

/** Optional end-of-session items (src/shared/forms.ts): skipped with --skip-extras, otherwise answered. */
const EXTRA_KEYS = ['rating_vibration_felt', 'rating_belt_comfort', 'rating_click_volume', 'age_band', 'handedness', 'music_training', 'gaming_frequency', 'vision', 'comment'];

const fillFormScript = (skipExtras: boolean): string => `(() => {
  const o = document.getElementById('overlay');
  if (!o || o.dataset.screen !== 'form') return 'no form';
  const extras = ${JSON.stringify(EXTRA_KEYS)};
  for (const fs of o.querySelectorAll('.item[data-item]')) {
    const k = fs.dataset.item;
    if (extras.includes(k) && ${JSON.stringify(skipExtras)}) continue;
    if (k === 'preferred_modality') fs.querySelector('input[type=radio]').click();
    else if (k === 'preference_reason') { const t = fs.querySelector('textarea'); t.value = 'end to end check'; t.dispatchEvent(new Event('input', { bubbles: true })); }
    else if (k === 'comment') { const t = fs.querySelector('textarea'); t.value = 'e2e comment, with a comma'; t.dispatchEvent(new Event('input', { bubbles: true })); }
    else if (fs.querySelector('input[type=radio]')) { const rs = fs.querySelectorAll('input[type=radio]'); rs[Math.min(1, rs.length - 1)].click(); }
    else {
      const r = fs.querySelector('input[type=range]');
      if (r) {
        const min = Number(r.min), max = Number(r.max), step = Number(r.step) || 1;
        r.value = String(min + Math.round((max - min) / 2 / step) * step);
        r.dispatchEvent(new Event('input', { bubbles: true }));
      } else { const b = fs.querySelectorAll('.scale button'); b[Math.floor(b.length / 2)].click(); }
    }
  }
  const s = o.querySelector('button.primary');
  if (!s || s.disabled) return 'submit disabled';
  s.click();
  return 'submitted';
})()`;
const FILL_FORM = fillFormScript(args.skipExtras);

async function main(): Promise<number> {
  const url = new URL(args.server);
  const wsUrl = `ws://${url.host}/ws`;
  const procs: ChildProcess[] = [];
  const chromes: Chrome[] = [];
  let exit = 0;

  /* ---- operator view of the app: a spectator on the hub, for the JSON status ---- */
  let status: AppStatus | null = null;
  let statusAt = 0;
  const spectator = new WebSocket(wsUrl);
  await new Promise<void>((res, rej) => {
    spectator.once("open", () => res());
    spectator.once("error", rej);
  });
  spectator.send(JSON.stringify({ type: "operator_hello", protocol_version: 2 }));
  spectator.on("message", (raw) => {
    const m = JSON.parse(String(raw)) as { type: string; app?: AppStatus | null };
    if (m.type === "operator_status") {
      status = m.app ?? null;
      statusAt = Date.now();
    }
  });

  try {
    // On macOS the audio service sandbox cannot read the file, so the feature is switched off for this throwaway browser.
    const micArgs = args.fakeMicFile ? [`--use-file-for-fake-audio-capture=${args.fakeMicFile}`, "--disable-features=AudioServiceSandbox"] : [];
    const participantChrome = await Chrome.launch({ fakeDevices: true, args: micArgs });
    const operatorChrome = await Chrome.launch({});
    chromes.push(participantChrome, operatorChrome);
    say(`participant browser: ${await participantChrome.version()} (fake camera and microphone)`);

    const operator: Page = await operatorChrome.open(`${args.server}/operator.html`);
    await operator.waitFor("!!document.getElementById('btn-next')", 20_000, "the operator page");
    say("operator page open");

    if (args.phone) {
      const p = spawn(args.phone, [url.hostname, url.port || "80", String(args.timeoutMin * 60 + 60)], { stdio: ["ignore", "pipe", "inherit"] });
      p.stdout.on("data", (d: Buffer) => {
        const t = d.toString();
        if (/start\(atTime:\) call|STATE connected=true welcomed=true armed=true/.test(t)) for (const l of t.split("\n").filter((x) => /start\(atTime|armed=true/.test(x))) say(`phone: ${l.slice(0, 120)}`);
      });
      procs.push(p);
      say("headless phone started");
    }

    let participant: Page = await participantChrome.open(`${args.server}/?${args.query}`);
    const login = async (resume: boolean): Promise<void> => {
      await participant.waitFor("!!document.getElementById('participant-id')", 30_000, "the login screen");
      const id = `P${String(args.participant).padStart(2, "0")}`;
      await participant.eval(`(() => {
        document.getElementById('participant-id').value = ${JSON.stringify(id)};
        document.getElementById('include-cal').checked = ${args.calibration && !resume};
        document.getElementById('resume').checked = ${resume};
        document.getElementById('login-submit').click();
      })()`);
      await participant.waitFor("document.getElementById('overlay').dataset.screen !== 'login'", 30_000, "login to finish");
      say(`logged in as ${id}${resume ? " (resume)" : ""}`);
    };
    await login(false);

    /* ---- the autopilot ---- */
    const press = async (id: string): Promise<void> => {
      await operator.eval(`document.getElementById(${JSON.stringify(id)}).click()`);
    };
    const line = (name: string): { state: string; detail: string } | undefined => status?.links.find((l) => l.name === name) as { state: string; detail: string } | undefined;
    const deadline = Date.now() + args.timeoutMin * 60_000;
    let lastKey = "";
    let lastPress = 0;
    let heapMax = 0;
    let lastHeapAt = 0;
    let abortedOnce = false;
    let runningSince: { seg: string; at: number } | null = null;
    const completed = new Set<string>();
    let reloaded = false;
    const shotKeys = new Set<string>();
    const consoleSeen = { participant: 0 };

    while (Date.now() < deadline) {
      await sleep(400);
      const s = status as AppStatus | null;
      if (!s || Date.now() - statusAt > 5000) continue;
      const seg = s.block.segment ?? "-";
      const key = `${s.phase}|${seg}#${s.block.attempt}|${s.block.state}|${s.preflight_pending?.preflight_id ?? ""}|${s.notice ?? ""}`;
      if ((s.block.attempt ?? 0) > 4) {
        say(`STUCK: ${seg} is on attempt ${s.block.attempt}; giving up`);
        exit = 1;
        break;
      }
      if (key !== lastKey) {
        say(`${s.phase.padEnd(12)} ${seg}#${s.block.attempt ?? "-"} ${s.block.state}${s.notice ? `  NOTICE: ${s.notice}` : ""}`);
        lastKey = key;
      }
      if (s.block.state === "running" || s.block.state === "countdown") {
        if (!runningSince || runningSince.seg !== `${seg}#${s.block.attempt}`) runningSince = { seg: `${seg}#${s.block.attempt}`, at: Date.now() };
        if (Date.now() - lastHeapAt > 15_000) {
          lastHeapAt = Date.now();
          const heap = await participant.eval<number>("performance.memory ? performance.memory.usedJSHeapSize : 0").catch(() => 0);
          heapMax = Math.max(heapMax, heap);
        }
        if (args.abort && !abortedOnce && seg === args.abort.segment && (Date.now() - runningSince.at) / 1000 > args.abort.afterS) {
          abortedOnce = true;
          say(`operator: abort ${seg} (two taps)`);
          await press("btn-abort");
          await sleep(300);
          await press("btn-abort");
        }
        continue;
      }
      runningSince = null;
      if (s.block.state === "ended" && s.block.segment) {
        completed.add(s.block.segment);
        if (args.until === s.block.segment) {
          say(`reached ${args.until}`);
          break;
        }
      }
      if (s.phase === "done") {
        say("session done");
        break;
      }
      // The participant answers a form.
      const screen = await participant.eval<string>("document.getElementById('overlay').dataset.screen").catch(() => "");
      if (screen === "form") {
        // One pair of screenshots (top, scrolled to the bottom) per distinct form: the end form, and each post-block form
        // by its number of items (game alone 6, clap alone 10, combined 13).
        const items = await participant.eval<string>("[...document.querySelectorAll('.item[data-item]')].map((e) => e.dataset.item).join(',')").catch(() => "");
        if (args.screenshotDir && items !== "" && !shotKeys.has(items)) {
          shotKeys.add(items);
          const name = items.includes("preferred_modality") ? "questionnaire-end" : `questionnaire-block-${items.split(",").length}-items`;
          await participant.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
          const shot = async (n: number): Promise<void> => {
            const r = await participant.send<{ data: string }>("Page.captureScreenshot", { format: "png" });
            fs.mkdirSync(args.screenshotDir!, { recursive: true });
            fs.writeFileSync(path.join(args.screenshotDir!, `${name}-${n}.png`), Buffer.from(r.data, "base64"));
            say(`screenshot ${name}-${n}.png`);
          };
          await participant.eval("document.getElementById('overlay').scrollTo(0, 0)");
          await sleep(300);
          await shot(1);
          // Where a "Following the beat" section starts (post-block forms with beat items), so its heading and note are on record.
          if (await participant.eval<boolean>("!!document.querySelector('#overlay .section-note')")) {
            await participant.eval("document.querySelector('#overlay .form-section').scrollIntoView({ block: 'start' })");
            await sleep(300);
            await shot(3);
          }
          await participant.eval("document.getElementById('overlay').scrollTo(0, 100000)");
          await sleep(300);
          await shot(2);
          await participant.eval("document.getElementById('overlay').scrollTo(0, 0)");
        }
        const r = await participant.eval<string>(FILL_FORM);
        if (r !== "submitted") say(`form: ${r}`);
        await sleep(600);
        continue;
      }
      if (args.reloadAfter && !reloaded && completed.has(args.reloadAfter) && (s.block.state === "idle" || s.block.state === "ready")) {
        reloaded = true;
        say(`reloading the participant tab after ${args.reloadAfter}, then resuming`);
        await participant.eval("location.reload()").catch(() => undefined);
        await sleep(2500);
        await login(true);
        continue;
      }
      if (s.preflight_pending) {
        await press("btn-felt-yes");
        await sleep(500);
        continue;
      }
      const next = line("next");
      if (next && next.state === "ok" && Date.now() - lastPress > 1500) {
        lastPress = Date.now();
        say(`operator: next (${next.detail})`);
        await press("btn-next");
      } else if (next && next.state === "fail" && Date.now() - lastPress > 6000) {
        lastPress = Date.now();
        say(`BLOCKED: ${next.detail}`);
        if (/head: neutral not calibrated|head calibration/.test(next.detail) === false && s.phase === "setup") {
          /* a real link problem: leave it visible and keep waiting */
        }
      }
      for (const c of participant.console.slice(consoleSeen.participant)) {
        if (c.level === "error" || c.level === "exception" || c.level === "log-error") say(`participant console ${c.level}: ${c.text.slice(0, 200)}`);
      }
      consoleSeen.participant = participant.console.length;
    }
    if (Date.now() >= deadline) {
      say("TIMED OUT");
      exit = 1;
    }
    say(`participant JS heap peak ${(heapMax / 1048576).toFixed(1)} MB`);
    const finalStatus = status as AppStatus | null;
    if (finalStatus) for (const l of finalStatus.links) say(`link ${l.name}: ${l.state}: ${l.detail}`);
    for (const c of participant.console) if (c.level === "error" || c.level === "exception") say(`participant console ${c.level}: ${c.text.slice(0, 200)}`);
    if (args.keepOpen) {
      say("leaving browsers open (--keep-open)");
      return exit;
    }
  } catch (e) {
    console.error(e);
    exit = 1;
  } finally {
    spectator.close();
    if (!args.keepOpen) {
      for (const p of procs) p.kill("SIGTERM");
      for (const c of chromes) await c.close();
    }
  }
  return exit;
}

main().then((code) => process.exit(code));
