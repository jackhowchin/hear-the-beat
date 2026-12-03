/**
 * In-memory stand-in for the hub, for tests: one tab transport and one `FakePhone`, with a configurable delay
 * per direction on a virtual clock. Frames cross as JSON text, like on the wire, and keep their order (a
 * WebSocket is ordered, so a short jitter draw never overtakes an earlier frame). Not used by real code.
 */
import type { FakePhone } from "../../fakes/fake-phone";
import type { HapticClientMsg, HapticServerMsg } from "../../shared/protocols/haptic";
import type { ClockPort, Unsubscribe } from "../../shared/ports";
import type { HapticTransport } from "./transport";

export interface MemoryRelayOptions {
  clock: ClockPort;
  /** Tab to phone delay in ms, drawn per frame. */
  forwardMs?: () => number;
  /** Phone to tab delay in ms, drawn per frame. */
  backwardMs?: () => number;
  /** Return true to silently drop a phone-to-tab frame of this type (tests a lost `pattern_ready`). */
  dropFromPhone?: (type: string) => boolean;
}

export class MemoryRelay {
  readonly tab: HapticTransport;
  /** Every frame the tab sent, as parsed objects, in order. */
  readonly sentByTab: HapticServerMsg[] = [];
  private open = true;
  private readonly frames = new Set<(f: unknown) => void>();
  private readonly closes = new Set<() => void>();
  private readonly opens = new Set<() => void>();
  private lastToTab = 0;
  private lastToPhone = 0;
  private phone: FakePhone | null = null;

  constructor(private readonly opts: MemoryRelayOptions) {
    const self = this;
    this.tab = {
      send(frame: HapticServerMsg): void {
        if (!self.open) return;
        self.sentByTab.push(frame);
        const text = JSON.stringify(frame);
        const at = Math.max(self.lastToPhone, self.opts.clock.nowMs() + (self.opts.forwardMs?.() ?? 0));
        self.lastToPhone = at;
        self.opts.clock.setTimeout(() => self.phone?.receive(text), at - self.opts.clock.nowMs());
      },
      onFrame(l): Unsubscribe {
        self.frames.add(l);
        return () => self.frames.delete(l);
      },
      onOpen(l): Unsubscribe {
        self.opens.add(l);
        return () => self.opens.delete(l);
      },
      onClose(l): Unsubscribe {
        self.closes.add(l);
        return () => self.closes.delete(l);
      },
      isOpen: () => self.open,
      close: () => self.closeHub(),
    };
  }

  attachPhone(phone: FakePhone): void {
    this.phone = phone;
    phone.onSend((m: HapticClientMsg) => this.toTab(JSON.stringify(m), m.type));
  }

  /** Put an arbitrary phone-side frame on the wire (a malformed or off-version client). */
  injectFromPhone(msg: { type: string; [k: string]: unknown }): void {
    this.toTab(JSON.stringify(msg), msg.type);
  }

  private toTab(text: string, type: string): void {
    if (!this.open || this.opts.dropFromPhone?.(type)) return;
    const at = Math.max(this.lastToTab, this.opts.clock.nowMs() + (this.opts.backwardMs?.() ?? 0));
    this.lastToTab = at;
    this.opts.clock.setTimeout(() => {
      for (const l of this.frames) l(text);
    }, at - this.opts.clock.nowMs());
  }

  /** What the real hub does when the phone's socket opens or closes. */
  phoneLink(connected: boolean): void {
    this.toTab(JSON.stringify({ type: "phone_link", connected }), "phone_link");
  }

  /** The tab's own link to the hub drops. */
  closeHub(): void {
    if (!this.open) return;
    this.open = false;
    for (const l of this.closes) l();
  }
}
