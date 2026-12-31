export const ECG_HEIGHT = 24;
export const ECG_BASE_Y = 17;
export const ECG_LEFT_INSET = 2;
export const ECG_PEN_INSET_RIGHT = 5;
export const ECG_SPEED_PX_PER_SEC = 80;
export const ECG_DEFAULT_WIDTH = 480;

export type EcgTaskKind = "thinking" | "explore" | "command" | "edit" | "subagent";
export type EcgStepVerb =
  | "think"
  | "read"
  | "search"
  | "edit"
  | "run"
  | "web"
  | "mcp"
  | "subagent"
  | "tool";
export type EcgStepStatus = "done" | "active" | "failed";
export type EcgBeatKind = "sinus" | "premature" | "pvc" | "escape";
export type EcgRhythmMode = "fast-thinking" | "lull" | "tool" | "parallel" | "idle";

export interface EcgActivity {
  readonly isLive: boolean;
  readonly failed: boolean;
  readonly taskKind: EcgTaskKind;
  readonly thoughtLength: number;
  readonly activeToolCount: number;
  readonly toolCount: number;
  readonly completedToolCount: number;
  readonly failedToolCount: number;
}

export interface EcgSample {
  readonly t: number;
  /** Upward deflection in px relative to baseline; screen y = ECG_BASE_Y - v. */
  readonly v: number;
}

export interface EcgActivityEntryLike {
  readonly id: string;
  readonly itemType?: string | undefined;
  readonly toolSurface?: string | undefined;
  readonly toolLifecycleStatus?: string | undefined;
  readonly command?: string | undefined;
  readonly changedFiles?: ReadonlyArray<string> | undefined;
  readonly structuredPayload?: object | undefined;
}

interface EcgStepLike {
  readonly verb: EcgStepVerb;
  readonly status: EcgStepStatus;
}

function isSubagentNotification(payload: object | undefined): boolean {
  if (!payload || !("type" in payload) || payload.type !== "notification") return false;
  if (!("source" in payload) || !payload.source || typeof payload.source !== "object") {
    return false;
  }
  if (!("kind" in payload.source)) return false;
  return payload.source.kind === "subagent" || payload.source.kind === "delegated_task";
}

function inferEcgStepVerb(entry: EcgActivityEntryLike): EcgStepVerb {
  if (entry.itemType === "subagent" || isSubagentNotification(entry.structuredPayload)) {
    return "subagent";
  }
  if (entry.itemType === "reasoning") {
    return "think";
  }
  if (
    entry.itemType === "file_change" ||
    entry.toolSurface === "edit" ||
    (entry.changedFiles?.length ?? 0) > 0
  ) {
    return "edit";
  }
  if (
    entry.itemType === "command_execution" ||
    entry.toolSurface === "command" ||
    Boolean(entry.command?.trim())
  ) {
    return "run";
  }
  if (
    entry.itemType === "web_search" ||
    entry.toolSurface === "web" ||
    entry.toolSurface === "browser"
  ) {
    return "web";
  }
  if (entry.toolSurface === "search") {
    return "search";
  }
  if (entry.toolSurface === "read") {
    return "read";
  }
  if (entry.itemType === "mcp_tool_call" || entry.itemType === "dynamic_tool") {
    return "mcp";
  }
  return "tool";
}

export function defaultEcgActivity(state: "thinking" | "done" | "failed"): EcgActivity {
  return {
    isLive: state === "thinking",
    failed: state === "failed",
    taskKind: "thinking",
    thoughtLength: 0,
    activeToolCount: 0,
    toolCount: 0,
    completedToolCount: 0,
    failedToolCount: 0,
  };
}

export function sumEcgThoughtLength(
  entries: ReadonlyArray<EcgActivityEntryLike & { readonly detail?: string | undefined }>,
  fallbackLength = 0,
): number {
  let total = 0;
  for (const entry of entries) {
    if (inferEcgStepVerb(entry) === "think") total += entry.detail?.length ?? 0;
  }
  return total > 0 ? total : fallbackLength;
}

