import { createFileRoute } from "@tanstack/react-router";
import { SUPABASE_ANON_KEY, SUPABASE_URL } from "@/lib/iscae-config";
import { authenticateCaller, canManagePromotion, json, serverEnv } from "@/lib/iscae-server";
import {
  assertVapidUsable,
  endpointLabel,
  readVapidEnv,
  sendPushNotification,
  type StoredPushSubscription,
} from "@/lib/iscae-push";

/**
 * إشعارات اشتراك الخريجين (Web Push):
 *  - event = "submitted": الخريج أرسل طلب تحقق ← إشعار لمسؤول المالية (وللمشرف الرئيسي فقط إن لم يوجد مسؤول مالية).
 *  - event = "reviewed" (الافتراضي): مسؤول المالية/المشرف الرئيسي قبل الطلب أو رفضه ← إشعار للخريج.
 * القبول والرفض نفسه محصور في قاعدة البيانات (review_subscription_request) بمسؤول المالية والمشرف الرئيسي فقط.
 */
type Body = {
  promotion_id?: unknown;
  request_id?: unknown;
  event?: unknown;
  batch_id?: unknown;
  match_id?: unknown;
  report_id?: unknown;
  invoice_id?: unknown;
};
type ReviewedRequest = {
  id: string;
  promotion_id: string;
  account_id: string;
  status: "approved" | "rejected" | "pending";
  reviewed_at: string | null;
  rejection_reason: string | null;
  created_at?: string | null;
};
type GraduateAccount = {
  id?: string;
  user_id: string;
  full_name?: string | null;
  registration_number?: string | null;
};
type GraduateNotification = { id: string; title: string; body: string; url: string | null };
type TargetSubscription = StoredPushSubscription & { lang: string | null; user_id?: string };
type UserRow = { user_id: string | null };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SUBMITTED_WINDOW_MS = 15 * 60_000;
const REPORT_WINDOW_MS = 30 * 60_000;
const recentSubmitted = new Map<string, number>();
const recentReports = new Map<string, number>();

function restHeaders(key: string, extra: Record<string, string> = {}) {
  return { apikey: key, Authorization: `Bearer ${key}`, ...extra };
}

async function selectRows<T>(
  table: string,
  query: URLSearchParams,
  headers: Record<string, string>,
): Promise<T[] | null> {
  const response = await fetch(`${SUPABASE_URL}/rest/v1/${table}?${query.toString()}`, {
    headers,
    cache: "no-store",
  });
  if (!response.ok) return null;
  return (await response.json()) as T[];
}

/** روابط الإشعارات المخزّنة نسبية (?graduate=1&invoice=…) ← تُحوَّل إلى رابط صفحة الموقع. */
function notificationTarget(url: string | null | undefined): string | undefined {
  const u = (url || "").trim();
  if (!u) return undefined;
  if (u.startsWith("?")) return `/site/index.html${u}`;
  return u.startsWith("/") ? u : undefined;
}

type Built = { id?: string | null; title: string; body: string; lang: "fr" | "ar"; url?: string };

