import { createFileRoute } from "@tanstack/react-router";
import { SUPABASE_ANON_KEY, SUPABASE_URL } from "@/lib/iscae-config";
import { authenticateCaller, isPlatformAdmin, json, serverEnv } from "@/lib/iscae-server";
import {
  assertVapidUsable,
  readVapidEnv,
  sendPushNotification,
  type StoredPushSubscription,
} from "@/lib/iscae-push";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PLATFORM_HOSTS = new Set([
  "promo-mr.vercel.app",
  "promomr.com",
  "www.promomr.com",
  "iscae-promo-18.vercel.app",
  "iscae-promo-18-eight.vercel.app",
]);
const attempts = new Map<string, { count: number; resetAt: number }>();
const GENERIC_RESPONSE = {
  ok: true,
  message:
    "إذا كان المشرف قد فعّل الاستعادة وكان البريد مطابقًا للحساب، فسيصل رابط آمن إلى البريد المسجل.",
};

type Body = {
  action?: unknown;
  password?: unknown;
  request_id?: unknown;
  new_email?: unknown;
  revoke_password?: unknown;
  confirm?: unknown;
  email?: unknown;
  registration_number?: unknown;
  promotion_id?: unknown;
  website?: unknown;
};
type Promotion = { id: string; domain?: string | null };
type AuthUserResponse = { email?: string; user?: { email?: string } };

function noStore(body: unknown, status = 200): Response {
  const response = json(body, status);
  response.headers.set("cache-control", "no-store, max-age=0");
  return response;
}

function rateLimited(request: Request, max = 5, bucket = "legacy"): boolean {
  const ip =
    (request.headers.get("x-forwarded-for") ?? request.headers.get("x-real-ip") ?? "unknown")
      .split(",")[0]
      ?.trim() || "unknown";
  const now = Date.now();
  const bucketKey = `${bucket}:${ip}`;
  const current = attempts.get(bucketKey);
  if (!current || current.resetAt <= now) {
    attempts.set(bucketKey, { count: 1, resetAt: now + 15 * 60_000 });
    if (attempts.size > 3000)
      for (const [key, value] of attempts) if (value.resetAt <= now) attempts.delete(key);
    return false;
  }
  current.count += 1;
  return current.count > max;
}

type PushSub = StoredPushSubscription & { lang: string | null };

function svcHeaders(serviceKey: string) {
  return {
    apikey: serviceKey,
    Authorization: `Bearer ${serviceKey}`,
    "content-type": "application/json",
  };
}

