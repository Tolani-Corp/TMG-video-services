import { z } from "zod";
import {
  imageAssetManifestKey,
  imageDerivativeObjectKey,
  IMAGE_TARGET_PRESETS,
  IMAGE_BINDING_MAX_INPUT_BYTES,
  parseImageProcessingRequest,
  type ImageProcessingRequest,
} from "./image-runtime";
import {
  canonicalAssetManifestSchema,
  rightsRegistryRecordSchema,
  toRightsEnvelope,
  assertManifestRightsBinding,
} from "./ingestion";
import { evaluateRetrievalPolicy } from "./policy";
import { searchVideoMoments } from "./vectorize";
import type { StudioRequest } from "./studio-contract";

export type StudioEnv = Env & {
  TMG_STUDIO_ENABLED?: string;
  TMG_STUDIO_SUBJECT?: string;
  TMG_STUDIO_TENANT?: string;
  TMG_STUDIO_TERRITORY?: string;
  TMG_STUDIO_SEARCH_ENABLED?: string;
  TMG_STUDIO_RENDER_ENABLED?: string;
  TOLANI_CLERK_JWT_KEY?: string;
  TOLANI_CLERK_ISSUER?: string;
  IMAGE_WORKFLOW?: {
    create: (args: {
      id: string;
      params: ImageProcessingRequest;
    }) => Promise<{ id: string }>;
  };
};
function check(value: unknown): asserts value {
  if (!value) throw Error("media_evidence_unavailable");
}
async function read(env: StudioEnv, key: string) {
  const obj = await env.MEDIA_BUCKET.get(key);
  check(obj && obj.size <= 262144);
  return obj.json<unknown>();
}
const safeId = /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,127}$/;
export async function mediaSearch(
  env: StudioEnv,
  tenantId: string,
  queryVector: number[],
) {
  const territory = env.TMG_STUDIO_TERRITORY;
  check(
    env.TMG_STUDIO_SEARCH_ENABLED === "true" &&
      territory &&
      /^[A-Z]{2}$/.test(territory),
  );
  const candidates = await searchVideoMoments(env, {
    tenantId,
    namespace: tenantId,
    territory,
    queryVector,
    topK: 5,
    purpose: "internal_search",
  });
  const matches = [];
  for (const m of candidates) {
    if (
      ![m.assetId, m.segmentId, m.rightsProfileId, m.embeddingProfileId].every(
        (x) => safeId.test(x),
      )
    )
      continue;
    try {
      const root = "tenants/" + tenantId + "/assets/" + m.assetId + "/control/";
      const rightsRoot = root + "rights/" + m.rightsProfileId + "/";
      const manifest = canonicalAssetManifestSchema.parse(
        await read(env, root + "manifest-v1.json"),
      );
      const pointer = z
        .object({
          tenantId: z.literal(tenantId),
          assetId: z.literal(m.assetId),
          rightsProfileId: z.literal(m.rightsProfileId),
          currentRevision: z.number().int().positive(),
          revisionKey: z.string(),
          evidenceState: z.literal("verified"),
        })
        .parse(await read(env, rightsRoot + "current.json"));
      check(
        pointer.revisionKey ===
          rightsRoot + "r" + pointer.currentRevision + ".json",
      );
      const rights = rightsRegistryRecordSchema.parse(
        await read(env, pointer.revisionKey),
      );
      assertManifestRightsBinding(manifest, rights);
      check(
        rights.tenantId === tenantId &&
          rights.assetId === m.assetId &&
          rights.rightsProfileId === m.rightsProfileId &&
          rights.revision === pointer.currentRevision,
      );
      check(
        m.startMs >= 0 &&
          m.endMs > m.startMs &&
          m.endMs <= manifest.media.durationMs,
      );
      const receipt = z
        .object({
          tenantId: z.literal(tenantId),
          assetId: z.literal(m.assetId),
          rightsProfileId: z.literal(m.rightsProfileId),
          embeddingProfileId: z.literal(m.embeddingProfileId),
          status: z.literal("indexed"),
          vectorIds: z.array(z.string()),
        })
        .parse(
          await read(
            env,
            root + "index-receipts/" + m.embeddingProfileId + ".json",
          ),
        );
      check(receipt.vectorIds.includes(m.vectorId));
      const decision = evaluateRetrievalPolicy(
        {
          ...m,
          publicationState: manifest.publicationState,
          tenantId,
          embeddingDimensions: queryVector.length,
          rights: toRightsEnvelope(rights, new Date().toISOString()),
        },
        { purpose: "internal_search", tenantId, territory },
      );
      if (decision.allowed)
        matches.push({
          assetId: m.assetId,
          segmentId: m.segmentId,
          startMs: m.startMs,
          endMs: m.endMs,
          score: m.score,
        });
    } catch {
      /* Missing or conflicting control records suppress the candidate. */
    }
  }
  return { matches };
}

