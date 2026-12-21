# TMG Studio development integration

The authenticated endpoint POST /internal/studio/v1 is disabled by default. It accepts only a saved project's ID, draft digest, title, creative direction, tempo, format, arrangement, and a typed operation. See src/studio-contract.ts. The TC-Platform draft is computed once upstream. No specialist creates a model client or schedules paid model work. Human review is mandatory and every response denies publication and external distribution.

| Operation | Skills | Execution |
| --- | --- | --- |
| plan | Visual Creative Director, Storyboard Intelligence, Video Production Planner | Format and theme rules, beat-aware section boundaries, shot and production requirements |
| plan | Multimedia Synchronization, Podcast Intelligence | Ordered non-overlapping millisecond cues, nearest zero-based beat and signed offset, lexical topic grouping and ranked speech highlights |
| plan, render | Artwork Engineer | Existing TMG presets, then explicit ImageProcessingWorkflow submission against an independent grant |
| review | Visual QA, Media Provenance, Distribution Preparation | Verify private source, approved logo, derived bytes, file format, dimensions and manifest lineage. Estimate center crop and upscaling. Return channel-specific private review records |
| search | Media Search | Approved development index, current tenant manifest, index receipt and rights revision, internal search only |

## Operator setup

Use an isolated development Worker with TOLANI_RUNTIME_ENV=development, TOLANI_INTERNAL_ACCESS_ENABLED=true and TMG_STUDIO_ENABLED=true. Configure TOLANI_CLERK_JWT_KEY, TOLANI_CLERK_ISSUER, TMG_STUDIO_SUBJECT and TMG_STUDIO_TENANT from the dedicated development identity registration. Require the existing Tolani internal RS256 workload claims, service_id mangosounds-studio-dev, audience tolani:tmg-video:development, exact subject, lifetime at most 300 seconds and only tmg.studio.<action>. Use application/json with Content-Length up to 65536 bytes. Never put a bearer or grant in a browser.

Search needs TMG_STUDIO_SEARCH_ENABLED=true and TMG_STUDIO_TERRITORY set to its two-letter territory. Use a nonzero 512-dimensional vector compatible with the current tenant index. Search returns internal references only. Missing evidence suppresses the candidate. No external embedding provider is called.

For rendering, bind IMAGE_WORKFLOW, IMAGES and MEDIA_BUCKET in development and enable TMG_IMAGE_RUNTIME_ENABLED and TMG_STUDIO_RENDER_ENABLED. A separate rights operator must provision a private control record at tenants/{tenant}/studio-grants/{approvedRequestId}.json, with write access restricted to that authority. Use a distinct UUID for each immutable request. The fields are schemaVersion=tmg.studio-image-grant.v1, projectId, draftDigest, active=true, expiresAt (UTC ISO), and request (existing tmg.image-processing-request.v1 with matching requestId and tenantId). Only use fixture or specifically authorized imagery. Remove or deactivate the grant on revocation. Submission uses a stable workflow ID. Reconcile ambiguous job state before further action. Removal prevents new submissions and review. Cancel in-flight workflows separately. The native image workflow does not monitor this grant during processing.

Review requires the grant, source, approved logo and completed private manifest. The checks cannot determine whether a crop harms the composition or whether a logo looks appropriate. Review those visually. No downloads, publication, licensing, billing, external provider calls or changes to production flags are included.

## Verification and rollback

Run pnpm check and the repository Quality workflow. For isolated acceptance use the matching MangoSounds development client and a test project. Confirm scoped plan, denial of other subjects, private fixture rendering and review, denial after grant removal, and suppression of revoked search results. Disable TMG_STUDIO_ENABLED and revoke the workload grant to roll back. Retain audit evidence.
