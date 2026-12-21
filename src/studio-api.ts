import {
  verifyEnterpriseWorkloadRequest,
  EnterpriseWorkloadAuthError,
} from "./enterprise-workload-auth";
import { studioRequest, studioResult, studioVersion } from "./studio-contract";
import { planStudio } from "./studio-skills";
import {
  renderMedia,
  reviewMedia,
  mediaSearch,
  type StudioEnv,
} from "./studio-media";
const reply = (body: unknown, status = 200) =>
  Response.json(body, {
    status,
    headers: {
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
export async function handleStudio(request: Request, env: StudioEnv) {
  const tenant = env.TMG_STUDIO_TENANT;
  if (
    String(env.TOLANI_RUNTIME_ENV) !== "development" ||
    String(env.TOLANI_INTERNAL_ACCESS_ENABLED) !== "true" ||
    env.TMG_STUDIO_ENABLED !== "true" ||
    !tenant ||
    !/^[a-z0-9][a-z0-9_-]{1,63}$/.test(tenant) ||
    !env.TMG_STUDIO_SUBJECT?.trim() ||
    !env.TOLANI_CLERK_JWT_KEY ||
    !env.TOLANI_CLERK_ISSUER
  )
    return reply({ error: "disabled" }, 503);
  if (request.method !== "POST") return reply({ error: "post_required" }, 405);
  if (
    request.headers.get("content-type")?.split(";")[0]?.trim() !==
    "application/json"
  )
    return reply({ error: "json_required" }, 415);
  const size = Number(request.headers.get("content-length"));
  if (!Number.isInteger(size) || size < 1 || size > 65536)
    return reply({ error: "invalid_size" }, 413);
  try {
    const actor = await verifyEnterpriseWorkloadRequest(request, {
      expectedIssuer: env.TOLANI_CLERK_ISSUER,
      pemPublicKey: env.TOLANI_CLERK_JWT_KEY,
      expectedEnvironment: "development",
      expectedAudience: "tolani:tmg-video:development",
      allowedServiceIds: ["mangosounds-studio-dev"],
      maxTtlSeconds: 300,
      clockSkewSeconds: 0,
      requiredScopes: [],
    });
    if (actor.subject !== env.TMG_STUDIO_SUBJECT)
      return reply({ error: "forbidden" }, 403);
    const body = await request.arrayBuffer();
    if (body.byteLength !== size) return reply({ error: "invalid_size" }, 413);
    const parsed = studioRequest.safeParse(
      JSON.parse(new TextDecoder().decode(body)),
    );
    if (!parsed.success) return reply({ error: "invalid_request" }, 400);
    const input = parsed.data,
      opts = input.options;
    if (
      actor.scopes.length !== 1 ||
      actor.scopes[0] !== "tmg.studio." + opts.action
    )
      return reply({ error: "forbidden" }, 403);
    const output =
      opts.action === "plan"
        ? planStudio(input.creative, opts)
        : opts.action === "search"
          ? await mediaSearch(env, tenant, opts.queryVector)
          : opts.action === "render"
            ? await renderMedia(env, tenant, input, opts.approvedRequestId)
            : await reviewMedia(env, tenant, input, opts.approvedRequestId);
    return reply(
      studioResult.parse({
        ...output,
        action: opts.action,
        version: studioVersion,
        projectId: input.projectId,
        draftDigest: input.draftDigest,
        humanReviewRequired: true,
        publicationAuthority: false,
        externalDistributionAuthority: false,
        additionalModelCalls: 0,
      }),
    );
  } catch (e) {
    if (e instanceof EnterpriseWorkloadAuthError)
      return reply(
        { error: "unauthorized" },
        e.status === 500 ? 503 : e.status,
      );
    if (
      e instanceof SyntaxError ||
      (e instanceof Error && e.message === "invalid_timeline")
    )
      return reply({ error: "invalid_request" }, 400);
    return reply({ error: "studio_unavailable" }, 503);
  }
}
