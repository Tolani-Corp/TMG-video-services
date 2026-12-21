import { createHash, generateKeyPairSync, sign, randomUUID } from "node:crypto";
import { describe, it, expect, vi } from "vitest";
import {
  studioRequest,
  studioVersion,
  skillNames,
  type StudioRequest,
} from "../src/studio-contract";
import { handleStudio } from "../src/studio-api";
import { planStudio } from "../src/studio-skills";
import {
  reviewMedia,
  renderMedia,
  mediaSearch,
  type StudioEnv,
} from "../src/studio-media";
import {
  imageAssetManifestKey,
  imageDerivativeObjectKey,
} from "../src/image-runtime";
const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const encode = (v: unknown) =>
  Buffer.from(JSON.stringify(v)).toString("base64url");
const subject = "machine_dev_test";
function token(scope: string, extra: Record<string, unknown> = {}) {
  const now = Math.floor(Date.now() / 1000);
  const body =
    encode({ alg: "RS256", typ: "JWT" }) +
    "." +
    encode({
      iss: "https://issuer.invalid",
      aud: "tolani:tmg-video:development",
      sub: subject,
      service_id: "mangosounds-studio-dev",
      environment: "development",
      organization: "tolani",
      access_class: "tolani-internal",
      iat: now,
      exp: now + 120,
      scope,
      ...extra,
    });
  return (
    body +
    "." +
    sign("RSA-SHA256", Buffer.from(body), keys.privateKey).toString("base64url")
  );
}
const tenant = "studio_dev";
const input: StudioRequest = {
  version: studioVersion,
  projectId: randomUUID(),
  draftDigest: "a".repeat(64),
  creative: {
    title: "First light",
    theme: "Bright mornings",
    tempo: 120,
    format: "podcast",
    arrangement: ["Intro", "Story", "Close"],
  },
  options: {
    action: "plan",
    durationMs: 30000,
    targets: ["youtube.thumbnail.v1"],
    cues: [
      {
        startMs: 120,
        endMs: 2700,
        text: "Where do musicians rehearse?",
        kind: "speech",
      },
      {
        startMs: 11100,
        endMs: 15000,
        text: "Musicians rehearse every morning.",
        kind: "speech",
      },
    ],
  },
};
const env = {
  TOLANI_RUNTIME_ENV: "development",
  TOLANI_INTERNAL_ACCESS_ENABLED: "true",
  TMG_STUDIO_ENABLED: "true",
  TMG_STUDIO_SUBJECT: subject,
  TMG_STUDIO_TENANT: tenant,
  TOLANI_CLERK_JWT_KEY: keys.publicKey.export({ type: "spki", format: "pem" }),
  TOLANI_CLERK_ISSUER: "https://issuer.invalid",
} as unknown as StudioEnv;
function post(bearer: string, data: unknown = input) {
  const body = JSON.stringify(data);
  return new Request("https://worker.invalid/internal/studio/v1", {
    method: "POST",
    body,
    headers: {
      "content-length": String(Buffer.byteLength(body)),
      "content-type": "application/json",
      authorization: "Bearer " + bearer,
    },
  });
}
describe("Studio workload and deterministic planning", () => {
  it("runs the shared draft once without a provider or publication", async () => {
    const r = await handleStudio(post(token("tmg.studio.plan")), env);
    expect(r.status).toBe(200);
    const result = (await r.json()) as any;
    expect(Object.keys(skillNames)).toHaveLength(10);
    expect(result).toMatchObject({
      publicationAuthority: false,
      additionalModelCalls: 0,
      externalDistributionAuthority: false,
      projectId: input.projectId,
    });
    expect(result.storyboard.at(-1).endMs).toBe(30000);
    expect(result.production).toHaveLength(3);
    expect(result.sync[1]).toMatchObject({ scene: 2, beat: 22, offsetMs: 100 });
    expect(result.podcast.chapters).toHaveLength(2);
    expect(result.podcast.highlights[0].topic).toContain("musicians");
    expect(result.artwork[0]).toMatchObject({
      width: 1280,
      height: 720,
      logoInsetPx: 25,
    });
  });
  it.each([
    { sub: "other" },
    { environment: "production" },
    { aud: "other" },
    { exp: 10 },
    { service_id: "other" },
    { scope: "tmg.studio.search" },
    { scope: "tmg.studio.plan tmg.studio.render" },
  ])("denies untrusted identities and scopes %s", async (change) => {
    expect([401, 403]).toContain(
      (await handleStudio(post(token("tmg.studio.plan", change)), env)).status,
    );
  });
  it("rejects configuration gaps, caller grants and invalid timelines", async () => {
    const auth = token("tmg.studio.plan");
    expect(
      (await handleStudio(post(auth), { ...env, TMG_STUDIO_ENABLED: "false" }))
        .status,
    ).toBe(503);
    expect(
      (await handleStudio(post(auth, { ...input, tenantId: "other" }), env))
        .status,
    ).toBe(400);
    const options = input.options;
    if (options.action !== "plan") throw Error();
    expect(() =>
      planStudio(input.creative, {
        ...options,
        cues: options.cues.slice().reverse(),
      }),
    ).toThrow();
    expect(
      studioRequest.safeParse({
        ...input,
        options: {
          action: "render",
          approvedRequestId: randomUUID(),
          confirmRender: false,
        },
      }).success,
    ).toBe(false);
  });
});
const hash = (v: string) => createHash("sha256").update(v).digest("hex");
function media() {
  const files = new Map<string, unknown>();
  const create = vi.fn(async ({ id }: { id: string }) => ({ id }));
  const bindings = {
    ...env,
    TMG_STUDIO_SEARCH_ENABLED: "true",
    TMG_STUDIO_TERRITORY: "US",
    TMG_EMBEDDING_DIMENSIONS: "512",
    TMG_STUDIO_RENDER_ENABLED: "true",
    TMG_IMAGE_RUNTIME_ENABLED: "true",
    IMAGE_WORKFLOW: { create },
    MEDIA_BUCKET: {
      get: async (k: string) => {
        const data = files.get(k);
        if (!data) return null;
        const bytes = new TextEncoder().encode(String(data));
        return {
          size: bytes.length,
          json: async () => data,
          arrayBuffer: async () => bytes.buffer,
        };
      },
    },
    IMAGES: {
      info: async (stream: ReadableStream) =>
        (await new Response(stream).text()) === "derived"
          ? { width: 1280, height: 720, format: "image/webp" }
          : { width: 1000, height: 1000, format: "image/png" },
    },
  } as unknown as StudioEnv;
  return { files, bindings, create };
}
it("binds render and review to the current grant, source, logo, transformation and actual derivative", async () => {
  const { files, bindings, create } = media();
  const requestId = randomUUID();
  const asset = (name: string) => ({
    artifactId: name,
    objectKey: "tenants/" + tenant + "/" + name,
    expectedSha256: hash(name),
    authorityRef: "authority-" + name,
    mimeType: "image/png",
  });
  const presetId = "youtube.thumbnail.v1";
  const governance = {
    humanReviewRequired: true,
    publicationAuthority: false,
    externalDistributionAuthority: false,
  };
  const request = {
    schemaVersion: "tmg.image-processing-request.v1",
    requestId,
    tenantId: tenant,
    targets: [presetId],
    source: { ...asset("source"), reuseAuthorized: true },
    logo: { ...asset("logo"), overlayAuthorized: true },
    governance,
    rights: {
      evidenceRef: "dev-review",
      evidenceState: "verified",
      purpose: "marketing_creative",
    },
  };
  await expect(
    renderMedia(bindings, tenant, input, requestId),
  ).rejects.toThrow();
  expect(create).not.toHaveBeenCalled();
  const grantKey =
    "tenants/" + tenant + "/studio-grants/" + requestId + ".json";
  files.set(grantKey, {
    schemaVersion: "tmg.studio-image-grant.v1",
    projectId: input.projectId,
    draftDigest: input.draftDigest,
    active: true,
    expiresAt: new Date(Date.now() + 60000).toISOString(),
    request,
  });
  expect((await renderMedia(bindings, tenant, input, requestId)).state).toBe(
    "submitted",
  );
  expect(create.mock.calls[0]?.[0].id).toContain(requestId);
  const objectKey = imageDerivativeObjectKey(tenant, requestId, presetId);
  files.set(request.source.objectKey, "source");
  files.set(request.logo.objectKey, "logo");
  files.set(objectKey, "derived");
  files.set(imageAssetManifestKey(tenant, requestId), {
    schemaVersion: "tmg.image-asset-manifest.v1",
    requestId,
    tenantId: tenant,
    governance,
    source: { ...asset("source"), sha256: hash("source") },
    approvedLogo: { ...asset("logo"), sha256: hash("logo") },
    rights: {
      ...request.rights,
      sourceReuseAuthorized: true,
      logoOverlayAuthorized: true,
    },
    provenance: {
      processor: "cloudflare_images_binding",
      transformationVersion: "tmg.image-runtime.v1",
    },
    derivatives: [
      {
        presetId,
        objectKey,
        sha256: hash("derived"),
        bytes: 7,
        width: 1280,
        height: 720,
        sourceSha256: hash("source"),
        logoSha256: hash("logo"),
        mimeType: "image/webp",
        exactApprovedLogoOverlayApplied: true,
        ...governance,
      },
    ],
  });
  const result = await reviewMedia(bindings, tenant, input, requestId);
  expect(result.qa[0]).toMatchObject({ croppedPercent: 44, upscaled: true });
  expect(result.distribution[0]?.state).toBe("private_review");
  for (const key of [
    objectKey,
    request.source.objectKey,
    request.logo.objectKey,
  ]) {
    const prior = files.get(key);
    files.set(key, "tampered");
    await expect(
      reviewMedia(bindings, tenant, input, requestId),
    ).rejects.toThrow();
    files.set(key, prior);
  }
  files.delete(grantKey);
  await expect(
    reviewMedia(bindings, tenant, input, requestId),
  ).rejects.toThrow();
});
it("rechecks indexed matches against tenant, territory, receipt and current rights", async () => {
  const { bindings, files } = media();
  const base = {
    tenantId: tenant,
    assetId: "fixture",
    rightsProfileId: "rights",
    schemaVersion: "1.0.0",
  };
  const grants = {
    externalApi: false,
    mcp: false,
    advertising: false,
    datasetExport: false,
    licensing: false,
  };
  const metadata = {
    ...base,
    ...grants,
    segmentId: "intro",
    startMs: 0,
    endMs: 1000,
    embeddingProfileId: "fixture",
    embeddingDimensions: 512,
    publicationState: "internal",
    rightsEvidenceState: "verified",
    sourceEvidenceRef: "ref",
    allowedTerritories: ["US"],
    allowedTenantIds: [tenant],
  };
  const query = vi.fn(async () => ({
    matches: [{ id: "v1", score: 0.8, metadata }],
  }));
  const config = {
    ...bindings,
    VIDEO_INDEX: { query },
  } as unknown as StudioEnv;
  const root = "tenants/" + tenant + "/assets/fixture/control/";
  const now = new Date().toISOString();
  files.set(root + "manifest-v1.json", {
    ...base,
    source: { sourceClass: "fixture", authorityRef: "ref" },
    ingestRunId: "run",
    receivedAt: now,
    publicationState: "internal",
    media: {
      objectKey: "fixture",
      bytes: 30,
      sha256: hash("fixture"),
      durationMs: 1500,
      mimeType: "video/mp4",
    },
  });
  const revisionKey = root + "rights/rights/r1.json";
  files.set(root + "rights/rights/current.json", {
    ...base,
    currentRevision: 1,
    revisionKey,
    evidenceState: "verified",
  });
  const rights = {
    ...base,
    evidenceState: "verified",
    sourceEvidenceRef: "ref",
    revision: 1,
    allowedTerritories: ["US"],
    allowedTenantIds: [tenant],
    updatedAt: now,
    grants,
  };
  files.set(revisionKey, rights);
  const search = async () =>
    (await mediaSearch(config, tenant, Array(512).fill(0.2))).matches;
  expect(await search()).toEqual([]);
  files.set(root + "index-receipts/fixture.json", {
    ...base,
    embeddingProfileId: "fixture",
    status: "indexed",
    vectorIds: ["v1"],
  });
  expect(await search()).toHaveLength(1);
  for (const override of [
    { allowedTerritories: ["GB"] },
    { evidenceState: "rejected" },
    { expiresAt: "2020-01-01T00:00:00Z" },
    { tenantId: "other" },
    { revokedAt: now, revocationReason: "removed" },
  ]) {
    files.set(revisionKey, { ...rights, ...override });
    expect(await search()).toEqual([]);
  }
});