export function buildEcgActivity(input: {
  readonly steps: ReadonlyArray<EcgStepLike>;
  readonly isLive: boolean;
  readonly failed: boolean;
  readonly taskKind: EcgTaskKind;
  readonly thoughtLength: number;
}): EcgActivity {
  let activeToolCount = 0;
  let toolCount = 0;
  let completedToolCount = 0;
  let failedToolCount = 0;
  for (const step of input.steps) {
    if (step.verb === "think") continue;
    toolCount += 1;
    if (step.status === "active") activeToolCount += 1;
    else if (step.status === "done") completedToolCount += 1;
    else if (step.status === "failed") failedToolCount += 1;
  }
  return {
    isLive: input.isLive,
    failed: input.failed,
    taskKind: input.taskKind,
    thoughtLength: input.thoughtLength,
    activeToolCount: input.isLive ? activeToolCount : 0,
    toolCount,
    completedToolCount,
    failedToolCount,
  };
}

export function buildEcgActivityFromEntries<
  T extends EcgActivityEntryLike & { readonly detail?: string | undefined },
>(
  entries: ReadonlyArray<T>,
  options: {
    readonly isLive: boolean;
    readonly failed?: boolean | undefined;
    readonly isFailed?: ((entry: T) => boolean) | undefined;
  },
): EcgActivity {
  const activeVerbs: EcgStepVerb[] = [];
  let toolCount = 0;
  let activeToolCount = 0;
  let completedToolCount = 0;
  let failedToolCount = 0;
  for (const entry of entries) {
    const verb = inferEcgStepVerb(entry);
    const running = options.isLive && entry.toolLifecycleStatus === "inProgress";
    if (verb !== "think" && running) activeVerbs.push(verb);
    if (verb === "think") continue;
    toolCount += 1;
    if (options.isFailed?.(entry) || entry.toolLifecycleStatus === "failed") {
      failedToolCount += 1;
    } else if (running) {
      activeToolCount += 1;
    } else {
      completedToolCount += 1;
    }
  }
  let taskKind: EcgTaskKind = "thinking";
  if (activeVerbs.some((verb) => verb === "subagent")) taskKind = "subagent";
  else if (activeVerbs.some((verb) => verb === "edit")) taskKind = "edit";
  else if (activeVerbs.some((verb) => verb === "run")) taskKind = "command";
  else if (activeVerbs.some((verb) => verb !== "think")) taskKind = "explore";
  return {
    isLive: options.isLive,
    failed: Boolean(options.failed),
    taskKind,
    thoughtLength: sumEcgThoughtLength(entries),
    activeToolCount: options.isLive ? activeToolCount : 0,
    toolCount,
    completedToolCount,
    failedToolCount,
  };
}