/** يرسل الإشعار لقائمة الأجهزة على دفعات ويحذف الأجهزة المنتهية؛ يعيد استجابة JSON جاهزة. */
async function deliver(
  request: Request,
  promotionId: string,
  subscriptions: TargetSubscription[],
  headers: Record<string, string>,
  build: (subscription: TargetSubscription, french: boolean) => Built,
  label: string,
): Promise<Response> {
  if (!subscriptions.length)
    return json({
      ok: true,
      delivery: "no_subscription",
      delivered: false,
      total: 0,
      sent: 0,
      failed: 0,
    });

  const vapid = await readVapidEnv();
  if (!vapid) {
    return json(
      {
        ok: false,
        delivery: "configuration_error",
        delivered: false,
        error: "PUSH_CONFIGURATION_UNAVAILABLE",
        total: subscriptions.length,
        sent: 0,
      },
      503,
    );
  }
  try {
    await assertVapidUsable(vapid);
  } catch (error) {
    console.error(
      "[Push] invalid VAPID keys for",
      label,
      error instanceof Error ? error.message : "unknown",
    );
    return json(
      {
        ok: false,
        delivery: "configuration_error",
        delivered: false,
        error: "PUSH_CONFIGURATION_UNAVAILABLE",
        total: subscriptions.length,
        sent: 0,
      },
      503,
    );
  }

  const origin = new URL(request.url).origin;
  const goneIds: string[] = [];
  let sent = 0;
  let failed = 0;
  for (let offset = 0; offset < subscriptions.length; offset += 10) {
    const batch = subscriptions.slice(offset, offset + 10);
    const results = await Promise.all(
      batch.map(async (subscription) => {
        const french = !!subscription.lang?.toLowerCase().startsWith("fr");
        const built = build(subscription, french);
        const result = await sendPushNotification(
          subscription,
          {
            id: built.id || "",
            title: built.title,
            body: built.body,
            lang: built.lang,
            url: new URL(built.url || "/site/index.html?graduate=1", origin).toString(),
          },
          vapid,
        );
        return { subscription, result };
      }),
    );
    for (const { subscription, result } of results) {
      if (result.outcome === "ok") sent += 1;
      else if (result.outcome === "gone") goneIds.push(subscription.id);
      else failed += 1;
    }
  }

  if (goneIds.length) {
    const deleteQuery = new URLSearchParams({ id: `in.(${goneIds.join(",")})` });
    const deleteResponse = await fetch(
      `${SUPABASE_URL}/rest/v1/push_subscriptions?${deleteQuery.toString()}`,
      {
        method: "DELETE",
        headers: { ...headers, Prefer: "return=minimal" },
      },
    );
    if (!deleteResponse.ok) console.error("[Push] unable to remove expired subscriptions");
  }

  console.log(
    `[Push] ${label} promotion=${promotionId} devices=${subscriptions.length} sent=${sent} failed=${failed} expired=${goneIds.length}${subscriptions[0] ? ` endpoint=${endpointLabel(subscriptions[0].endpoint)}` : ""}`,
  );
  const delivery =
    sent > 0
      ? failed > 0
        ? "partial"
        : "sent"
      : failed > 0
        ? "failed"
        : goneIds.length > 0
          ? "expired_subscription"
          : "no_subscription";
  return json(
    {
      ok: failed === 0,
      delivery,
      delivered: sent > 0,
      total: subscriptions.length,
      sent,
      failed,
      removed: goneIds.length,
    },
    failed === subscriptions.length ? 502 : 200,
  );
}

async function subscriptionsForUsers(
  userIds: string[],
  promotionId: string,
  headers: Record<string, string>,
  anyPromotion = false,
): Promise<TargetSubscription[] | null> {
  if (!userIds.length) return [];
  const params: Record<string, string> = {
    select: "id,user_id,endpoint,p256dh,auth,lang",
    user_id: `in.(${userIds.join(",")})`,
    is_active: "eq.true",
    limit: "500",
  };
  /* المشرف الرئيسي يدير كل الدفعات: جهازه يستقبل حتى لو فعّل الإشعارات من دفعة أخرى */
  if (!anyPromotion) params.promotion_id = `eq.${promotionId}`;
  const rows = await selectRows<TargetSubscription>(
    "push_subscriptions",
    new URLSearchParams(params),
    headers,
  );
  if (!rows || !anyPromotion) return rows;
  const byEndpoint = new Map<string, TargetSubscription>();
  rows.forEach((row) => byEndpoint.set(row.endpoint, row));
  return [...byEndpoint.values()];
}

/** أجهزة خريجي هذه الدفعة فقط: اشتراكات الدفعة نفسها المربوطة بحسابات خريجين تابعين لها. */
async function subscriptionsForPromotionGraduates(
  promotionId: string,
  headers: Record<string, string>,
): Promise<TargetSubscription[] | null> {
  const graduateIds = new Set<string>();
  for (let offset = 0; ; offset += 1000) {
    const rows = await selectRows<UserRow>(
      "graduate_accounts",
      new URLSearchParams({
        select: "user_id",
        promotion_id: `eq.${promotionId}`,
        order: "id.asc",
        limit: "1000",
        offset: String(offset),
      }),
      headers,
    );
    if (rows === null) return null;
    rows.forEach((row) => row.user_id && graduateIds.add(row.user_id));
    if (rows.length < 1000) break;
  }
  const byEndpoint = new Map<string, TargetSubscription>();
  for (let offset = 0; ; offset += 1000) {
    const rows = await selectRows<TargetSubscription>(
      "push_subscriptions",
      new URLSearchParams({
        select: "id,user_id,endpoint,p256dh,auth,lang",
        promotion_id: `eq.${promotionId}`,
        is_active: "eq.true",
        user_id: "not.is.null",
        order: "id.asc",
        limit: "1000",
        offset: String(offset),
      }),
      headers,
    );
    if (rows === null) return null;
    rows.forEach((row) => {
      if (row.user_id && graduateIds.has(row.user_id)) byEndpoint.set(row.endpoint, row);
    });
    if (rows.length < 1000) break;
  }
  return [...byEndpoint.values()];
}