// Only the independent development rights operator provisions these R2 controls.
// No input from a browser or model is accepted as an authorization record.
async function imageGrant(
  env: StudioEnv,
  tenantId: string,
  input: StudioRequest,
  requestId: string,
) {
  const grant = z
    .strictObject({
      schemaVersion: z.literal("tmg.studio-image-grant.v1"),
      projectId: z.literal(input.projectId),
      draftDigest: z.literal(input.draftDigest),
      active: z.literal(true),
      expiresAt: z.iso.datetime(),
      request: z.unknown(),
    })
    .parse(
      await read(
        env,
        "tenants/" + tenantId + "/studio-grants/" + requestId + ".json",
      ),
    );
  const request = parseImageProcessingRequest(grant.request);
  check(
    request.tenantId === tenantId &&
      request.requestId === requestId &&
      Date.parse(grant.expiresAt) > Date.now(),
  );
  return request;
}
async function inspect(
  env: StudioEnv,
  key: string,
  expected: string,
  mime: string,
) {
  const obj = await env.MEDIA_BUCKET.get(key);
  check(
    obj &&
      obj.size > 0 &&
      obj.size <= IMAGE_BINDING_MAX_INPUT_BYTES &&
      env.IMAGES,
  );
  const bytes = await obj.arrayBuffer();
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const sha = Array.from(new Uint8Array(digest), (x) =>
    x.toString(16).padStart(2, "0"),
  ).join("");
  check(sha === expected && obj.size === bytes.byteLength);
  const info = z
    .object({
      format: z.literal(mime),
      width: z.number().positive(),
      height: z.number().positive(),
    })
    .parse(await env.IMAGES.info(new Blob([bytes]).stream()));
  check(
    info.format === mime &&
      "width" in info &&
      "height" in info &&
      info.width > 0 &&
      info.height > 0,
  );
  return { width: info.width, height: info.height, bytes: obj.size };
}
export function visualQA(
  source: { width: number; height: number },
  width: number,
  height: number,
) {
  const scale = Math.max(width / source.width, height / source.height);
  return {
    croppedPercent: Math.max(
      0,
      Math.round(
        100 *
          (1 -
            (width * height) / (source.width * source.height * scale * scale)),
      ),
    ),
    upscaled: scale > 1,
    logoLineageVerified: true as const,
  };
}
export async function reviewMedia(
  env: StudioEnv,
  tenantId: string,
  input: StudioRequest,
  requestId: string,
) {
  const req = await imageGrant(env, tenantId, input, requestId);
  const { source, logo } = req;
  const m = z
    .object({
      schemaVersion: z.literal("tmg.image-asset-manifest.v1"),
      tenantId: z.literal(tenantId),
      requestId: z.literal(requestId),
      source: z.object({
        objectKey: z.literal(source.objectKey),
        sha256: z.literal(source.expectedSha256),
        authorityRef: z.literal(source.authorityRef),
        artifactId: z.literal(source.artifactId),
      }),
      approvedLogo: z.object({
        objectKey: z.literal(logo.objectKey),
        sha256: z.literal(logo.expectedSha256),
        authorityRef: z.literal(logo.authorityRef),
        artifactId: z.literal(logo.artifactId),
      }),
      rights: z.object({
        evidenceState: z.literal("verified"),
        purpose: z.literal("marketing_creative"),
        evidenceRef: z.literal(req.rights.evidenceRef),
        sourceReuseAuthorized: z.literal(true),
        logoOverlayAuthorized: z.literal(true),
      }),
      governance: z.object({
        publicationAuthority: z.literal(false),
        externalDistributionAuthority: z.literal(false),
        humanReviewRequired: z.literal(true),
      }),
      provenance: z.object({
        transformationVersion: z.literal("tmg.image-runtime.v1"),
        processor: z.literal("cloudflare_images_binding"),
      }),
      derivatives: z
        .array(
          z.object({
            presetId: z.string(),
            objectKey: z.string(),
            sha256: z.string().regex(/^[a-f0-9]{64}$/),
            bytes: z.number().int().positive(),
            width: z.number(),
            height: z.number(),
            sourceSha256: z.literal(source.expectedSha256),
            logoSha256: z.literal(logo.expectedSha256),
            exactApprovedLogoOverlayApplied: z.literal(true),
            mimeType: z.literal("image/webp"),
            publicationAuthority: z.literal(false),
            humanReviewRequired: z.literal(true),
          }),
        )
        .length(req.targets.length),
    })
    .parse(await read(env, imageAssetManifestKey(tenantId, requestId)));
  const original = await inspect(
    env,
    source.objectKey,
    source.expectedSha256,
    source.mimeType,
  );
  await inspect(env, logo.objectKey, logo.expectedSha256, logo.mimeType);
  const qa = [],
    distribution = [];
  for (const presetId of req.targets) {
    const d = m.derivatives.find((x) => x.presetId === presetId);
    const { width, height, platform } = IMAGE_TARGET_PRESETS[presetId];
    check(
      d &&
        d.objectKey ===
          imageDerivativeObjectKey(tenantId, requestId, presetId) &&
        d.width === width &&
        d.height === height,
    );
    const info = await inspect(env, d.objectKey, d.sha256, d.mimeType);
    check(
      info.width === width && info.height === height && info.bytes === d.bytes,
    );
    qa.push({ presetId, width, height, ...visualQA(original, width, height) });
    distribution.push({
      channel: platform,
      presetId,
      sha256: d.sha256,
      bytes: d.bytes,
      state: "private_review",
    });
  }
  check(
    JSON.stringify(req) ===
      JSON.stringify(await imageGrant(env, tenantId, input, requestId)),
  );
  return {
    requestId,
    qa,
    distribution,
    provenance: {
      sourceSha256: source.expectedSha256,
      logoSha256: logo.expectedSha256,
      transformation: m.provenance.transformationVersion,
    },
  };
}
export async function renderMedia(
  env: StudioEnv,
  tenantId: string,
  input: StudioRequest,
  requestId: string,
) {
  check(
    env.TMG_STUDIO_RENDER_ENABLED === "true" &&
      String(env.TMG_IMAGE_RUNTIME_ENABLED) === "true" &&
      env.IMAGE_WORKFLOW &&
      env.IMAGES,
  );
  const params = await imageGrant(env, tenantId, input, requestId);
  const id = "studio-" + tenantId + "-" + requestId;
  const run = await env.IMAGE_WORKFLOW.create({ id, params });
  check(run.id === id);
  return { requestId, state: "submitted" };
}