export function hashEcgSeed(seedKey: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < seedKey.length; i += 1) {
    hash ^= seedKey.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

export function createSeededRandom(seed: number): () => number {
  let state = seed >>> 0 || 0x9e3779b9;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussianMs(ms: number, centerMs: number, sigmaMs: number): number {
  const z = (ms - centerMs) / sigmaMs;
  return Math.exp(-0.5 * z * z);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

interface BeatShape {
  readonly kind: EcgBeatKind;
  readonly rHeight: number;
  readonly pAmp: number;
  readonly qDepth: number;
  readonly sDepth: number;
  readonly tAmp: number;
  readonly pMs: number;
  readonly qMs: number;
  readonly rMs: number;
  readonly sMs: number;
  readonly tMs: number;
  readonly pSigma: number;
  readonly qSigma: number;
  readonly rSigma: number;
  readonly sSigma: number;
  readonly tSigma: number;
  readonly minCycleMs: number;
  readonly landmarksMs: ReadonlyArray<number>;
}

const LULL_THRESHOLD_MS = 1800;
const THROUGHPUT_WINDOW_SEC = 3;

interface ResolvedTargets {
  readonly mode: EcgRhythmMode;
  readonly bpm: number;
  readonly rBase: number;
  readonly tremor: number;
  readonly hrv: number;
  readonly prematureProb: number;
  readonly alternans: number;
}

const STATIC_IDLE_ACTIVITY: EcgActivity = {
  isLive: false,
  failed: false,
  taskKind: "thinking",
  thoughtLength: 0,
  activeToolCount: 0,
  toolCount: 0,
  completedToolCount: 0,
  failedToolCount: 0,
};

export class ThinkingEcgEngine {
  readonly random: () => number;
  simTime = 0;
  cycleStartSimTime = 0;
  cycleDurationMs = 760;
  rateBpm = 88;
  currentV = 0;
  penOffsetPx = 0;
  viewportWidth = ECG_DEFAULT_WIDTH;
  beatCount = 0;
  pvcCount = 0;

  private activity: EcgActivity;
  private currentBeat: BeatShape;
  private plannedNextKind: EcgBeatKind = "sinus";
  private lastThoughtLength: number;
  private lastTaskKind: EcgTaskKind;
  private lastCompletedToolCount: number;
  private lastFailedToolCount: number;
  private lastToolCount: number;
  private thoughtEventTimes: number[] = [];
  private thoughtEventChars: number[] = [];
  private throughputCps = 60;
  private msSinceToken = 120;
  private tremor = 0.04;
  private vagalDipSec = 0;
  private sympatheticKick = 0;
  private joltSec = 0;
  private pendingPvc = 0;
  private readonly tremorPhases: readonly [number, number, number];

  constructor(options?: { seed?: number; random?: () => number; activity?: EcgActivity }) {
    this.random = options?.random ?? createSeededRandom(options?.seed ?? 1);
    this.activity = options?.activity ?? STATIC_IDLE_ACTIVITY;
    this.lastThoughtLength = this.activity.thoughtLength;
    this.lastTaskKind = this.activity.taskKind;
    this.lastCompletedToolCount = this.activity.completedToolCount;
    this.lastFailedToolCount = this.activity.failedToolCount;
    this.lastToolCount = this.activity.toolCount;
    this.tremorPhases = [this.random() * 6.28, this.random() * 6.28, this.random() * 6.28];
    this.currentBeat = this.makeBeat("sinus", this.targets());
    this.plannedNextKind = this.pickNextKind();
  }

  setViewportWidth(widthPx: number): void {
    this.viewportWidth = Math.max(48, widthPx);
    this.penOffsetPx = Math.min(this.penOffsetPx, this.penTravelTargetPx());
  }

  penTravelTargetPx(): number {
    return Math.max(0, this.viewportWidth - ECG_LEFT_INSET - ECG_PEN_INSET_RIGHT);
  }

  penX(): number {
    return ECG_LEFT_INSET + this.penOffsetPx;
  }

  updateActivity(next: EcgActivity): void {
    const prev = this.activity;
    if (next.thoughtLength !== this.lastThoughtLength) {
      if (next.thoughtLength > this.lastThoughtLength) {
        this.thoughtEventTimes.push(this.simTime);
        this.thoughtEventChars.push(next.thoughtLength - this.lastThoughtLength);
      }
      this.lastThoughtLength = next.thoughtLength;
      this.msSinceToken = 0;
    }
    if (next.isLive && prev.isLive) {
      if (next.failedToolCount > this.lastFailedToolCount) {
        const added = Math.min(3, next.failedToolCount - this.lastFailedToolCount);
        this.pendingPvc += added;
        this.sympatheticKick += 14;
      }
      if (next.completedToolCount > this.lastCompletedToolCount) {
        this.vagalDipSec = Math.max(this.vagalDipSec, 1.05);
      }
      if (next.toolCount > this.lastToolCount) {
        this.sympatheticKick += 8;
      }
      if (next.taskKind !== this.lastTaskKind) {
        this.sympatheticKick += 5;
        this.joltSec = 1.2;
      }
    }
    this.lastCompletedToolCount = next.completedToolCount;
    this.lastFailedToolCount = next.failedToolCount;
    this.lastToolCount = next.toolCount;
    this.lastTaskKind = next.taskKind;
    this.activity = next;
  }

  targets(): ResolvedTargets {
    const a = this.activity;
    if (!a.isLive) {
      return {
        mode: "idle",
        bpm: a.failed ? 90 : a.toolCount > 0 ? 92 : 82,
        rBase: a.failed ? 8.4 : 7.4,
        tremor: 0.03,
        hrv: 0.045,
        prematureProb: a.failed ? 0.05 : 0.015,
        alternans: 0,
      };
    }
    if (a.activeToolCount >= 2 || a.taskKind === "subagent") {
      return {
        mode: "parallel",
        bpm: 126 + Math.min(a.activeToolCount, 5) * 4,
        rBase: 8.2 + Math.min(a.activeToolCount, 4) * 0.2,
        tremor: 0.14,
        hrv: 0.055,
        prematureProb: 0.11,
        alternans: 0.07,
      };
    }
    const toolChurn =
      a.activeToolCount === 1 ||
      ((a.taskKind === "command" || a.taskKind === "edit" || a.taskKind === "explore") &&
        this.msSinceToken < 900);
    if (toolChurn) {
      return {
        mode: "tool",
        bpm: 110 + Math.min(a.toolCount, 8) * 2.2,
        rBase: 8.2 + Math.min(a.toolCount, 6) * 0.18,
        tremor: 0.1,
        hrv: 0.045,
        prematureProb: 0.035,
        alternans: 0,
      };
    }
    if (this.msSinceToken >= LULL_THRESHOLD_MS) {
      const lullSec = this.msSinceToken / 1000;
      const depth = clamp((lullSec - LULL_THRESHOLD_MS / 1000) / 3, 0, 1);
      return {
        mode: "lull",
        bpm: 64 - depth * 20,
        rBase: 5.6 - depth * 1.0,
        tremor: 0.025,
        hrv: 0.075,
        prematureProb: 0,
        alternans: 0,
      };
    }
    const flow = clamp(this.throughputCps / 70, 0, 1);
    return {
      mode: "fast-thinking",
      bpm: 78 + flow * 32,
      rBase: 6.6 + flow * 2.4,
      tremor: 0.03,
      hrv: 0.04,
      prematureProb: 0.012,
      alternans: 0,
    };
  }

  advance(dtSec: number, out: EcgSample[]): void {
    if (!(dtSec > 0)) return;
    const endTime = this.simTime + dtSec;
    let guard = 0;
    while (this.simTime < endTime - 1e-9 && guard < 2000) {
      guard += 1;
      let elapsedMs = (this.simTime - this.cycleStartSimTime) * 1000;

      const tEndCurrent = this.currentBeat.tMs + 2.7 * this.currentBeat.tSigma;
      if (
        this.pendingPvc > 0 &&
        elapsedMs >= tEndCurrent &&
        this.cycleDurationMs - elapsedMs > 125 &&
        this.plannedNextKind !== "pvc"
      ) {
        this.pendingPvc -= 1;
        this.plannedNextKind = "pvc";
        this.cycleDurationMs = Math.max(
          elapsedMs + 95,
          Math.min(this.cycleDurationMs, (60000 / this.rateBpm) * 0.86),
        );
      }

      if (elapsedMs >= this.cycleDurationMs - 1e-6) {
        const tb = this.cycleStartSimTime + this.cycleDurationMs / 1000;
        this.pushSample(out, tb, this.wander(tb));
        this.finishBeat();
        const nextKind = this.plannedNextKind;
        this.cycleStartSimTime = tb;
        this.startBeat(nextKind);
        this.simTime = tb;
        continue;
      }

      const inFineWindow =
        this.currentBeat.kind === "pvc"
          ? elapsedMs >= 64 && elapsedMs <= 232
          : elapsedMs >= 18 && elapsedMs <= 178;
      const maxStepMs = inFineWindow ? 1.8 : 14;
      const stepMs = Math.min(
        maxStepMs,
        this.cycleDurationMs - elapsedMs,
        (endTime - this.simTime) * 1000,
      );
      const dt = stepMs / 1000;
      const t1 = this.simTime + dt;
      this.updateDynamics(dt);

      const nextMs = elapsedMs + stepMs;
      this.emitLandmarks(out, elapsedMs, nextMs);
      this.pushSample(out, t1, this.sampleAtMs(t1, nextMs));
      this.simTime = t1;
      elapsedMs = nextMs;
    }
    this.penOffsetPx = Math.min(
      this.penTravelTargetPx(),
      this.penOffsetPx + dtSec * ECG_SPEED_PX_PER_SEC,
    );
    const elapsedMsNow = Math.max(0, (this.simTime - this.cycleStartSimTime) * 1000);
    this.currentV = this.sampleAtMs(this.simTime, elapsedMsNow);
  }

  currentSample(): EcgSample {
    return { t: this.simTime, v: this.currentV };
  }

  private updateDynamics(h: number): void {
    this.msSinceToken += h * 1000;
    const cutoff = this.simTime - THROUGHPUT_WINDOW_SEC;
    while (this.thoughtEventTimes.length > 0 && this.thoughtEventTimes[0]! < cutoff) {
      this.thoughtEventTimes.shift();
      this.thoughtEventChars.shift();
    }
    let windowChars = 0;
    for (let i = 0; i < this.thoughtEventChars.length; i += 1) {
      windowChars += this.thoughtEventChars[i]!;
    }
    this.throughputCps = windowChars / THROUGHPUT_WINDOW_SEC;

    this.vagalDipSec = Math.max(0, this.vagalDipSec - h);
    this.joltSec = Math.max(0, this.joltSec - h);
    this.sympatheticKick *= Math.exp(-h / 2.2);

    const targets = this.targets();
    let targetBpm = targets.bpm + this.sympatheticKick;
    if (this.vagalDipSec > 0) {
      targetBpm *= 1 - 0.16 * (this.vagalDipSec / 1.05);
    }
    this.rateBpm += (targetBpm - this.rateBpm) * (1 - Math.exp(-h / 0.8));
    this.tremor += (targets.tremor - this.tremor) * (1 - Math.exp(-h / 0.5));
  }

  private pickNextKind(): EcgBeatKind {
    if (this.pendingPvc > 0) {
      this.pendingPvc -= 1;
      return "pvc";
    }
    const targets = this.targets();
    const roll = this.random();
    if (targets.mode === "lull") {
      const lullSec = this.msSinceToken / 1000;
      if (lullSec > 4.5 && roll < 0.14) return "escape";
    }
    if (roll < targets.prematureProb) return "premature";
    return "sinus";
  }

  private finishBeat(): void {
    this.beatCount += 1;
  }

  private startBeat(kind: EcgBeatKind): void {
    if (kind === "pvc") this.pvcCount += 1;
    const targets = this.targets();
    const jitter = (amp: number) => 1 + (this.random() * 2 - 1) * amp;
    const stretch = Math.max(0.85, jitter(targets.hrv) * (this.joltSec > 0 ? jitter(0.04) : 1));
    this.currentBeat = this.makeBeat(kind, targets);

    const baseRrMs = 60000 / this.rateBpm;
    let cycleMs = baseRrMs * stretch;
    if (kind === "pvc") cycleMs = baseRrMs * 1.16 * jitter(0.02);
    else if (kind === "premature") cycleMs = baseRrMs * 1.06 * jitter(0.03);
    if (
      targets.mode === "lull" &&
      kind === "sinus" &&
      this.msSinceToken > 4200 &&
      this.random() < 0.12
    ) {
      cycleMs *= 1.45;
    }

    const nextKind = this.pickNextKind();
    this.plannedNextKind = nextKind;
    if (nextKind === "pvc") cycleMs = Math.min(cycleMs, baseRrMs * 0.86);
    else if (nextKind === "premature") cycleMs = Math.min(cycleMs, baseRrMs * 0.82);
    else if (nextKind === "escape") cycleMs = Math.max(cycleMs, baseRrMs * 1.38);

    this.cycleDurationMs = Math.max(this.currentBeat.minCycleMs, cycleMs);
  }

  private makeBeat(kind: EcgBeatKind, targets: ResolvedTargets): BeatShape {
    const jitter = (amp: number) => 1 + (this.random() * 2 - 1) * amp;
    const rrMs = 60000 / targets.bpm;
    const qtMs = clamp(335 * Math.sqrt(rrMs / 1000), 235, 380);
    const tSigma = clamp(33 * Math.sqrt(rrMs / 1000), 23, 39);

    if (kind === "pvc") {
      return {
        kind,
        rHeight: clamp(targets.rBase * 0.95 + 0.3, 6.8, 9.4),
        pAmp: 0,
        qDepth: 1.4,
        sDepth: 5.6,
        tAmp: -2.4,
        pMs: 42,
        qMs: 98,
        rMs: 136,
        sMs: 186,
        tMs: 336,
        pSigma: 17,
        qSigma: 12,
        rSigma: 23,
        sSigma: 24,
        tSigma: 45,
        minCycleMs: 560,
        landmarksMs: [98, 136, 186, 336],
      };
    }
    if (kind === "escape") {
      return {
        kind,
        rHeight: clamp(targets.rBase * 0.95, 4.6, 6.4),
        pAmp: 0,
        qDepth: 0.6,
        sDepth: 2.3,
        tAmp: 1.9,
        pMs: 42,
        qMs: 104,
        rMs: 122,
        sMs: 143,
        tMs: 288,
        pSigma: 17,
        qSigma: 5.2,
        rSigma: 10.2,
        sSigma: 8,
        tSigma: 34,
        minCycleMs: 288 + 3.1 * 34 + 34,
        landmarksMs: [104, 122, 143, 288],
      };
    }
    if (kind === "premature") {
      const tMs = Math.max(186, 126 + (qtMs - 12) * 0.6);
      return {
        kind,
        rHeight: clamp(targets.rBase * jitter(0.03) * 1.03, 4.8, 10.2),
        pAmp: 0.7,
        qDepth: 0.9,
        sDepth: 2.2,
        tAmp: clamp((2.3 + (targets.rBase - 7) * 0.16) * 1.15, 1.8, 3.2),
        pMs: 48,
        qMs: 108,
        rMs: 126,
        sMs: 145,
        tMs,
        pSigma: 13,
        qSigma: 5.2,
        rSigma: 9.0,
        sSigma: 7.5,
        tSigma,
        minCycleMs: tMs + 3.1 * tSigma + 34,
        landmarksMs: [48, 108, 126, 145, tMs],
      };
    }

    const alternansScale =
      targets.alternans > 0
        ? this.beatCount % 2 === 0
          ? 1 + targets.alternans
          : 1 - targets.alternans
        : 1;
    const respMod = 1 + 0.04 * Math.sin(2 * Math.PI * 0.26 * this.simTime);
    const r = clamp(targets.rBase * jitter(0.04) * respMod * alternansScale, 4.4, 10.6);
    const tBoost = this.vagalDipSec > 0 ? 1.2 : 1;
    const tMs = clamp(126 + qtMs * 0.6, 200, 560);
    return {
      kind,
      rHeight: r,
      pAmp: clamp(1.3 * (0.8 + r * 0.03) * jitter(0.06), 1.05, 1.75),
      qDepth: 0.95,
      sDepth: clamp(2.0 + (r - 6) * 0.12, 1.8, 2.7),
      tAmp: clamp((2.3 + (r - 7) * 0.16) * tBoost * jitter(0.05), 1.7, 3.3),
      pMs: 42,
      qMs: 108,
      rMs: 126,
      sMs: 145,
      tMs,
      pSigma: 17,
      qSigma: 5.2,
      rSigma: 9.2,
      sSigma: 7.5,
      tSigma,
      minCycleMs: tMs + 3.1 * tSigma + 34,
      landmarksMs: [42, 108, 126, 145, tMs],
    };
  }

  private waveformAtMs(ms: number, beat: BeatShape): number {
    return (
      beat.pAmp * gaussianMs(ms, beat.pMs, beat.pSigma) -
      beat.qDepth * gaussianMs(ms, beat.qMs, beat.qSigma) +
      beat.rHeight * gaussianMs(ms, beat.rMs, beat.rSigma) -
      beat.sDepth * gaussianMs(ms, beat.sMs, beat.sSigma) +
      beat.tAmp * gaussianMs(ms, beat.tMs, beat.tSigma)
    );
  }

  private wander(t: number): number {
    return 0.16 * Math.sin(2 * Math.PI * 0.24 * t) + 0.07 * Math.sin(2 * Math.PI * 0.53 * t + 1.3);
  }

  private tremorAt(t: number): number {
    const [p1, p2, p3] = this.tremorPhases;
    return (
      this.tremor *
      (0.5 * Math.sin(2 * Math.PI * 3.1 * t + p1) +
        0.32 * Math.sin(2 * Math.PI * 4.7 * t + p2) +
        0.2 * Math.sin(2 * Math.PI * 6.3 * t + p3))
    );
  }

  private sampleAtMs(t: number, ms: number): number {
    const base = this.waveformAtMs(ms, this.currentBeat) + this.wander(t) + this.tremorAt(t);
    return clamp(base, -5.4, 11.2);
  }

  private emitLandmarks(out: EcgSample[], ms0: number, ms1: number): void {
    if (ms1 <= ms0) return;
    for (const L of this.currentBeat.landmarksMs) {
      if (ms0 < L && L <= ms1) {
        const t = this.cycleStartSimTime + L / 1000;
        this.pushSample(out, t, this.sampleAtMs(t, L));
      }
    }
  }

  private pushSample(out: EcgSample[], t: number, v: number): void {
    const last = out[out.length - 1];
    if (last && t <= last.t + 1e-9) return;
    out.push({ t, v });
  }
}

export interface PrimedEcgTrace {
  readonly engine: ThinkingEcgEngine;
  readonly samples: EcgSample[];
  readonly simTime: number;
  readonly currentV: number;
}

type ScriptSegmentKind = "stream" | "lull" | "tool" | "parallel";

interface ScriptSegment {
  readonly kind: ScriptSegmentKind;
  readonly fraction: number;
  readonly cps: number;
  readonly failAtEnd?: boolean;
}

/**
 * Primes an engine over a seeded segment timeline shaped by the row's stats.
 * Live rows start with an empty pen at the left edge and draw left-to-right until the strip is full;
 * history rows pre-run a full span so their static trace covers the whole strip immediately.
 */
export function createPrimedEcgTrace(
  seedKey: string,
  activity: EcgActivity,
  options?: { widthPx?: number; liveGrowth?: boolean },
): PrimedEcgTrace {
  const widthPx = options?.widthPx ?? ECG_DEFAULT_WIDTH;
  const scriptRng = createSeededRandom(hashEcgSeed(`${seedKey}:segments`));
  const engine = new ThinkingEcgEngine({
    random: createSeededRandom(hashEcgSeed(seedKey)),
    activity: { ...activity, isLive: true },
  });
  engine.setViewportWidth(widthPx);

  if (options?.liveGrowth) {
    engine.penOffsetPx = 0;
    const v0 = engine.currentV || 0;
    return {
      engine,
      samples: [{ t: 0, v: v0 }],
      simTime: 0,
      currentV: v0,
    };
  }

  const travelPx = engine.penTravelTargetPx();
  const windowSec = travelPx / ECG_SPEED_PX_PER_SEC;
  const warmupSec = windowSec + 0.6;

  let segments: ScriptSegment[];
  if (activity.failed || activity.failedToolCount > 0) {
    segments = [
      { kind: "stream", fraction: 0.24, cps: 55 },
      { kind: "tool", fraction: 0.2, cps: 12 },
      { kind: "tool", fraction: 0.16, cps: 12, failAtEnd: true },
      { kind: "stream", fraction: 0.4, cps: 52 },
    ];
  } else if (activity.toolCount >= 3) {
    segments = [
      { kind: "tool", fraction: 0.24, cps: 12 },
      { kind: "parallel", fraction: 0.26, cps: 8 },
      { kind: "lull", fraction: 0.24, cps: 0 },
      { kind: "stream", fraction: 0.26, cps: 62 + scriptRng() * 20 },
    ];
  } else if (activity.toolCount > 0 || activity.taskKind !== "thinking") {
    segments = [
      { kind: "stream", fraction: 0.26, cps: 60 },
      { kind: "tool", fraction: 0.28, cps: 12 },
      { kind: "lull", fraction: 0.24, cps: 0 },
      { kind: "stream", fraction: 0.22, cps: 64 + scriptRng() * 20 },
    ];
  } else {
    segments = [
      { kind: "stream", fraction: 0.34, cps: 60 + scriptRng() * 25 },
      { kind: "lull", fraction: 0.28, cps: 0 },
      { kind: "stream", fraction: 0.38, cps: 62 + scriptRng() * 22 },
    ];
  }

  engine.simTime = -warmupSec;
  engine.cycleStartSimTime = -warmupSec;

  const scratch: EcgSample[] = [];
  const samples: EcgSample[] = [];
  let thoughtCursor = Math.max(120, activity.thoughtLength || 420);
  let failedCursor = activity.failedToolCount;
  let completedCursor = activity.completedToolCount;
  let segIndex = 0;
  let segElapsed = 0;
  let segFailureFired = false;
  const baseToolCount = activity.toolCount;

  while (engine.simTime < -1e-9) {
    const seg = segments[Math.min(segIndex, segments.length - 1)]!;
    const segDuration = seg.fraction * warmupSec;
    const dt = Math.min(0.04, -engine.simTime, segDuration - segElapsed);
    const stepDt = Math.max(1e-4, dt);

    segElapsed += stepDt;
    if (seg.kind === "stream") {
      thoughtCursor += seg.cps * (0.8 + 0.4 * Math.sin(segElapsed * 2.1)) * stepDt;
    }

    const isToolish = seg.kind === "tool" || seg.kind === "parallel";
    const activeTools = isToolish
      ? seg.kind === "parallel"
        ? Math.max(2, Math.min(4, activity.activeToolCount || 3))
        : 1
      : 0;
    const taskKind: EcgTaskKind =
      seg.kind === "parallel" ? "subagent" : isToolish ? "command" : "thinking";
    const segmentToolCount = baseToolCount + segIndex;

    if (seg.failAtEnd && !segFailureFired && segElapsed >= segDuration * 0.88) {
      segFailureFired = true;
      failedCursor += 1;
    }

    engine.updateActivity({
      ...activity,
      isLive: true,
      activeToolCount: activeTools,
      taskKind,
      thoughtLength: Math.floor(thoughtCursor),
      toolCount: segmentToolCount,
      completedToolCount: completedCursor,
      failedToolCount: failedCursor,
    });

    scratch.length = 0;
    engine.advance(stepDt, scratch);
    for (const s of scratch) {
      if (s.t >= -windowSec && s.t <= 0) samples.push(s);
    }

    if (segElapsed >= segDuration - 1e-9) {
      if (isToolish) completedCursor += 1;
      segIndex += 1;
      segElapsed = 0;
      segFailureFired = false;
    }
  }

  engine.simTime = 0;
  engine.penOffsetPx = engine.penTravelTargetPx();
  engine.currentV = samples.length > 0 ? samples[samples.length - 1]!.v : 0;

  return {
    engine,
    samples,
    simTime: 0,
    currentV: engine.currentV,
  };
}

export interface ThinkingEcgSession {
  readonly engine: ThinkingEcgEngine;
  readonly samples: EcgSample[];
}

const LIVE_ECG_PREROLL_SEC = 1.4;
const MAX_THINKING_ECG_SESSIONS = 8;
const thinkingEcgSessions = new Map<string, ThinkingEcgSession>();

/**
 * Returns the live engine for a thread-scoped key, creating it on first use and reusing it across
 * remounts, row-type swaps (thinking <-> tool <-> approval), and layout-width changes. `samples` is
 * mutated in place by all consumers so every mount reads one continuous left-to-right trace.
 */
export function acquireThinkingEcgSession(
  sessionKey: string,
  seedKey: string,
  activity: EcgActivity,
  widthPx?: number,
): ThinkingEcgSession {
  const existing = thinkingEcgSessions.get(sessionKey);
  if (existing) {
    thinkingEcgSessions.delete(sessionKey);
    thinkingEcgSessions.set(sessionKey, existing);
    if (widthPx !== undefined) existing.engine.setViewportWidth(widthPx);
    return existing;
  }

  const engine = new ThinkingEcgEngine({
    random: createSeededRandom(hashEcgSeed(seedKey)),
    activity: { ...activity, isLive: true },
  });
  engine.setViewportWidth(widthPx ?? ECG_DEFAULT_WIDTH);
  engine.penOffsetPx = 0;
  engine.simTime = 0;
  engine.cycleStartSimTime = 0;
  engine.updateActivity({ ...activity, isLive: true });

  const samples: EcgSample[] = [{ t: 0, v: engine.currentV || 0 }];
  const scratch: EcgSample[] = [];
  let simulated = 0;
  while (simulated < LIVE_ECG_PREROLL_SEC - 1e-9) {
    const dt = Math.min(1 / 60, LIVE_ECG_PREROLL_SEC - simulated);
    scratch.length = 0;
    engine.advance(dt, scratch);
    for (let i = 0; i < scratch.length; i += 1) samples.push(scratch[i]!);
    simulated += dt;
  }

  const session: ThinkingEcgSession = { engine, samples };
  thinkingEcgSessions.set(sessionKey, session);
  while (thinkingEcgSessions.size > MAX_THINKING_ECG_SESSIONS) {
    const oldestKey = thinkingEcgSessions.keys().next().value;
    if (oldestKey === undefined) break;
    thinkingEcgSessions.delete(oldestKey);
  }
  return session;
}

export function trimThinkingEcgSamples(samples: EcgSample[], engine: ThinkingEcgEngine): void {
  const minT = engine.simTime - engine.penOffsetPx / ECG_SPEED_PX_PER_SEC - 0.12;
  let cut = 0;
  while (cut < samples.length - 1 && samples[cut + 1]!.t < minT) cut += 1;
  if (cut > 60) samples.splice(0, cut);
}

export function buildEcgPathD(
  samples: ReadonlyArray<EcgSample>,
  simTime: number,
  penX: number,
): string {
  const minX = ECG_LEFT_INSET;
  const minT = simTime - (penX - minX) / ECG_SPEED_PX_PER_SEC - 0.002;
  let startIndex = 0;
  while (startIndex < samples.length - 1 && samples[startIndex + 1]!.t < minT) {
    startIndex += 1;
  }
  let d = "";
  for (let i = startIndex; i < samples.length; i += 1) {
    const s = samples[i]!;
    const x = penX - (simTime - s.t) * ECG_SPEED_PX_PER_SEC;
    if (x < minX - 0.6) continue;
    const y = ECG_BASE_Y - s.v;
    d += d === "" ? `M${x.toFixed(2)} ${y.toFixed(2)}` : `L${x.toFixed(2)} ${y.toFixed(2)}`;
  }
  return d;
}