async function callRpc<T>(
  serviceKey: string,
  name: string,
  args: Record<string, unknown>,
): Promise<{ ok: boolean; data: T | null }> {
  try {
    const response = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${name}`, {
      method: "POST",
      headers: svcHeaders(serviceKey),
      body: JSON.stringify(args),
      cache: "no-store",
    });
    if (!response.ok) {
      console.error(`[PasswordReset] rpc ${name} failed: ${response.status}`);
      return { ok: false, data: null };
    }
    return { ok: true, data: (await response.json()) as T };
  } catch (error) {
    console.error(`[PasswordReset] rpc ${name} error`, error instanceof Error ? error.message : "");
    return { ok: false, data: null };
  }
}

/** يرسل Push لمجموعة أجهزة ويحذف المنتهية. لا يرمي استثناءً أبداً: الإشعار المحفوظ داخل الموقع هو الأساس. */
async function pushToSubscriptions(
  request: Request,
  serviceKey: string,
  subs: PushSub[],
  build: (french: boolean) => { title: string; body: string; url: string; id: string },
): Promise<{ sent: number; failed: number; total: number }> {
  if (!subs.length) return { sent: 0, failed: 0, total: 0 };
  const vapid = await readVapidEnv();
  if (!vapid) return { sent: 0, failed: subs.length, total: subs.length };
  try {
    await assertVapidUsable(vapid);
  } catch {
    return { sent: 0, failed: subs.length, total: subs.length };
  }
  const origin = new URL(request.url).origin;
  let sent = 0;
  let failed = 0;
  const goneIds: string[] = [];
  for (let offset = 0; offset < subs.length; offset += 10) {
    const results = await Promise.all(
      subs.slice(offset, offset + 10).map(async (sub) => {
        const built = build(!!sub.lang?.toLowerCase().startsWith("fr"));
        const result = await sendPushNotification(
          sub,
          {
            id: built.id,
            title: built.title,
            body: built.body,
            url: new URL(built.url, origin).toString(),
          },
          vapid,
        );
        return { sub, result };
      }),
    );
    for (const { sub, result } of results) {
      if (result.outcome === "ok") sent += 1;
      else if (result.outcome === "gone") goneIds.push(sub.id);
      else failed += 1;
    }
  }
  if (goneIds.length) {
    await fetch(
      `${SUPABASE_URL}/rest/v1/push_subscriptions?${new URLSearchParams({ id: `in.(${goneIds.join(",")})` })}`,
      { method: "DELETE", headers: { ...svcHeaders(serviceKey), Prefer: "return=minimal" } },
    ).catch(() => null);
  }
  return { sent, failed, total: subs.length };
}

async function restSelect<T>(
  serviceKey: string,
  table: string,
  query: URLSearchParams,
): Promise<T[] | null> {
  const response = await fetch(`${SUPABASE_URL}/rest/v1/${table}?${query.toString()}`, {
    headers: svcHeaders(serviceKey),
    cache: "no-store",
  }).catch(() => null);
  if (!response || !response.ok) return null;
  return (await response.json()) as T[];
}

/** المشرف الرئيسي (المشرف العام): أجهزته في أي دفعة، دون تكرار. */
async function platformAdminSubscriptions(serviceKey: string): Promise<PushSub[]> {
  const admins = await restSelect<{ user_id: string | null }>(
    serviceKey,
    "admins",
    new URLSearchParams({
      select: "user_id",
      is_platform: "eq.true",
      is_active: "eq.true",
      limit: "20",
    }),
  );
  const ids = (admins ?? [])
    .map((row) => row.user_id)
    .filter((id): id is string => !!id && UUID_RE.test(id));
  if (!ids.length) return [];
  const rows = await restSelect<PushSub>(
    serviceKey,
    "push_subscriptions",
    new URLSearchParams({
      select: "id,endpoint,p256dh,auth,lang",
      user_id: `in.(${ids.join(",")})`,
      is_active: "eq.true",
      limit: "200",
    }),
  );
  const byEndpoint = new Map<string, PushSub>();
  (rows ?? []).forEach((row) => byEndpoint.set(row.endpoint, row));
  return [...byEndpoint.values()];
}

const PASSWORD_ACTIONS = new Set([
  "request",
  "status",
  "complete",
  "notify_decision",
  "admin_change_email",
  "admin_delete_account",
  "email_code_done",
]);

async function handlePasswordAction(
  request: Request,
  action: string,
  body: Body,
  serviceKey: string,
): Promise<Response> {
  const promotionId = String(body.promotion_id ?? "").trim();
  const registration = String(body.registration_number ?? "")
    .trim()
    .toUpperCase();
  const email = String(body.email ?? "")
    .trim()
    .toLowerCase();

  /* ===== المشرف الرئيسي أخذ قراراً ← إشعار Push للخريج ===== */
  if (action === "notify_decision") {
    const auth = await authenticateCaller(request);
    if ("error" in auth) return auth.error;
    if (!isPlatformAdmin(auth.caller)) return noStore({ error: "FORBIDDEN" }, 403);
    const requestId = String(body.request_id ?? "").trim();
    if (!UUID_RE.test(requestId)) return noStore({ error: "INVALID_REQUEST" }, 400);
    const row = (
      await restSelect<{
        promotion_id: string;
        user_id: string;
        status: string;
        decided_at: string | null;
      }>(
        serviceKey,
        "graduate_password_reset_requests",
        new URLSearchParams({
          select: "promotion_id,user_id,status,decided_at",
          id: `eq.${requestId}`,
          limit: "1",
        }),
      )
    )?.[0];
    if (!row || !["approved", "rejected"].includes(row.status) || !row.decided_at)
      return noStore({ error: "DECIDED_REQUEST_NOT_FOUND" }, 404);
    const subs = await restSelect<PushSub>(
      serviceKey,
      "push_subscriptions",
      new URLSearchParams({
        select: "id,endpoint,p256dh,auth,lang",
        user_id: `eq.${row.user_id}`,
        promotion_id: `eq.${row.promotion_id}`,
        is_active: "eq.true",
        limit: "20",
      }),
    );
    const approved = row.status === "approved";
    const result = await pushToSubscriptions(request, serviceKey, subs ?? [], (french) => ({
      id: requestId,
      url: "/site/index.html?graduate=1&password-reset=1",
      title: approved
        ? french
          ? "Réinitialisation du mot de passe approuvée"
          : "تمت الموافقة على إعادة تعيين كلمة المرور"
        : french
          ? "Demande de réinitialisation refusée"
          : "تم رفض طلب إعادة تعيين كلمة المرور",
      body: approved
        ? french
          ? "Vous pouvez maintenant définir un nouveau mot de passe depuis « Mot de passe oublié »."
          : "يمكنك الآن تعيين كلمة مرور جديدة من «نسيت كلمة المرور»."
        : french
          ? "Contactez l’administration pour plus d’informations."
          : "تواصل مع الإدارة لمعرفة التفاصيل.",
    }));
    return noStore({ ok: true, ...result });
  }

  /* ===== بعد نجاح رمز البريد: يُعتبر البريد الجديد موثَّقاً ===== */
  if (action === "email_code_done") {
    const auth = await authenticateCaller(request);
    if ("error" in auth) return auth.error;
    await callRpc<null>(serviceKey, "svc_mark_graduate_email_change_verified", {
      _user_id: auth.caller.userId,
    });
    return noStore({ ok: true });
  }

  /* ===== المشرف الرئيسي يحذف حساب خريج نهائياً (حساب الدخول وبيانات الخريج المرتبطة به) ===== */
  if (action === "admin_delete_account") {
    const auth = await authenticateCaller(request);
    if ("error" in auth) return auth.error;
    if (!isPlatformAdmin(auth.caller)) return noStore({ error: "FORBIDDEN" }, 403);
    if (body.confirm !== true) return noStore({ error: "يلزم تأكيد الحذف." }, 400);
    if (!UUID_RE.test(promotionId) || !registration)
      return noStore({ error: "أدخل رقم التسجيل واختر الدفعة." }, 400);
    const prepared = await callRpc<{
      ok?: boolean;
      error?: string;
      user_id?: string;
      full_name?: string | null;
      email?: string | null;
    }>(serviceKey, "svc_prepare_graduate_account_deletion", {
      _promotion_id: promotionId,
      _registration: registration,
      _owner: auth.caller.userId,
    });
    if (!prepared.ok || !prepared.data) return noStore({ error: "الخدمة غير متاحة مؤقتًا." }, 503);
    const info = prepared.data;
    if (!info.ok || !info.user_id) {
      const messages: Record<string, string> = {
        ACCOUNT_NOT_FOUND: "لا يوجد حساب خريج بهذا الرقم في هذه الدفعة.",
        ACCOUNT_HAS_STAFF_ROLE: "هذا الحساب يملك صلاحية إدارية؛ أزل صلاحيته أولاً ثم احذفه.",
      };
      return noStore({ error: messages[info.error ?? ""] ?? "تعذر حذف الحساب." }, 400);
    }
    const removed = await fetch(
      `${SUPABASE_URL}/auth/v1/admin/users/${encodeURIComponent(info.user_id)}`,
      {
        method: "DELETE",
        headers: svcHeaders(serviceKey),
        cache: "no-store",
      },
    ).catch(() => null);
    if (!removed || (!removed.ok && removed.status !== 404))
      return noStore({ error: "تعذر حذف الحساب من نظام الدخول." }, 502);
    return noStore({ ok: true, full_name: info.full_name ?? null, email: info.email ?? null });
  }

  /* ===== المشرف الرئيسي يغيّر بريد خريج دون المساس ببقية بياناته (يبقى user_id نفسه) ===== */
  if (action === "admin_change_email") {
    const auth = await authenticateCaller(request);
    if ("error" in auth) return auth.error;
    if (!isPlatformAdmin(auth.caller)) return noStore({ error: "FORBIDDEN" }, 403);
    const newEmail = String(body.new_email ?? "")
      .trim()
      .toLowerCase();
    if (!UUID_RE.test(promotionId) || !registration || !EMAIL_RE.test(newEmail))
      return noStore({ error: "أدخل رقم التسجيل والبريد الجديد بشكل صحيح." }, 400);
    const prepared = await callRpc<{
      ok?: boolean;
      error?: string;
      account_id?: string;
      user_id?: string;
      old_email?: string;
      full_name?: string | null;
    }>(serviceKey, "svc_prepare_graduate_email_change", {
      _promotion_id: promotionId,
      _registration: registration,
      _new_email: newEmail,
    });
    if (!prepared.ok || !prepared.data) return noStore({ error: "الخدمة غير متاحة مؤقتًا." }, 503);
    const info = prepared.data;
    if (!info.ok || !info.user_id || !info.account_id) {
      const messages: Record<string, string> = {
        INVALID_EMAIL: "صيغة البريد الجديد غير صحيحة.",
        ACCOUNT_NOT_FOUND: "لا يوجد حساب خريج بهذا الرقم في هذه الدفعة.",
        SAME_EMAIL: "هذا هو البريد الحالي للحساب.",
        EMAIL_ALREADY_USED: "هذا البريد مستخدم في حساب آخر.",
      };
      return noStore({ error: messages[info.error ?? ""] ?? "تعذر تغيير البريد." }, 400);
    }
    const revoke = body.revoke_password !== false;
    const patch: Record<string, unknown> = { email: newEmail, email_confirm: true };
    if (revoke) patch.password = `${crypto.randomUUID()}${crypto.randomUUID()}`;
    const updated = await fetch(
      `${SUPABASE_URL}/auth/v1/admin/users/${encodeURIComponent(info.user_id)}`,
      {
        method: "PUT",
        headers: svcHeaders(serviceKey),
        body: JSON.stringify(patch),
        cache: "no-store",
      },
    ).catch(() => null);
    if (!updated || !updated.ok)
      return noStore({ error: "تعذر تحديث البريد في نظام الحسابات." }, 502);
    await callRpc<null>(serviceKey, "svc_finish_graduate_email_change", {
      _promotion_id: promotionId,
      _account_id: info.account_id,
      _user_id: info.user_id,
      _old_email: info.old_email ?? "",
      _new_email: newEmail,
      _actor: auth.caller.userId,
      _revoked: revoke,
    });
    return noStore({
      ok: true,
      full_name: info.full_name ?? null,
      old_email: info.old_email ?? null,
      new_email: newEmail,
      password_revoked: revoke,
    });
  }

  if (
    !UUID_RE.test(promotionId) ||
    !registration ||
    registration.length > 40 ||
    !EMAIL_RE.test(email)
  )
    return noStore({ error: "أدخل رقم التسجيل والبريد الإلكتروني بشكل صحيح." }, 400);

  const identityError = () =>
    noStore({ error: "رقم التسجيل أو البريد الإلكتروني لا يطابق حساب خريج في هذه الدفعة." }, 404);

  if (action === "status") {
    const result = await callRpc<{ status: string; reason?: string | null; mode: string }>(
      serviceKey,
      "svc_graduate_password_reset_status",
      { _promotion_id: promotionId, _registration: registration, _email: email },
    );
    if (!result.ok || !result.data)
      return noStore({ error: "خدمة الاستعادة غير متاحة مؤقتًا." }, 503);
    return noStore({ ok: true, ...result.data });
  }

  if (action === "request") {
    const result = await callRpc<{
      matched: boolean;
      mode: "approval" | "email_code";
      status?: string;
      created?: boolean;
      request_id?: string;
      full_name?: string | null;
      registration_number?: string | null;
      promotion_number?: number | null;
    }>(serviceKey, "svc_request_graduate_password_reset", {
      _promotion_id: promotionId,
      _registration: registration,
      _email: email,
    });
    if (!result.ok || !result.data)
      return noStore({ error: "خدمة الاستعادة غير متاحة مؤقتًا." }, 503);
    const data = result.data;
    if (!data.matched) return identityError();

    if (data.mode === "email_code") {
      /* رمز التحقق يُرسل عبر Supabase Auth (قالب Magic Link يجب أن يتضمن {{ .Token }}). */
      const otp = await fetch(`${SUPABASE_URL}/auth/v1/otp`, {
        method: "POST",
        headers: { apikey: SUPABASE_ANON_KEY, "content-type": "application/json" },
        body: JSON.stringify({ email, create_user: false }),
        cache: "no-store",
      }).catch(() => null);
      if (otp && otp.status === 429)
        return noStore({ error: "طلبات كثيرة. انتظر دقيقة ثم أعد المحاولة." }, 429);
      if (!otp || !otp.ok)
        return noStore({ error: "تعذر إرسال رمز التحقق مؤقتًا. أعد المحاولة بعد قليل." }, 503);
      return noStore({ ok: true, mode: "email_code", status: "code_sent" });
    }

    if (data.status === "throttled")
      return noStore(
        { error: "تجاوزت الحد اليومي لطلبات الاستعادة. حاول غدًا أو تواصل مع الإدارة." },
        429,
      );

    if (data.created) {
      const subs = await platformAdminSubscriptions(serviceKey);
      await pushToSubscriptions(request, serviceKey, subs, (french) => ({
        id: data.request_id ?? "",
        url: "/site/index.html?reset-requests=1",
        title: french
          ? "Demande de réinitialisation du mot de passe"
          : "طلب إعادة تعيين كلمة المرور",
        body: french
          ? `${data.full_name || "Un diplômé"} (${data.registration_number || ""}) demande la réinitialisation de son mot de passe.`
          : `${data.full_name || "خريج"} — ${data.registration_number || ""} (الدفعة ${data.promotion_number ?? ""}) يطلب إعادة تعيين كلمة المرور.`,
      }));
    }
    return noStore({ ok: true, mode: "approval", status: data.status ?? "pending" });
  }

  if (action === "complete") {
    const password = String(body.password ?? "");
    if (password.length < 8 || password.length > 128)
      return noStore({ error: "استخدم كلمة مرور من 8 أحرف على الأقل." }, 400);
    const consumed = await callRpc<string | null>(
      serviceKey,
      "svc_consume_graduate_password_reset",
      {
        _promotion_id: promotionId,
        _registration: registration,
        _email: email,
      },
    );
    if (!consumed.ok) return noStore({ error: "خدمة الاستعادة غير متاحة مؤقتًا." }, 503);
    const userId = consumed.data;
    if (!userId || !UUID_RE.test(userId))
      return noStore(
        { error: "لا توجد موافقة سارية على هذا الطلب. أرسل طلبًا جديدًا أو انتظر قرار المشرف." },
        403,
      );
    const update = await fetch(
      `${SUPABASE_URL}/auth/v1/admin/users/${encodeURIComponent(userId)}`,
      {
        method: "PUT",
        headers: svcHeaders(serviceKey),
        body: JSON.stringify({ password, email_confirm: true }),
        cache: "no-store",
      },
    ).catch(() => null);
    if (!update || !update.ok)
      return noStore(
        { error: "تعذر حفظ كلمة المرور. تواصل مع المشرف الرئيسي ليعيد الموافقة." },
        502,
      );
    return noStore({ ok: true, message: "تم تغيير كلمة المرور بنجاح. يمكنك تسجيل الدخول الآن." });
  }

  return noStore({ error: "INVALID_ACTION" }, 400);
}

export const Route = createFileRoute("/api/public/graduate-password-reset")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        if (Number(request.headers.get("content-length") ?? 0) > 8192)
          return noStore({ error: "حجم الطلب أكبر من المسموح." }, 413);
        if (rateLimited(request, 80, "all"))
          return noStore({ error: "محاولات كثيرة. انتظر قليلاً ثم أعد المحاولة." }, 429);
        let body: Body;
        try {
          body = (await request.json()) as Body;
        } catch {
          return noStore({ error: "بيانات الطلب غير صالحة." }, 400);
        }
        if (String(body.website ?? "").trim()) return noStore(GENERIC_RESPONSE);

        const action = String(body.action ?? "").trim();
        if (action) {
          if (!PASSWORD_ACTIONS.has(action)) return noStore({ error: "INVALID_ACTION" }, 400);
          if ((action === "request" || action === "complete") && rateLimited(request, 12, "act"))
            return noStore({ error: "محاولات كثيرة. انتظر قليلاً ثم أعد المحاولة." }, 429);
          const key = serverEnv("SUPABASE_SERVICE_ROLE_KEY") ?? serverEnv("SUPABASE_SERVICE_KEY");
          if (!key) return noStore({ error: "خدمة الاستعادة غير متاحة مؤقتًا." }, 503);
          return handlePasswordAction(request, action, body, key);
        }

        if (rateLimited(request, 5, "legacy"))
          return noStore({ error: "محاولات كثيرة. انتظر قليلاً ثم أعد المحاولة." }, 429);
        const email = String(body.email ?? "")
          .trim()
          .toLowerCase();
        const registration = String(body.registration_number ?? "")
          .trim()
          .toUpperCase();
        const promotionId = String(body.promotion_id ?? "").trim();
        if (
          !EMAIL_RE.test(email) ||
          registration.length < 1 ||
          registration.length > 40 ||
          !UUID_RE.test(promotionId)
        ) {
          return noStore(GENERIC_RESPONSE);
        }

        const serviceKey =
          serverEnv("SUPABASE_SERVICE_ROLE_KEY") ?? serverEnv("SUPABASE_SERVICE_KEY");
        if (!serviceKey) return noStore({ error: "خدمة الاستعادة غير متاحة مؤقتًا." }, 503);
        const adminHeaders = {
          apikey: serviceKey,
          Authorization: `Bearer ${serviceKey}`,
          "content-type": "application/json",
        };
        const promoResponse = await fetch(
          `${SUPABASE_URL}/rest/v1/promotions?select=id,domain&id=eq.${encodeURIComponent(promotionId)}&limit=1`,
          { headers: adminHeaders, cache: "no-store" },
        );
        if (!promoResponse.ok) return noStore({ error: "خدمة الاستعادة غير متاحة مؤقتًا." }, 503);
        const promotions = (await promoResponse.json()) as Promotion[];
        const promotion = promotions[0];
        if (!promotion) return noStore(GENERIC_RESPONSE);

        const origin = request.headers.get("origin");
        let redirectTo: string | undefined;
        if (origin) {
          let parsed: URL;
          try {
            parsed = new URL(origin);
          } catch {
            return noStore({ error: "مصدر الطلب غير صالح." }, 403);
          }
          const allowedDomain =
            String(promotion.domain ?? "")
              .toLowerCase()
              .replace(/^https?:\/\//, "")
              .split("/")[0]
              ?.split(":")[0] ?? "";
          if (
            !PLATFORM_HOSTS.has(parsed.hostname.toLowerCase()) &&
            parsed.hostname.toLowerCase() !== allowedDomain
          )
            return noStore({ error: "لا يمكن تنفيذ الطلب من هذا النطاق." }, 403);
          redirectTo = new URL("/site/index.html?graduate=1", parsed.origin).toString();
        }

        const resolveResponse = await fetch(
          `${SUPABASE_URL}/rest/v1/rpc/resolve_graduate_password_reset`,
          {
            method: "POST",
            headers: adminHeaders,
            body: JSON.stringify({
              _promotion_id: promotionId,
              _registration_number: registration,
            }),
            cache: "no-store",
          },
        );
        if (!resolveResponse.ok) return noStore({ error: "خدمة الاستعادة غير متاحة مؤقتًا." }, 503);
        const userId = (await resolveResponse.json()) as string | null;
        if (!userId || !UUID_RE.test(userId)) return noStore(GENERIC_RESPONSE);

        const userResponse = await fetch(
          `${SUPABASE_URL}/auth/v1/admin/users/${encodeURIComponent(userId)}`,
          { headers: adminHeaders, cache: "no-store" },
        );
        if (!userResponse.ok) return noStore({ error: "خدمة الاستعادة غير متاحة مؤقتًا." }, 503);
        const user = (await userResponse.json()) as AuthUserResponse;
        const registeredEmail = String(user.email ?? user.user?.email ?? "")
          .trim()
          .toLowerCase();
        if (!registeredEmail || registeredEmail !== email) return noStore(GENERIC_RESPONSE);

        const recoveryUrl = new URL(`${SUPABASE_URL}/auth/v1/recover`);
        if (redirectTo) recoveryUrl.searchParams.set("redirect_to", redirectTo);
        let recoveryResponse = await fetch(recoveryUrl.toString(), {
          method: "POST",
          headers: { apikey: SUPABASE_ANON_KEY, "content-type": "application/json" },
          body: JSON.stringify({ email: registeredEmail }),
          cache: "no-store",
        });
        if (recoveryResponse.status === 429)
          return noStore({ error: "طلبات كثيرة. انتظر قبل إعادة المحاولة." }, 429);
        if (!recoveryResponse.ok && redirectTo && recoveryResponse.status < 500) {
          recoveryResponse = await fetch(`${SUPABASE_URL}/auth/v1/recover`, {
            method: "POST",
            headers: { apikey: SUPABASE_ANON_KEY, "content-type": "application/json" },
            body: JSON.stringify({ email: registeredEmail }),
            cache: "no-store",
          });
        }
        if (recoveryResponse.status === 429)
          return noStore({ error: "طلبات كثيرة. انتظر قبل إعادة المحاولة." }, 429);
        if (!recoveryResponse.ok && recoveryResponse.status >= 500)
          return noStore({ error: "تعذر إرسال رابط الاستعادة مؤقتًا." }, 503);
        return noStore(GENERIC_RESPONSE);
      },
    },
  },
});
