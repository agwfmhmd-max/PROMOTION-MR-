(() => {
  "use strict";
  const pendingCleanup = new Map();
  const PRIVATE_REFERENCE =
    /^cloudinary:authenticated:(image|raw):[A-Za-z0-9_/-]+\.(jpg|jpeg|png|webp|pdf)$/i;

  async function request(path, token, body) {
    const response = await fetch(path, {
      method: "POST",
      headers: { "content-type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(body || {}),
      cache: "no-store",
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `HTTP_${response.status}`);
    return data;
  }

  async function upload({
    token,
    category,
    promotionId,
    entityId = null,
    institutionId = null,
    file,
  }) {
    if (!token || !(file instanceof File) || !file.size) throw new Error("AUTH_OR_FILE_REQUIRED");
    const form = new FormData();
    form.append("file", file);
    form.append("category", category);
    if (promotionId) form.append("promotion_id", promotionId);
    if (entityId) form.append("entity_id", entityId);
    if (institutionId) form.append("institution_id", institutionId);
    const response = await fetch("/api/public/media/upload", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: form,
      cache: "no-store",
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.reference)
      throw new Error(result.error || `HTTP_${response.status}`);
    if (result.cleanup_token)
      pendingCleanup.set(result.reference, {
        token: result.cleanup_token,
        publicId: result.public_id,
        resourceType: result.resource_type,
        deliveryType: result.delivery_type,
      });
    return {
      reference: result.reference,
      cleanupToken: result.cleanup_token || null,
      publicId: result.public_id,
    };
  }

  function keep(reference) {
    pendingCleanup.delete(reference);
  }

  async function cleanup({ token, reference, cleanupToken = null }) {
    const pending = pendingCleanup.get(reference);
    const capability = cleanupToken || pending?.token;
    if (!capability || !token || (!pending && !cleanupToken)) return false;
    try {
      const result = await request("/api/public/media/cleanup", token, {
        reference,
        public_id: pending?.publicId,
        resource_type: pending?.resourceType,
        delivery_type: pending?.deliveryType,
        cleanup_token: capability,
      });
      pendingCleanup.delete(reference);
      return result.deleted === true;
    } catch (error) {
      console.warn("[PROMO MR] Cloudinary cleanup failed", error);
      return false;
    }
  }

  async function objectUrl({ token, reference, promotionId }) {
    if (!token || !PRIVATE_REFERENCE.test(reference || ""))
      throw new Error("PRIVATE_MEDIA_REFERENCE_REQUIRED");
    const response = await fetch("/api/public/media/asset", {
      method: "POST",
      headers: { "content-type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ reference, promotion_id: promotionId }),
      cache: "no-store",
    });
    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw new Error(error.error || `HTTP_${response.status}`);
    }
    return URL.createObjectURL(await response.blob());
  }

  window.PromoCloudinaryMedia = Object.freeze({
    upload,
    cleanup,
    keep,
    objectUrl,
    isPrivateReference: (value) => PRIVATE_REFERENCE.test(value || ""),
  });
})();
