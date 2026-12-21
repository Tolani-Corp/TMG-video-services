import { targetPresets } from "./image-runtime";
import type { StudioRequest } from "./studio-contract";

const styles = {
  song: [
    "Performance intercut with symbolic details",
    "performer and environment",
    "playback reference and continuity log",
  ],
  branding: [
    "Product reveal with a clean end frame",
    "brand detail and product",
    "approved marks and title-safe layout",
  ],
  education: [
    "Demonstration with explanatory inserts",
    "instructor and worked example",
    "readable labels and caption track",
  ],
  podcast: [
    "Conversational coverage with reaction cuts",
    "host and guest",
    "isolated microphones and synchronized cameras",
  ],
} as const;
type Plan = Extract<StudioRequest["options"], { action: "plan" }>;
type Creative = StudioRequest["creative"];
export function visualDirection(c: Creative) {
  const palette = /night|midnight|dark|dusk|moon/i.test(c.theme)
    ? "Indigo, slate and warm amber"
    : /sun|warm|summer|bright/i.test(c.theme)
      ? "Gold, cream and coral"
      : "Teal, ivory and charcoal";
  return {
    concept: c.title + " — " + c.theme,
    style: styles[c.format][0],
    palette,
  };
}
export function storyboard(c: Creative, durationMs: number) {
  const beat = 60000 / c.tempo;
  const n = c.arrangement.length;
  const cut = (i: number) => {
    if (!i) return 0;
    if (i === n) return durationMs;
    const raw = (i * durationMs) / n;
    return Math.round(
      durationMs / n >= beat * 2 ? Math.round(raw / beat) * beat : raw,
    );
  };
  return c.arrangement.map((section, i) => ({
    section,
    startMs: cut(i),
    endMs: cut(i + 1),
    visual: [
      i === 0 ? "Establish" : i === n - 1 ? "Resolve" : "Develop",
      styles[c.format][1],
      "for",
      section,
    ].join(" "),
  }));
}
type Board = ReturnType<typeof storyboard>;
export function production(c: Creative, board: Board) {
  return board.map(({ startMs, endMs }, i) => ({
    startMs,
    endMs,
    shot:
      i === 0
        ? "Wide establishing shot"
        : i === board.length - 1
          ? "Closing hold"
          : i % 2
            ? "Detail insert"
            : "Medium tracking shot",
    requirements: styles[c.format][2],
  }));
}
export function synchronize(plan: Plan, board: Board, tempo: number) {
  let last = 0;
  return plan.cues.map(({ startMs, endMs, kind }) => {
    if (startMs < last || endMs <= startMs || endMs > plan.durationMs)
      throw Error("invalid_timeline");
    last = endMs;
    const beat = Math.round((startMs * tempo) / 60000);
    return {
      startMs,
      endMs,
      kind,
      scene: 1 + board.findIndex((s) => startMs < s.endMs),
      beat,
      offsetMs: startMs - Math.round((beat * 60000) / tempo),
    };
  });
}
function keywords(text: string) {
  return (text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []).filter(
    (w) =>
      ![
        "and",
        "the",
        "that",
        "with",
        "for",
        "are",
        "this",
        "from",
        "you",
        "have",
        "your",
        "what",
        "how",
        "about",
      ].includes(w),
  );
}
export function podcast(plan: Plan) {
  const groups: Plan["cues"][] = [];
  const ranked = [];
  for (const c of plan.cues.filter((x) => x.kind !== "lyric")) {
    const words = keywords(c.text);
    const g = groups.at(-1);
    if (
      !g ||
      c.startMs - g.at(-1)!.endMs >= 2500 ||
      c.startMs - g[0]!.startMs >= 60000 ||
      (c.startMs - g[0]!.startMs >= 12000 &&
        !words.some((w) => keywords(g.at(-1)!.text).includes(w)))
    )
      groups.push([c]);
    else g.push(c);
    ranked.push({
      score: new Set(words).size + (/[?!]/.test(c.text) ? 3 : 0),
      startMs: c.startMs,
      endMs: c.endMs,
      topic: c.text,
    });
  }
  const chapters = groups.map((g) => {
    const counts = new Map<string, number>();
    for (const word of g.flatMap((x) => keywords(x.text)))
      counts.set(word, 1 + (counts.get(word) ?? 0));
    return {
      startMs: g[0]!.startMs,
      endMs: g.at(-1)!.endMs,
      topic:
        [...counts]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 4)
          .map((x) => x[0])
          .join(" · ")
          .slice(0, 400) || g[0]!.text,
    };
  });
  return {
    chapters,
    highlights: ranked
      .sort((a, b) => b.score - a.score)
      .slice(0, 3)
      .map(({ score, ...highlight }) => highlight),
  };
}
export function artwork(plan: Plan) {
  return targetPresets(plan.targets).map(
    ({ presetId, width, height, logoInsetRatio }) => ({
      presetId,
      width,
      height,
      logoInsetPx: Math.max(
        24,
        Math.round(Math.min(width, height) * logoInsetRatio),
      ),
    }),
  );
}
export function planStudio(c: Creative, plan: Plan) {
  const board = storyboard(c, plan.durationMs);
  return {
    direction: visualDirection(c),
    storyboard: board,
    production: production(c, board),
    sync: synchronize(plan, board, c.tempo),
    podcast: podcast(plan),
    artwork: artwork(plan),
  };
}
