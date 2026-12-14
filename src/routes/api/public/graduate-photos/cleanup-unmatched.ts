import { createFileRoute } from "@tanstack/react-router";
import { v2 as cloudinary } from "cloudinary";
import { SUPABASE_ANON_KEY, SUPABASE_URL } from "@/lib/iscae-config";
import { authenticateCaller, fetchPromotion, json } from "@/lib/iscae-server";
import { graduationCloudinaryConfig } from "@/lib/cloudinary-graduation";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type Body = { promotion_id?: unknown; batch_id?: unknown; photo_id?: unknown };
type ClaimRow = { photo_id: string; public_id: string; format: string };
type CleanupState = {
  pending: number;
  processing: number;
  failed: number;
  deleted: number;
  not_eligible: number;
};

type RpcError = { message?: string; code?: string };

async function userRpc<T>(
  token: string,
  name: string,
  payload: Record<string, unknown>,
): Promise<{
  ok: boolean;
  status: number;
  value: T | null;
  error: string;
}> {
  try {
    const response = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${name}`, {
      method: "POST",
      headers: {
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(payload),
      cache: "no-store",
    });
    const data = (await response.json().catch(() => null)) as T | RpcError | null;
    const error = response.ok
      ? ""
      : String((data as RpcError | null)?.message || "DATABASE_REQUEST_FAILED");
    return {
      ok: response.ok,
      status: response.status,
      value: response.ok ? (data as T) : null,
      error,
    };
  } catch {
    return { ok: false, status: 503, value: null, error: "DATABASE_UNAVAILABLE" };
  }
}

function publicError(message: string): { code: string; status: number } {
  if (message.includes("FORBIDDEN")) return { code: "FORBIDDEN", status: 403 };
  if (message.includes("BATCH_NOT_FINALIZED")) return { code: "BATCH_NOT_FINALIZED", status: 409 };
  if (message.includes("BATCH_NOT_OWNED")) return { code: "BATCH_NOT_OWNED", status: 403 };
  if (message.includes("GRADUATION_PHOTOS_DISABLED"))
    return { code: "GRADUATION_PHOTOS_DISABLED", status: 409 };
  return { code: "CLEANUP_CLAIM_UNAVAILABLE", status: 503 };
}

async function finishDeletion(
  token: string,
  promotionId: string,
  batchId: string,
  photoId: string,
  result: { succeeded: boolean; providerResult?: string; failureCode?: string },
): Promise<boolean> {
  const response = await userRpc<boolean>(token, "finish_graduation_photo_deletion", {
    _promotion_id: promotionId,
    _batch_id: batchId,
    _photo_id: photoId,
    _succeeded: result.succeeded,
    _provider_result: result.providerResult ?? null,
    _failure_code: result.failureCode ?? null,
  });
  return response.ok && response.value === true;
}

async function readDeletionState(
  token: string,
  promotionId: string,
  batchId: string,
): Promise<CleanupState | null> {
  const result = await userRpc<CleanupState[]>(token, "get_graduation_photo_deletion_state", {
    _promotion_id: promotionId,
    _batch_id: batchId,
  });
  if (!result.ok || !Array.isArray(result.value) || !result.value[0]) return null;
  return Object.fromEntries(
    Object.entries(result.value[0]).map(([key, value]) => [key, Number(value || 0)]),
  ) as CleanupState;
}

export const Route = createFileRoute("/api/public/graduate-photos/cleanup-unmatched")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const auth = await authenticateCaller(request);
        if ("error" in auth) return auth.error;

        let body: Body;
        try {
          body = (await request.json()) as Body;
        } catch {
          return json({ ok: false, error: "INVALID_REQUEST" }, 400);
        }
        const promotionId = String(body.promotion_id ?? "").trim();
        const batchId = String(body.batch_id ?? "").trim();
        const manualPhotoId = String(body.photo_id ?? "").trim();

        /* ===== حذف صورة واحدة بلا تطابق يدوياً (المشرف الرئيسي أو من منحه الصلاحية) ===== */
        if (manualPhotoId) {
          if (!UUID_RE.test(promotionId) || !UUID_RE.test(manualPhotoId))
            return json({ ok: false, error: "INVALID_REQUEST" }, 400);
          const manualPromotion = await fetchPromotion(promotionId, auth.token);
          if (!manualPromotion || manualPromotion.graduation_photos_enabled !== true)
            return json({ ok: false, error: "GRADUATION_PHOTOS_DISABLED" }, 409);
          const manualConfig = graduationCloudinaryConfig();
          if (!manualConfig)
            return json({ ok: false, error: "CLOUDINARY_CONFIGURATION_UNAVAILABLE" }, 503);
          const begun = await userRpc<{ public_id: string; format: string; batch_id: string }[]>(
            auth.token,
            "begin_unmatched_photo_deletion",
            { _promotion_id: promotionId, _photo_id: manualPhotoId },
          );
          if (!begun.ok) {
            if (begun.error.includes("FORBIDDEN"))
              return json({ ok: false, error: "FORBIDDEN" }, 403);
            if (begun.error.includes("PHOTO_NOT_ELIGIBLE"))
              return json({ ok: false, error: "PHOTO_NOT_ELIGIBLE" }, 409);
            return json({ ok: false, error: "DELETE_UNAVAILABLE" }, 503);
          }
          const target = Array.isArray(begun.value) ? begun.value[0] : null;
          if (!target) return json({ ok: false, error: "PHOTO_NOT_FOUND" }, 404);
          cloudinary.config({
            cloud_name: manualConfig.cloudName,
            api_key: manualConfig.apiKey,
            api_secret: manualConfig.apiSecret,
            secure: true,
          });
          let providerResult = "";
          let providerOk = false;
          if (target.public_id.startsWith(`graduation_photos/${promotionId}/`)) {
            try {
              const destroyed = await cloudinary.uploader.destroy(target.public_id, {
                resource_type: "image",
                type: "authenticated",
                invalidate: true,
              });
              providerResult = String(destroyed.result ?? "");
              providerOk = providerResult === "ok" || providerResult === "not found";
            } catch {
              providerOk = false;
            }
          }
          const finished = await userRpc<boolean>(auth.token, "finish_unmatched_photo_deletion", {
            _promotion_id: promotionId,
            _photo_id: manualPhotoId,
            _succeeded: providerOk,
            _provider_result: providerOk ? providerResult : null,
            _failure_code: providerOk ? null : "CLOUDINARY_DELETE_FAILED",
          });
          if (!providerOk || !finished.ok) return json({ ok: false, error: "DELETE_FAILED" }, 502);
          return json({ ok: true, deleted: true });
        }

        if (!UUID_RE.test(promotionId) || !UUID_RE.test(batchId)) {
          return json({ ok: false, error: "INVALID_REQUEST" }, 400);
        }

        const promotion = await fetchPromotion(promotionId, auth.token);
        if (!promotion || promotion.graduation_photos_enabled !== true) {
          return json({ ok: false, error: "GRADUATION_PHOTOS_DISABLED" }, 409);
        }
        const config = graduationCloudinaryConfig();
        if (!config) return json({ ok: false, error: "CLOUDINARY_CONFIGURATION_UNAVAILABLE" }, 503);
        const claim = await userRpc<ClaimRow[]>(auth.token, "claim_graduation_photo_deletions", {
          _promotion_id: promotionId,
          _batch_id: batchId,
          _limit: 50,
        });
        if (!claim.ok) {
          const error = publicError(claim.error);
          return json({ ok: false, error: error.code }, error.status);
        }
        const claimed = Array.isArray(claim.value) ? claim.value : [];
        if (!claimed.length) {
          const state = await readDeletionState(auth.token, promotionId, batchId);
          if (!state) {
            return json({ ok: false, error: "CLEANUP_STATE_UNAVAILABLE" }, 503);
          }
          const complete = state.pending === 0 && state.processing === 0 && state.failed === 0;
          return json({
            ok: true,
            claimed: 0,
            deleted: 0,
            not_found: 0,
            failed: 0,
            recording_failed: 0,
            state,
            complete,
            retry_after_seconds: state.processing > 0 ? 900 : 0,
          });
        }

        cloudinary.config({
          cloud_name: config.cloudName,
          api_key: config.apiKey,
          api_secret: config.apiSecret,
          secure: true,
        });
        const prefix = `graduation_photos/${promotionId}/${batchId}/`;
        let deleted = 0;
        let notFound = 0;
        let failed = 0;
        let recordingFailed = 0;
        let recorded = 0;

        for (let offset = 0; offset < claimed.length; offset += 5) {
          const group = claimed.slice(offset, offset + 5);
          const outcomes = await Promise.all(
            group.map(async (item) => {
              const assetId = item.public_id.startsWith(prefix)
                ? item.public_id.slice(prefix.length)
                : "";
              if (!UUID_RE.test(assetId) || !UUID_RE.test(item.photo_id)) {
                const saved = await finishDeletion(
                  auth.token,
                  promotionId,
                  batchId,
                  item.photo_id,
                  {
                    succeeded: false,
                    failureCode: "CLOUDINARY_INVALID_PUBLIC_ID",
                  },
                );
                return {
                  deleted: false,
                  notFound: false,
                  failed: true,
                  recordingFailed: !saved,
                  recorded: saved,
                };
              }
              try {
                const result = await cloudinary.uploader.destroy(item.public_id, {
                  resource_type: "image",
                  type: "authenticated",
                  invalidate: true,
                });
                if (result.result !== "ok" && result.result !== "not found") {
                  const saved = await finishDeletion(
                    auth.token,
                    promotionId,
                    batchId,
                    item.photo_id,
                    {
                      succeeded: false,
                      failureCode: "CLOUDINARY_UNEXPECTED_RESULT",
                    },
                  );
                  return {
                    deleted: false,
                    notFound: false,
                    failed: true,
                    recordingFailed: !saved,
                    recorded: saved,
                  };
                }
                const saved = await finishDeletion(
                  auth.token,
                  promotionId,
                  batchId,
                  item.photo_id,
                  {
                    succeeded: true,
                    providerResult: result.result,
                  },
                );
                return {
                  deleted: result.result === "ok",
                  notFound: result.result === "not found",
                  failed: false,
                  recordingFailed: !saved,
                  recorded: saved,
                };
              } catch (error) {
                console.error(
                  "[Graduation photos] Cloudinary cleanup failed",
                  error instanceof Error ? error.name : "unknown",
                );
                const saved = await finishDeletion(
                  auth.token,
                  promotionId,
                  batchId,
                  item.photo_id,
                  {
                    succeeded: false,
                    failureCode: "CLOUDINARY_DELETE_FAILED",
                  },
                );
                return {
                  deleted: false,
                  notFound: false,
                  failed: true,
                  recordingFailed: !saved,
                  recorded: saved,
                };
              }
            }),
          );
          deleted += outcomes.filter((item) => item.deleted).length;
          notFound += outcomes.filter((item) => item.notFound).length;
          failed += outcomes.filter((item) => item.failed).length;
          recordingFailed += outcomes.filter((item) => item.recordingFailed).length;
          recorded += outcomes.filter((item) => item.recorded).length;
        }

        const state = await readDeletionState(auth.token, promotionId, batchId);
        const complete = state
          ? state.pending === 0 && state.processing === 0 && state.failed === 0
          : null;

        return json(
          {
            ok: failed === 0 && recorded === claimed.length,
            claimed: claimed.length,
            deleted,
            not_found: notFound,
            failed,
            recording_failed: recordingFailed,
            recorded,
            state,
            complete,
            state_unavailable: state === null,
            recovery_after_seconds: recordingFailed > 0 ? 900 : 0,
            retryable: failed > 0 || recorded < claimed.length,
          },
          failed > 0 || recorded < claimed.length ? 502 : 200,
        );
      },
    },
  },
});
