/** Builds `session.json` (the `SessionRecord` of src/shared/plan.ts) from what the shell knows at that moment. */
import type { Config } from "../../shared/config";
import type { SessionPlan, SessionRecord } from "../../shared/plan";
import type { AudioInfo } from "../../shared/ports";

/** What the page knows about its own environment. Injected, so tests and the dry run need no browser. */
export interface SessionEnv {
  userAgent: string;
  gitHash: string | null;
  laptop: string | null;
  pageLoadIso: string;
}

export function chromeVersionOf(userAgent: string): string | null {
  const m = /Chrome\/([0-9.]+)/.exec(userAgent);
  return m ? m[1]! : null;
}

export function buildSessionRecord(args: {
  plan: SessionPlan;
  cfg: Config;
  env: SessionEnv;
  startedIso: string;
  audio: AudioInfo | null;
  phone: { model: string | null; os: string | null };
}): SessionRecord {
  const { plan, cfg, env, audio, phone } = args;
  return {
    participant_id: plan.participant_id,
    participant_no: plan.participant_no,
    order_group: plan.order_group,
    group_source: plan.group_source,
    override: plan.override,
    config: cfg,
    seeds: plan.seeds,
    git_hash: env.gitHash,
    chrome_version: chromeVersionOf(env.userAgent),
    node_version: null,
    hardware: {
      mic: audio?.mic_label ?? null,
      headphones: audio?.device_label ?? null,
      phone_model: phone.model,
      phone_os: phone.os,
      laptop: env.laptop,
    },
    audio_sample_rate: audio?.sample_rate ?? null,
    started_iso: args.startedIso,
  };
}
