/**
 * The counterbalancing planner (decision D9). Pure: the same input gives the same plan. Odd participant numbers
 * start with sound, even with vibration (`derivedOrderGroup`), and an explicit override is validated, kept in
 * the plan and echoed as a note, so a replacement for an excluded participant inheriting a group is on record.
 */
import { DEFAULT_CONFIG, type Config } from "../../shared/config";
import { blocksForOrderGroup, practiceForOrderGroup, type OrderGroup } from "../../shared/blocks";
import {
  derivedOrderGroup,
  participantIdFor,
  type CounterbalancingPlanner,
  type OverrideLogEntry,
  type PlanInput,
  type PlanOverrideRequest,
  type SessionPlan,
} from "../../shared/plan";

const ORDER_GROUPS: readonly OrderGroup[] = ["aud_first", "hap_first"];

export class PlanError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PlanError";
  }
}

function checkOverride(o: PlanOverrideRequest): void {
  if (!Number.isInteger(o.inherits_from_participant_no) || o.inherits_from_participant_no < 1) {
    throw new PlanError("an override needs the number of the participant it replaces");
  }
  if (!ORDER_GROUPS.includes(o.order_group)) throw new PlanError(`unknown order group: ${String(o.order_group)}`);
  if (typeof o.reason !== "string" || o.reason.trim().length === 0) {
    throw new PlanError("an override needs a written reason, so the log explains itself");
  }
}

/** Build the plan for one participant. Throws `PlanError` for a bad override and `RangeError` for a bad number. */
export function planSession(input: PlanInput, cfg: Config = DEFAULT_CONFIG): SessionPlan {
  const participant_id = participantIdFor(input.participant_no, cfg);
  const derived = derivedOrderGroup(input.participant_no);
  let override: OverrideLogEntry | null = null;
  if (input.override) {
    checkOverride(input.override);
    override = {
      ...input.override,
      reason: input.override.reason.trim(),
      participant_no: input.participant_no,
      participant_id,
      derived_group: derived,
    };
  }
  const order_group = override ? override.order_group : derived;
  return {
    participant_no: input.participant_no,
    participant_id,
    order_group,
    group_source: override ? "override" : "derived",
    override,
    practice: practiceForOrderGroup(order_group),
    blocks: blocksForOrderGroup(order_group, cfg.questionnaire.afterEveryBlock),
    seeds: { practice: cfg.game.practiceSeed, main: cfg.game.mainSeed },
  };
}

/** The `CounterbalancingPlanner` of the shared contract, bound to a config. */
export function createPlanner(cfg: Config = DEFAULT_CONFIG): CounterbalancingPlanner {
  return {
    derivedGroup: (n) => derivedOrderGroup(n),
    plan: (input) => planSession(input, cfg),
  };
}

/** Group sizes over participants 1..n by the rule alone. Used by the balance test and the setup screen. */
export function groupCounts(n: number): Record<OrderGroup, number> {
  const counts: Record<OrderGroup, number> = { aud_first: 0, hap_first: 0 };
  for (let i = 1; i <= n; i++) counts[derivedOrderGroup(i)] += 1;
  return counts;
}

/** The text of the `operator_note` event that echoes an override into the event log. */
export function overrideNoteText(o: OverrideLogEntry): string {
  return `group override for ${o.participant_id}: ${o.order_group} (rule would give ${o.derived_group}), inherits from P${String(o.inherits_from_participant_no).padStart(2, "0")}. Reason: ${o.reason}`;
}
