/** FAKE. An in-memory logger sink: assigns seq like the real one, acknowledges at once, keeps everything for asserts. */
import { createEventBuilder, serializeEvent, type EventBuilder, type EventDraft, type LogEvent } from "../shared/events";
import { makeRunId, type RunId } from "../shared/ids";
import type { DocPut, HeadRollRow, PcmGap, SegmentSeen } from "../shared/protocols/logger";
import { isContiguous, type PcmChunk } from "../shared/protocols/pcm";
import type { LinkStatus, LoggerPort, LoggerStats } from "../shared/ports";
import type { Attempt, SegmentId } from "../shared/ids";

export class FakeLoggerSink implements LoggerPort {
  readonly events: LogEvent[] = [];
  readonly rolls: HeadRollRow[] = [];
  readonly docs: DocPut[] = [];
  readonly chunks: PcmChunk[] = [];
  readonly run: RunId;
  private builder: EventBuilder;
  opened: { participant_id: string; stamp: string; resume: boolean } | null = null;

  constructor(run: RunId = makeRunId(1)) {
    this.run = run;
    this.builder = createEventBuilder(run);
  }

  async open(args: { participant_id: string; stamp: string; resume: boolean }): Promise<{ session_folder: string; segments_seen: readonly SegmentSeen[] }> {
    this.opened = args;
    return { session_folder: `${args.participant_id}_${args.stamp}`, segments_seen: [] };
  }

  log(draft: EventDraft): LogEvent {
    const e = this.builder.build(draft);
    this.events.push(e);
    return e;
  }

  logRoll(row: HeadRollRow): void {
    this.rolls.push(row);
  }

  async putDoc(doc: DocPut): Promise<void> {
    this.docs.push(doc);
  }

  sendChunk(chunk: PcmChunk): void {
    this.chunks.push(chunk);
  }

  async endPcm(args: { segment: SegmentId; attempt: Attempt; chunk_count: number; total_frames: number }): Promise<{ ok: boolean; gaps: PcmGap[] }> {
    const mine = this.chunks.filter((c) => c.header.segment === args.segment && c.header.attempt === args.attempt);
    const gaps: PcmGap[] = [];
    for (let i = 1; i < mine.length; i++) {
      const prev = mine[i - 1]!.header;
      const next = mine[i]!.header;
      if (!isContiguous(prev, next)) {
        gaps.push({
          expected_chunk_index: prev.chunk_index + 1,
          got_chunk_index: next.chunk_index,
          expected_first_frame: prev.first_frame + prev.frame_count,
          got_first_frame: next.first_frame,
        });
      }
    }
    return { ok: gaps.length === 0 && mine.length === args.chunk_count, gaps };
  }

  async flush(): Promise<void> {}

  stats(): LoggerStats {
    return { pending_events: 0, pending_chunks: 0, acked_through_seq: this.builder.nextSeq - 1, connected: true };
  }

  /** The events as the NDJSON file would contain them. */
  ndjson(): string {
    return this.events.map(serializeEvent).join("\n") + (this.events.length ? "\n" : "");
  }

  status(): LinkStatus {
    return { name: "logger", state: "ok", detail: "FAKE in-memory sink" };
  }

  dispose(): void {}
}