export const Route = createFileRoute("/api/public/push/graduate-status")({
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
        const requestId = String(body.request_id ?? "").trim();
        const batchId = String(body.batch_id ?? "").trim();
        const matchId = String(body.match_id ?? "").trim();
        const reportId = String(body.report_id ?? "").trim();
        const event =
          body.event === "submitted"
            ? "submitted"
            : body.event === "photos_ready"
              ? "photos_ready"
              : body.event === "report_published"
                ? "report_published"
                : body.event === "invoice_resent"
                  ? "invoice_resent"
                  : "reviewed";
        if (
          !UUID_RE.test(promotionId) ||
          (event === "invoice_resent"
            ? !UUID_RE.test(String(body.invoice_id ?? "").trim())
            : event === "report_published"
            ? !UUID_RE.test(reportId)
            : event === "photos_ready"
              ? !!batchId === !!matchId ||
                (!!batchId && !UUID_RE.test(batchId)) ||
                (!!matchId && !UUID_RE.test(matchId))
              : (requestId && !UUID_RE.test(requestId)) || (event === "reviewed" && !requestId))
        ) {
          return json({ ok: false, error: "INVALID_REQUEST" }, 400);
        }

        const serviceKey =
          serverEnv("SUPABASE_SERVICE_ROLE_KEY") ?? serverEnv("SUPABASE_SERVICE_KEY");
        if (!serviceKey) return json({ ok: false, error: "PUSH_SERVICE_UNAVAILABLE" }, 503);
        const headers = restHeaders(serviceKey);

        /* ===== إعادة إرسال فاتورة ← جهاز الخريج (الصلاحية محمية بسياسة RLS لجدول الفواتير) ===== */
        if (event === "invoice_resent") {
          const invoiceId = String(body.invoice_id ?? "").trim();
          const invoiceResponse = await fetch(
            `${SUPABASE_URL}/rest/v1/payment_invoices?${new URLSearchParams({
              select: "id,user_id,promotion_id,receipt_number",
              id: `eq.${invoiceId}`,
              promotion_id: `eq.${promotionId}`,
              limit: "1",
            }).toString()}`,
            {
              headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${auth.token}` },
              cache: "no-store",
            },
          );
          const invoice = invoiceResponse.ok
            ? ((await invoiceResponse.json()) as Array<{ id: string; user_id: string | null }>)[0]
            : null;
          /* الخريج صاحب الفاتورة لا يستطيع تحفيز الإرسال لنفسه؛ المسؤولون فقط (RLS تسمح لهم بقراءتها) */
          if (!invoice?.user_id || invoice.user_id === auth.caller.userId)
            return json({ ok: false, error: "FORBIDDEN" }, 403);
          const since = new Date(Date.now() - 10 * 60_000).toISOString();
          const note = (
            await selectRows<GraduateNotification>(
              "graduate_notifications",
              new URLSearchParams({
                select: "id,title,body,url",
                promotion_id: `eq.${promotionId}`,
                user_id: `eq.${invoice.user_id}`,
                url: `like.*invoice=${invoiceId}`,
                created_at: `gte.${since}`,
                order: "created_at.desc",
                limit: "1",
              }),
              headers,
            )
          )?.[0];
          if (!note) return json({ ok: false, error: "INVOICE_NOTIFICATION_NOT_FOUND" }, 404);
          const subscriptions = await subscriptionsForUsers([invoice.user_id], promotionId, headers);
          if (subscriptions === null)
            return json({ ok: false, error: "PUSH_SUBSCRIPTIONS_UNAVAILABLE" }, 503);
          return deliver(
            request,
            promotionId,
            subscriptions,
            headers,
            (_subscription, french) => ({
              id: note.id,
              title: french ? "Copie de votre facture" : note.title,
              body: french
                ? "Votre facture de paiement est disponible. Ouvrez-la pour la consulter, la télécharger ou l’imprimer."
                : note.body,
              lang: french ? "fr" : "ar",
              url: notificationTarget(note.url),
            }),
            "invoice-resent",
          );
        }

        /* ===== نشر تقرير مالي ← خريجو هذه الدفعة فقط ===== */
        if (event === "report_published") {
          if (!canManagePromotion(auth.caller, promotionId))
            return json({ ok: false, error: "FORBIDDEN" }, 403);
          const report = (
            await selectRows<{
              id: string;
              title_ar: string | null;
              title_fr: string | null;
              published_at: string | null;
            }>(
              "promotion_financial_reports",
              new URLSearchParams({
                select: "id,title_ar,title_fr,published_at",
                id: `eq.${reportId}`,
                promotion_id: `eq.${promotionId}`,
                status: "eq.published",
                limit: "1",
              }),
              headers,
            )
          )?.[0];
          if (
            !report?.published_at ||
            Date.now() - new Date(report.published_at).getTime() > REPORT_WINDOW_MS
          )
            return json({ ok: false, error: "PUBLISHED_REPORT_NOT_FOUND" }, 404);
          const lastReport = recentReports.get(report.id);
          if (lastReport && Date.now() - lastReport < REPORT_WINDOW_MS)
            return json({
              ok: true,
              delivery: "duplicate",
              delivered: false,
              total: 0,
              sent: 0,
              failed: 0,
              duplicate: true,
            });
          recentReports.set(report.id, Date.now());
          if (recentReports.size > 200) recentReports.clear();
          const subscriptions = await subscriptionsForPromotionGraduates(promotionId, headers);
          if (subscriptions === null) {
            recentReports.delete(report.id);
            return json({ ok: false, error: "PUSH_SUBSCRIPTIONS_UNAVAILABLE" }, 503);
          }
          const response = await deliver(
            request,
            promotionId,
            subscriptions,
            headers,
            (_subscription, french) => ({
              id: report.id,
              title: french ? "Nouveau rapport financier publié" : "تم نشر تقرير مالي جديد",
              body: french
                ? `${report.title_fr || report.title_ar || "Rapport financier"} est disponible dans votre espace diplômé.`
                : `نُشر تقرير جديد: ${report.title_ar || report.title_fr || "التقرير المالي"}. افتح مساحة الخريج للاطلاع عليه.`,
              lang: french ? "fr" : "ar",
              url: "/site/index.html?graduate=1",
            }),
            "financial-report-published",
          );
          const outcome = (await response
            .clone()
            .json()
            .catch(() => ({}))) as { sent?: number };
          if (Number(outcome.sent || 0) === 0) recentReports.delete(report.id);
          return response;
        }

        if (event === "photos_ready") {
          const targetsResponse = await fetch(
            `${SUPABASE_URL}/rest/v1/rpc/get_graduation_photo_delivery_targets`,
            {
              method: "POST",
              headers: {
                apikey: SUPABASE_ANON_KEY,
                Authorization: `Bearer ${auth.token}`,
                "content-type": "application/json",
              },
              body: JSON.stringify({
                _promotion_id: promotionId,
                _batch_id: batchId || null,
                _match_id: matchId || null,
              }),
              cache: "no-store",
            },
          );
          if (!targetsResponse.ok)
            return json({ ok: false, error: "PHOTO_DELIVERY_FORBIDDEN" }, 403);
          const targets = (await targetsResponse.json()) as Array<{
            user_id: string;
            photo_count: number;
          }>;
          const counts = new Map(
            (targets || []).map((target) => [target.user_id, Number(target.photo_count || 0)]),
          );
          const recipientIds = [...counts.keys()].filter((id) => UUID_RE.test(id));
          const subscriptions = await subscriptionsForUsers(recipientIds, promotionId, headers);
          if (subscriptions === null)
            return json({ ok: false, error: "PUSH_SUBSCRIPTIONS_UNAVAILABLE" }, 503);
          const url = batchId
            ? `/site/index.html?graduate=1&graduation-batch=${encodeURIComponent(batchId)}`
            : `/site/index.html?graduate=1&graduation-review=${encodeURIComponent(matchId)}`;
          return deliver(
            request,
            promotionId,
            subscriptions,
            headers,
            (subscription, french) => {
              const count = counts.get(subscription.user_id || "") || 1;
              return {
                id: batchId || matchId,
                title: french ? "Vos photos de fin d’études sont prêtes" : "صور تخرجك جاهزة",
                body: french
                  ? `${count} photo(s) confirmée(s) sont disponibles dans votre espace diplômé.`
                  : `تتوفر ${count} صورة/صور مؤكدة في مساحة الخريج.`,
                lang: french ? "fr" : "ar",
                url,
              };
            },
            "graduation-photos-ready",
          );
        }

        /* ===== الخريج أرسل طلب اشتراك ← مسؤول المالية ===== */
        if (event === "submitted") {
          const accountQuery = new URLSearchParams({
            select: "id,user_id,full_name,registration_number",
            user_id: `eq.${auth.caller.userId}`,
            promotion_id: `eq.${promotionId}`,
            limit: "1",
          });
          const account = (
            await selectRows<GraduateAccount>("graduate_accounts", accountQuery, headers)
          )?.[0];
          if (!account?.id) return json({ ok: false, error: "GRADUATE_ACCOUNT_NOT_FOUND" }, 404);

          const pendingQuery = new URLSearchParams({
            select: "id,promotion_id,account_id,status,reviewed_at,rejection_reason,created_at",
            account_id: `eq.${account.id}`,
            promotion_id: `eq.${promotionId}`,
            status: "eq.pending",
            order: "created_at.desc",
            limit: "1",
          });
          const pending = (
            await selectRows<ReviewedRequest>("subscription_requests", pendingQuery, headers)
          )?.[0];
          if (
            !pending ||
            !pending.created_at ||
            Date.now() - new Date(pending.created_at).getTime() > SUBMITTED_WINDOW_MS
          ) {
            return json({ ok: false, error: "PENDING_REQUEST_NOT_FOUND" }, 404);
          }
          // منع تكرار الإشعار لنفس الطلب (استدعاءات مكررة)
          const lastSent = recentSubmitted.get(pending.id);
          if (lastSent && Date.now() - lastSent < SUBMITTED_WINDOW_MS)
            return json({
              ok: true,
              delivery: "duplicate",
              delivered: false,
              total: 0,
              sent: 0,
              failed: 0,
              duplicate: true,
            });
          recentSubmitted.set(pending.id, Date.now());
          if (recentSubmitted.size > 500) recentSubmitted.clear();

          const staffQuery = new URLSearchParams({
            select: "user_id",
            promotion_id: `eq.${promotionId}`,
            role: "eq.finance",
            is_active: "eq.true",
            limit: "50",
          });
          let platformFallback = false;
          let recipients = (
            (await selectRows<UserRow>("promotion_staff", staffQuery, headers)) ?? []
          )
            .map((row) => row.user_id)
            .filter((id): id is string => !!id);
          if (!recipients.length) {
            /* لا مسؤول مالية لهذه الدفعة ← رئيس الدفعة */
            const headQuery = new URLSearchParams({
              select: "user_id",
              promotion_id: `eq.${promotionId}`,
              role: "eq.super_admin",
              is_platform: "eq.false",
              is_active: "eq.true",
              limit: "20",
            });
            recipients = ((await selectRows<UserRow>("admins", headQuery, headers)) ?? [])
              .map((row) => row.user_id)
              .filter((id): id is string => !!id);
          }
          if (!recipients.length) {
            /* لا رئيس دفعة أيضاً ← المشرف الرئيسي */
            platformFallback = true;
            const platformQuery = new URLSearchParams({
              select: "user_id",
              is_platform: "eq.true",
              is_active: "eq.true",
              limit: "20",
            });
            recipients = ((await selectRows<UserRow>("admins", platformQuery, headers)) ?? [])
              .map((row) => row.user_id)
              .filter((id): id is string => !!id);
          }
          const subscriptions = await subscriptionsForUsers(
            [...new Set(recipients)],
            promotionId,
            headers,
            platformFallback,
          );
          if (subscriptions === null) {
            recentSubmitted.delete(pending.id);
            return json(
              {
                ok: false,
                delivery: "lookup_error",
                delivered: false,
                error: "PUSH_SUBSCRIPTIONS_UNAVAILABLE",
              },
              503,
            );
          }

          const who = [account.full_name, account.registration_number].filter(Boolean).join(" — ");
          try {
            const response = await deliver(
              request,
              promotionId,
              subscriptions,
              headers,
              (_subscription, french) => ({
                id: pending.id,
                title: french ? "Nouvelle demande d’adhésion" : "طلب اشتراك مالي جديد",
                body: french
                  ? `${who || "Un diplômé"} a envoyé une demande de vérification de paiement.`
                  : `${who || "خريج"} أرسل طلب تحقق من الاشتراك. يرجى مراجعته.`,
                lang: french ? "fr" : "ar",
              }),
              "finance-new-request",
            );
            const outcome = (await response
              .clone()
              .json()
              .catch(() => ({}))) as { sent?: number };
            if (Number(outcome.sent || 0) === 0) recentSubmitted.delete(pending.id);
            return response;
          } catch (error) {
            recentSubmitted.delete(pending.id);
            throw error;
          }
        }

        /* ===== قرار مسؤول المالية/المشرف الرئيسي ← الخريج ===== */
        // الصلاحية: مسؤول المالية أو المشرف الرئيسي فقط (ليس رئيس الدفعة)
        const permission = await fetch(`${SUPABASE_URL}/rest/v1/rpc/can_review_subscriptions`, {
          method: "POST",
          headers: {
            apikey: SUPABASE_ANON_KEY,
            Authorization: `Bearer ${auth.token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ _promotion_id: promotionId }),
          cache: "no-store",
        });
        if (!permission.ok || (await permission.json()) !== true)
          return json({ ok: false, error: "FORBIDDEN" }, 403);

        const requestQuery = new URLSearchParams({
          select: "id,promotion_id,account_id,status,reviewed_at,rejection_reason",
          id: `eq.${requestId}`,
          promotion_id: `eq.${promotionId}`,
          limit: "1",
        });
        const reviewed = (
          await selectRows<ReviewedRequest>("subscription_requests", requestQuery, headers)
        )?.[0];
        if (
          !reviewed ||
          !["approved", "rejected"].includes(reviewed.status) ||
          !reviewed.reviewed_at
        ) {
          return json({ ok: false, error: "REVIEWED_REQUEST_NOT_FOUND" }, 404);
        }

        const accountQuery = new URLSearchParams({
          select: "user_id",
          id: `eq.${reviewed.account_id}`,
          promotion_id: `eq.${promotionId}`,
          limit: "1",
        });
        const account = (
          await selectRows<GraduateAccount>("graduate_accounts", accountQuery, headers)
        )?.[0];
        if (!account?.user_id) return json({ ok: false, error: "GRADUATE_ACCOUNT_NOT_FOUND" }, 404);

        const notificationQuery = new URLSearchParams({
          select: "id,title,body,url",
          promotion_id: `eq.${promotionId}`,
          user_id: `eq.${account.user_id}`,
          created_at: `gte.${reviewed.reviewed_at}`,
          order: "created_at.desc",
          limit: "1",
        });
        const notification = (
          await selectRows<GraduateNotification>(
            "graduate_notifications",
            notificationQuery,
            headers,
          )
        )?.[0];
        if (!notification) return json({ ok: false, error: "STATUS_NOTIFICATION_NOT_FOUND" }, 404);

        const subscriptions = await subscriptionsForUsers([account.user_id], promotionId, headers);
        if (subscriptions === null)
          return json({ ok: false, error: "PUSH_SUBSCRIPTIONS_UNAVAILABLE" }, 503);

        const rejectedReason = reviewed.rejection_reason?.trim();
        return deliver(
          request,
          promotionId,
          subscriptions,
          headers,
          (_subscription, french) => {
            const approved = reviewed.status === "approved";
            return {
              id: notification.id,
              url: notificationTarget(notification.url),
              title: approved
                ? french
                  ? "Paiement confirmé — facture émise"
                  : notification.title || "تم تأكيد الدفع وإصدار الفاتورة"
                : french
                  ? "Mise à jour de votre adhésion"
                  : "تحديث طلب الاشتراك",
              body: approved
                ? french
                  ? "Votre paiement est confirmé et votre adhésion est activée. Votre facture est disponible dans votre espace diplômé."
                  : notification.body
                : french
                  ? `Votre paiement a été refusé.${rejectedReason ? ` Motif : ${rejectedReason}` : ""}`
                  : notification.body,
              lang: french ? "fr" : "ar",
            };
          },
          "graduate-status",
        );
      },
    },
  },
});
