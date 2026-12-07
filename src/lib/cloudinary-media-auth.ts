import { SUPABASE_ANON_KEY, SUPABASE_URL } from "@/lib/iscae-config";

export async function mediaSelect<T>(
  token: string,
  table: string,
  query: Record<string, string>,
): Promise<T[] | null> {
  const url = new URL(`${SUPABASE_URL}/rest/v1/${table}`);
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
  const response = await fetch(url, {
    headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${token}` },
    cache: "no-store",
  });
  if (!response.ok) return null;
  return (await response.json()) as T[];
}

export async function mediaRpc<T>(
  token: string,
  functionName: string,
  args: Record<string, unknown>,
): Promise<T | null> {
  const response = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${encodeURIComponent(functionName)}`, {
    method: "POST",
    headers: {
      apikey: SUPABASE_ANON_KEY,
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(args),
    cache: "no-store",
  });
  if (!response.ok) return null;
  return (await response.json()) as T;
}

export async function hasGraduateAccount(
  token: string,
  userId: string,
  promotionId: string,
): Promise<string | null> {
  const rows = await mediaSelect<{ id: string }>(token, "graduate_accounts", {
    select: "id",
    user_id: `eq.${userId}`,
    promotion_id: `eq.${promotionId}`,
    limit: "2",
  });
  if (!rows || rows.length !== 1) return null;
  return rows[0]?.id ?? null;
}

export async function canManageMediaRole(
  token: string,
  promotionId: string,
  roles: string[],
): Promise<boolean> {
  return (
    (await mediaRpc<boolean>(token, "mp_feature_admin", {
      _promotion_id: promotionId,
      _roles: roles,
    })) === true
  );
}

export async function isMediaPlatformAdmin(token: string): Promise<boolean> {
  return (await mediaRpc<boolean>(token, "is_platform_admin", {})) === true;
}
