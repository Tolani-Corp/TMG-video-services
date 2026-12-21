import { z } from "zod";

export const studioVersion = "tmg.studio.v1";
export const studioPath = "/internal/studio/v1";
export const studioPresets = [
  "tiktok.cover.v1",
  "youtube.thumbnail.v1",
  "instagram.square.v1",
  "web.hero.v1",
] as const;
export const skillNames = {
  direction: "Visual Creative Director",
  artwork: "Artwork Engineer",
  storyboard: "Storyboard Intelligence Agent",
  production: "Video Production Planner",
  sync: "Multimedia Synchronization Agent",
  podcast: "Podcast Intelligence Agent",
  qa: "Visual QA Agent",
  provenance: "Media Provenance Agent",
  distribution: "Distribution Preparation Agent",
  search: "Media Search Agent",
} as const;
const short = z.string().trim().min(1).max(400);
const time = z.number().int().min(0).max(14400000);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const id = z.string().regex(/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,127}$/);
const preset = z.enum(studioPresets);
const cue = z.strictObject({
  startMs: time,
  endMs: time,
  text: short,
  kind: z.enum(["lyric", "narration", "speech"]),
});
const base = { projectId: z.string().uuid(), draftDigest: digest };
export const studioOptions = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("plan"),
    durationMs: time.min(3000),
    cues: z.array(cue).max(120),
    targets: z
      .array(preset)
      .min(1)
      .max(4)
      .refine((a) => new Set(a).size === a.length),
  }),
  z.strictObject({
    action: z.literal("render"),
    approvedRequestId: z.string().uuid(),
    confirmRender: z.literal(true),
  }),
  z.strictObject({
    action: z.literal("review"),
    approvedRequestId: z.string().uuid(),
  }),
  z.strictObject({
    action: z.literal("search"),
    queryVector: z
      .array(z.number().finite())
      .length(512)
      .refine((v) => v.some((x) => x !== 0)),
  }),
]);
export const studioRequest = z.strictObject({
  version: z.literal(studioVersion),
  ...base,
  options: studioOptions,
  creative: z.strictObject({
    title: z.string().trim().min(1).max(120),
    theme: z.string().trim().min(1).max(1000),
    format: z.enum(["song", "podcast", "branding", "education"]),
    tempo: z.number().int().min(55).max(160),
    arrangement: z.array(short).min(1).max(12),
  }),
});
export type StudioRequest = z.infer<typeof studioRequest>;
const meta = {
  version: z.literal(studioVersion),
  ...base,
  additionalModelCalls: z.literal(0),
  humanReviewRequired: z.literal(true),
  publicationAuthority: z.literal(false),
  externalDistributionAuthority: z.literal(false),
};
const span = { startMs: time, endMs: time };
const image = {
  presetId: preset,
  width: z.number().int().positive(),
  height: z.number().int().positive(),
};
const chapter = z.strictObject({ ...span, topic: short });
export const studioResult = z.discriminatedUnion("action", [
  z.strictObject({
    ...meta,
    action: z.literal("plan"),
    direction: z.strictObject({
      concept: z.string().max(1500),
      palette: short,
      style: short,
    }),
    storyboard: z
      .array(
        z.strictObject({
          ...span,
          section: short,
          visual: z.string().max(900),
        }),
      )
      .min(1)
      .max(12),
    production: z
      .array(z.strictObject({ ...span, shot: short, requirements: short }))
      .min(1)
      .max(12),
    sync: z
      .array(
        z.strictObject({
          ...span,
          kind: cue.shape.kind,
          scene: z.number().int().positive(),
          beat: z.number().int().nonnegative(),
          offsetMs: z.number().int(),
        }),
      )
      .max(120),
    podcast: z.strictObject({
      chapters: z.array(chapter).max(120),
      highlights: z.array(chapter).max(3),
    }),
    artwork: z
      .array(
        z.strictObject({
          ...image,
          logoInsetPx: z.number().int().nonnegative(),
        }),
      )
      .min(1)
      .max(4),
  }),
  z.strictObject({
    ...meta,
    action: z.literal("render"),
    requestId: z.string().uuid(),
    state: z.literal("submitted"),
  }),
  z.strictObject({
    ...meta,
    action: z.literal("review"),
    requestId: z.string().uuid(),
    provenance: z.strictObject({
      sourceSha256: digest,
      logoSha256: digest,
      transformation: z.literal("tmg.image-runtime.v1"),
    }),
    qa: z
      .array(
        z.strictObject({
          ...image,
          croppedPercent: z.number().min(0).max(100),
          upscaled: z.boolean(),
          logoLineageVerified: z.literal(true),
        }),
      )
      .min(1)
      .max(4),
    distribution: z
      .array(
        z.strictObject({
          channel: short,
          presetId: preset,
          sha256: digest,
          bytes: z.number().int().positive(),
          state: z.literal("private_review"),
        }),
      )
      .min(1)
      .max(4),
  }),
  z.strictObject({
    ...meta,
    action: z.literal("search"),
    matches: z
      .array(
        z.strictObject({
          ...span,
          assetId: id,
          segmentId: id,
          score: z.number().finite(),
        }),
      )
      .max(5),
  }),
]);
export type StudioResult = z.infer<typeof studioResult>;
