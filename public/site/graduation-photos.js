// Developer: Mohamed Dah Agove
(() => {
  "use strict";

  const CONSENT_VERSION = "graduation-face-consent-v1";
  const MAX_FILES = 500;
  const MAX_FILE_SIZE = 25 * 1024 * 1024;
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  let modelsPromise = null;
  let activeCameraDialog = null;
  const graduateMountPromises = new WeakMap();
  const GALLERY_REFRESH_INTERVAL_MS = 15000;

  const tr = (bridge, ar, fr) =>
    String(bridge?.lang || bridge?.state?.lang || document.documentElement.lang || "")
      .toLowerCase()
      .startsWith("fr")
      ? fr
      : ar;
  const esc = (value) =>
    String(value ?? "").replace(
      /[&<>"']/g,
      (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
    );
  const notify = (bridge, message, kind = "info") => bridge?.toast?.(message, kind);
  const enabled = (bridge) => bridge?.state?.promo?.graduation_photos_enabled === true;

  function waitForBridge(tries = 80) {
    const bridge = window.PromoMRFeatureBridge;
    if (bridge?.db && bridge?.tenant?.id) return start(bridge);
    if (tries > 0) window.setTimeout(() => waitForBridge(tries - 1), 250);
  }

  async function currentSession(bridge) {
    const { data, error } = await bridge.db.auth.getSession();
    if (error) throw error;
    return data?.session || null;
  }

  async function rpc(bridge, name, args) {
    const { data, error } = await bridge.db.rpc(name, args);
    if (error) throw error;
    return data;
  }

  async function apiPost(bridge, path, payload) {
    const session = await currentSession(bridge);
    if (!session?.access_token) throw new Error("AUTH_REQUIRED");
    const response = await fetch(path, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        Authorization: `Bearer ${session.access_token}`,
      },
      body: JSON.stringify(payload),
      cache: "no-store",
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(result.error || `HTTP_${response.status}`);
      Object.assign(error, result, { httpStatus: response.status });
      throw error;
    }
    return result;
  }

  function pushDeliveryMessage(bridge, result) {
    if (result?.delivery === "duplicate" || result?.duplicate === true) {
      return tr(
        bridge,
        "منع النظام إعادة إرسال الإشعار المكرر؛ يبقى الإشعار المسجل متاحاً داخل المنصة.",
        "Le système a empêché le renvoi du doublon ; la notification enregistrée reste disponible dans la plateforme.",
      );
    }
    if (Number(result?.sent) > 0 && Number(result?.failed) > 0) {
      return tr(
        bridge,
        "أُرسل Push لبعض الأجهزة فقط؛ قد يفشل الوصول أو لا يكون متاحاً على بقية الأجهزة.",
        "Push envoyé à certains appareils seulement ; la livraison peut échouer ou ne pas être disponible sur les autres.",
      );
    }
    if (Number(result?.sent) > 0) {
      return tr(
        bridge,
        "أُرسل Push إلى جهاز مشترك واحد على الأقل؛ يعتمد ظهوره على المتصفح ونظام التشغيل.",
        "Une notification push a été envoyée à au moins un appareil abonné ; son affichage dépend du navigateur et du système.",
      );
    }
    if (result?.delivery === "no_subscription" || Number(result?.total) === 0) {
      return tr(
        bridge,
        "لم يُرسل Push: لا يوجد جهاز مشترك نشط. بقي الإشعار محفوظاً داخل مساحة الخريج.",
        "Aucun Push envoyé : aucun appareil abonné actif. La notification reste enregistrée dans l’espace diplômé.",
      );
    }
    if (result?.delivery === "expired_subscription" || Number(result?.removed) > 0) {
      return tr(
        bridge,
        "لم يُسلّم Push لأن الاشتراك المسجل منتهي أو غير متاح؛ بقي الإشعار محفوظاً داخل المنصة.",
        "Push non livré : l’abonnement enregistré a expiré ou n’est pas disponible. La notification reste dans la plateforme.",
      );
    }
    if (result?.delivery === "failed" || Number(result?.failed) > 0) {
      return tr(
        bridge,
        "فشل إرسال Push إلى الأجهزة المسجلة؛ بقي الإشعار محفوظاً داخل مساحة الخريج.",
        "L’envoi Push aux appareils enregistrés a échoué ; la notification reste dans l’espace diplômé.",
      );
    }
    if (result?.delivery === "configuration_error") {
      return tr(
        bridge,
        "إعداد خدمة Push غير مكتمل؛ بقي الإشعار محفوظاً داخل مساحة الخريج.",
        "La configuration Push est incomplète ; la notification reste dans l’espace diplômé.",
      );
    }
    return tr(
      bridge,
      "تعذر تأكيد تسليم Push؛ بقي الإشعار محفوظاً داخل مساحة الخريج.",
      "La livraison Push n’a pas pu être confirmée ; la notification reste dans l’espace diplômé.",
    );
  }

  function cleanupResultMessage(bridge, result) {
    if (Number(result?.recording_failed) > 0) {
      return tr(
        bridge,
        `أُنجزت بعض عمليات التنظيف لكن تعذر حفظ سجلها؛ ستصبح إعادة المطالبة ممكنة بعد ${Math.ceil(Number(result.recovery_after_seconds || 900) / 60)} دقيقة.`,
        `Certaines opérations de nettoyage ont été effectuées, mais leur journal n’a pas été enregistré ; une nouvelle tentative sera possible dans ${Math.ceil(Number(result.recovery_after_seconds || 900) / 60)} minutes.`,
      );
    }
    if (Number(result?.failed) > 0) {
      return tr(
        bridge,
        `تعذر حذف ${Number(result.failed)} صورة غير مطابقة؛ سُجل الفشل ويمكن إعادة المحاولة.`,
        `${Number(result.failed)} photo(s) non correspondante(s) n’ont pas pu être supprimées ; l’échec est enregistré et une nouvelle tentative est possible.`,
      );
    }
    if (result?.claimed === 0) {
      if (Number(result?.state?.processing) > 0) {
        return tr(
          bridge,
          "ما زالت محاولة تنظيف جارية لهذه الدفعة. ستُتاح إعادة المطالبة تلقائياً بعد مهلة الاسترداد إذا انقطع التنفيذ.",
          "Une tentative de nettoyage est toujours en cours pour ce lot. Une nouvelle prise en charge sera possible après le délai de récupération si le traitement s’interrompt.",
        );
      }
      if (Number(result?.state?.pending) > 0 || Number(result?.state?.failed) > 0) {
        return tr(
          bridge,
          "تعذر بدء محاولة جديدة الآن؛ توجد صور معلّقة أو فاشلة وستبقى قابلة لإعادة المحاولة.",
          "Une nouvelle tentative n’a pas pu démarrer ; des photos restent en attente ou en échec et pourront être réessayées.",
        );
      }
      if (result?.complete === true) {
        return tr(
          bridge,
          "اكتمل تنظيف الصور المؤهلة لهذه الدفعة؛ لم تعد هناك صور معلّقة أو فاشلة.",
          "Le nettoyage des photos éligibles de ce lot est terminé ; il ne reste aucune photo en attente ou en échec.",
        );
      }
      return tr(
        bridge,
        "لا توجد صورة قابلة للتنظيف الآن؛ ربما اكتمل التنظيف أو توجد محاولة جارية. أعد المحاولة لاحقاً إذا استمرت الحالة.",
        "Aucune photo n’est actuellement disponible pour le nettoyage ; le nettoyage peut être terminé ou une tentative est en cours. Réessayez plus tard si nécessaire.",
      );
    }
    const errorCode = result?.error || result?.message;
    if (errorCode && result?.claimed === undefined) {
      return tr(
        bridge,
        `تعذر تنفيذ التنظيف (${errorCode}). لم يتم تأكيد حذف الصور.`,
        `Le nettoyage n’a pas pu être exécuté (${errorCode}). La suppression des photos n’a pas été confirmée.`,
      );
    }
    if (result?.complete === false) {
      const remaining =
        Number(result?.state?.pending || 0) +
        Number(result?.state?.processing || 0) +
        Number(result?.state?.failed || 0);
      return tr(
        bridge,
        `عولجت هذه المحاولة: حُذف ${Number(result?.deleted || 0)} أصل، وكان ${Number(result?.not_found || 0)} غير موجود. ما زال ${remaining} من الصور المؤهلة معلّقاً أو قيد المعالجة أو فاشلاً؛ أعد المحاولة لاحقاً لإكمالها.`,
        `Tentative traitée : ${Number(result?.deleted || 0)} ressource(s) supprimée(s), ${Number(result?.not_found || 0)} déjà absente(s). ${remaining} photo(s) éligible(s) restent en attente, en cours ou en échec ; réessayez plus tard pour terminer.`,
      );
    }
    if (result?.complete === null || result?.state_unavailable === true) {
      return tr(
        bridge,
        `عولجت هذه المحاولة: حُذف ${Number(result?.deleted || 0)} أصل، وكان ${Number(result?.not_found || 0)} غير موجود. تعذر التحقق من حالة بقية الطابور؛ أعد المحاولة للتحقق أو الاستكمال.`,
        `Tentative traitée : ${Number(result?.deleted || 0)} ressource(s) supprimée(s), ${Number(result?.not_found || 0)} déjà absente(s). L’état du reste de la file n’a pas pu être vérifié ; réessayez pour vérifier ou continuer.`,
      );
    }
    return tr(
      bridge,
      `اكتمل التنظيف: حُذف ${Number(result?.deleted || 0)} أصل، وكان ${Number(result?.not_found || 0)} غير موجود مسبقاً.`,
      `Nettoyage terminé : ${Number(result?.deleted || 0)} ressource(s) supprimée(s) ; ${Number(result?.not_found || 0)} était/étaient déjà absente(s).`,
    );
  }

  function renderGraduateGallery(bridge, list, photos) {
    if (!list) return;
    const rows = Array.isArray(photos) ? photos : [];
    const signature = rows.map((photo) => String(photo?.photo_id || "")).join("|");
    if (list.dataset.photoLoaded === "true" && list.dataset.photoSignature === signature) return;
    list.dataset.photoSignature = signature;
    list.dataset.photoLoaded = "true";
    list.replaceChildren();
    if (!rows.length) {
      const empty = document.createElement("p");
      empty.className = "graduate-muted";
      empty.textContent = tr(
        bridge,
        "لا توجد صور منشورة مؤكدة لك بعد. تظهر الصور بعد اكتمال الدفعة واعتماد المطابقة؛ المطابقات غير المؤكدة تنتظر المراجعة. إذا سُجل قالبك بعد معالجة دفعة منشورة، اطلب من مسؤول الألبوم إعادة فحص صورها.",
        "Aucune photo publiée et confirmée pour le moment. Les photos apparaissent après la fin du lot et la confirmation de la correspondance ; les correspondances incertaines restent en attente de vérification. Si votre modèle a été enregistré après le traitement d’un lot publié, demandez au responsable de l’album de réexaminer ses photos.",
      );
      list.appendChild(empty);
      return;
    }
    let cursor = 0;
    const gallery = document.createElement("div");
    gallery.className = "graduation-gallery";
    list.appendChild(gallery);
    const more = document.createElement("button");
    more.type = "button";
    more.className = "btn btn-ghost btn-sm";
    const loadPage = async () => {
      if (more.disabled || !list.isConnected || list.dataset.photoSignature !== signature) return;
      more.disabled = true;
      const page = rows.slice(cursor, cursor + 24);
      cursor += page.length;
      const entries = await Promise.all(
        page.map(async (photo) => {
          try {
            const asset = await apiPost(bridge, "/api/public/graduate-photos/asset", {
              promotion_id: bridge.tenant.id,
              photo_id: photo.photo_id,
            });
            return { photo, url: asset.url };
          } catch (_) {
            return { photo, url: "" };
          }
        }),
      );
      if (!list.isConnected || list.dataset.photoSignature !== signature) return;
      for (const { photo, url } of entries) {
        const item = document.createElement("article");
        item.className = "graduation-gallery-item";
        item.dataset.photoId = String(photo.photo_id || "");
        if (!url) {
          const failed = document.createElement("p");
          failed.className = "graduate-muted";
          failed.textContent = tr(
            bridge,
            "تعذر تحميل هذه الصورة الآن.",
            "Impossible de charger cette photo pour le moment.",
          );
          item.appendChild(failed);
          gallery.appendChild(item);
          continue;
        }
        const image = document.createElement("img");
        image.loading = "lazy";
        image.alt = tr(bridge, "صورة تخرج مؤكدة", "Photo de fin d’études confirmée");
        image.src = url;
        const link = document.createElement("a");
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.href = url;
        link.textContent = tr(bridge, "فتح / تنزيل الصورة", "Ouvrir / télécharger");
        item.append(image, link);
        gallery.appendChild(item);
      }
      if (cursor < rows.length) {
        more.disabled = false;
        more.textContent = `${tr(bridge, "تحميل صور إضافية", "Charger plus de photos")} (${rows.length - cursor})`;
      } else more.remove();
    };
    more.textContent = `${tr(bridge, "تحميل صور إضافية", "Charger plus de photos")} (${rows.length})`;
    more.addEventListener("click", () => {
      void loadPage();
    });
    list.appendChild(more);
    void loadPage();
  }

  async function refreshGraduatePhotosOnly(bridge, root) {
    const list = root.querySelector("#graduateGraduationGallery");
    if (!list || !root.isConnected) return;
    try {
      const photos = await rpc(bridge, "get_my_graduation_photos", {
        _promotion_id: bridge.tenant.id,
      });
      if (list.isConnected) renderGraduateGallery(bridge, list, photos);
    } catch (error) {
      console.warn("[PROMO MR] published graduation photos could not be refreshed", error);
      if (list.isConnected && list.dataset.photoLoaded !== "true") {
        list.textContent = tr(
          bridge,
          "تعذر تحميل الصور المنشورة الآن. ستتم إعادة المحاولة تلقائياً.",
          "Impossible de charger les photos publiées. Une nouvelle tentative sera effectuée automatiquement.",
        );
      }
    }
  }

  function watchGraduatePhotos(bridge, root, card, userId) {
    let stopped = false;
    let refreshing = false;
    let channel = null;
    const cleanup = () => {
      if (stopped) return;
      stopped = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("focus", onWindowFocus);
      observer.disconnect();
      if (channel) {
        try {
          bridge.db.removeChannel(channel);
        } catch (_) {}
      }
    };
    const refresh = async () => {
      if (
        stopped ||
        refreshing ||
        document.hidden ||
        !card.isConnected ||
        !root.isConnected ||
        !enabled(bridge)
      )
        return;
      refreshing = true;
      try {
        await refreshGraduatePhotosOnly(bridge, root);
      } finally {
        refreshing = false;
      }
    };
    const onVisibilityChange = () => {
      if (!document.hidden) void refresh();
    };
    const onWindowFocus = () => {
      void refresh();
    };
    const timer = window.setInterval(() => {
      void refresh();
    }, GALLERY_REFRESH_INTERVAL_MS);
    const observer = new MutationObserver(() => {
      if (!card.isConnected || !root.isConnected) cleanup();
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("focus", onWindowFocus);
    try {
      channel = bridge.db
        .channel(`graduation-gallery-${bridge.tenant.id}-${userId}`)
        .on(
          "postgres_changes",
          {
            event: "INSERT",
            schema: "public",
            table: "graduate_notifications",
            filter: `promotion_id=eq.${bridge.tenant.id}`,
          },
          (payload) => {
            const notice = payload?.new;
            if (notice?.user_id === userId && String(notice.url || "").includes("graduation-"))
              void refresh();
          },
        )
        .subscribe((status) => {
          if (status === "CHANNEL_ERROR" || status === "TIMED_OUT")
            console.warn(
              "[PROMO MR] graduation gallery realtime unavailable; polling fallback enabled",
            );
        });
    } catch (error) {
      console.warn("[PROMO MR] graduation gallery realtime subscription unavailable", error);
    }
    card._graduateGalleryCleanup = cleanup;
  }

  function style() {
    if (document.getElementById("graduation-photos-style")) return;
    const node = document.createElement("style");
    node.id = "graduation-photos-style";
    node.textContent = `
      .graduation-photo-card{grid-column:1/-1;border-color:color-mix(in srgb,var(--accent,#c5a253) 55%,var(--stroke))!important;background:linear-gradient(145deg,var(--surface-solid),var(--violet-50))!important}
      .graduation-photo-video{display:block;width:min(100%,520px);max-height:55vh;margin:12px auto;border-radius:16px;background:#101827;object-fit:cover;transform:scaleX(-1)}
      .graduation-gallery{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:12px;margin-top:12px}
      .graduation-gallery-item{min-width:0;padding:8px;border:1px solid var(--stroke);border-radius:14px;background:var(--surface-solid)}
      .graduation-gallery-item img{display:block;width:100%;height:130px;object-fit:cover;border-radius:9px;background:#e8edf2}
      .graduation-gallery-item a{display:block;margin-top:7px;text-align:center;font-size:12px;font-weight:800;color:var(--primary)}
      .graduation-upload-list,.graduation-review-list,.graduation-batch-list{display:grid;gap:8px;margin-top:12px}
      .graduation-upload-row,.graduation-review-row,.graduation-batch-row{padding:11px;border:1px solid var(--stroke);border-radius:12px;background:var(--bg);overflow-wrap:anywhere}
      .graduation-upload-row progress{width:100%;height:9px;margin-top:6px;accent-color:var(--primary)}
      .graduation-progress{height:9px;overflow:hidden;border-radius:99px;background:var(--stroke)}
      .graduation-progress>span{display:block;height:100%;background:linear-gradient(90deg,#157c64,#c5a253);transition:width .2s}
      .graduation-status-line{min-height:1.5em;margin-top:8px;color:var(--muted);font-size:12px}
      .graduation-consent{display:flex!important;gap:10px;align-items:flex-start;padding:12px;border:1px solid var(--stroke);border-radius:12px;background:var(--bg)}
      .graduation-consent input{width:20px;height:20px;flex:none;margin-top:3px}
      @media(max-width:560px){.graduation-gallery{grid-template-columns:repeat(2,minmax(0,1fr))}}
    `;
    document.head.appendChild(node);
  }

  async function loadFaceModels() {
    if (!window.faceapi && window.__pmLoadScript) {
      try {
        await window.__pmLoadScript(window.__pmLibs.face);
      } catch (_) {}
    }
    if (!window.faceapi) throw new Error("FACE_LIBRARY_UNAVAILABLE");
    if (!modelsPromise)
      modelsPromise = Promise.all([
        window.faceapi.nets.tinyFaceDetector.loadFromUri("/site/models"),
        window.faceapi.nets.faceLandmark68Net.loadFromUri("/site/models"),
        window.faceapi.nets.faceRecognitionNet.loadFromUri("/site/models"),
      ]);
    await modelsPromise;
  }

  function openPhotoDialog(bridge, html, className = "") {
    const root = bridge.openModal(
      `<div class="modal graduate-modal ${className}" dir="${tr(bridge, "rtl", "ltr")}" lang="${tr(bridge, "ar", "fr")}">${html}</div>`,
    );
    root
      .querySelectorAll("[data-photo-close]")
      .forEach((button) => button.addEventListener("click", () => root.remove()));
    return root;
  }

  async function refreshGraduateCard(bridge, root, accountId) {
    if (!enabled(bridge) || !root.isConnected) return;
    const promotionId = bridge.tenant.id;
    const [profileResult, photosResult] = await Promise.allSettled([
      rpc(bridge, "get_my_graduation_face_profile", { _promotion_id: promotionId }),
      rpc(bridge, "get_my_graduation_photos", { _promotion_id: promotionId }),
    ]);
    const panel = root.querySelector("#graduateFaceProfileStatus");
    const list = root.querySelector("#graduateGraduationGallery");
    const controls = root.querySelector("#graduateFaceControls");
    if (!panel || !list || !controls) return;
    if (profileResult.status === "fulfilled") {
      const profile = profileResult.value;
      const enrolled = profile?.enrolled === true;
      panel.textContent = enrolled
        ? tr(
            bridge,
            `قالب وجهك محفوظ بموافقتك منذ ${new Date(profile.consented_at).toLocaleDateString("ar")}. لا تظهر هنا إلا صور الدفعات المكتملة والمطابقات المؤكدة؛ وتُحدّث النتائج تلقائياً بعد النشر أو المراجعة.`,
            `Votre modèle facial est enregistré avec votre consentement depuis le ${new Date(profile.consented_at).toLocaleDateString("fr-FR")}. Seules les photos des lots terminés et les correspondances confirmées s’affichent ici ; les résultats sont actualisés automatiquement après publication ou vérification.`,
          )
        : tr(
            bridge,
            "لم تسجل قالب وجهك بعد. التسجيل اختياري.",
            "Vous n’avez pas encore enregistré votre modèle facial. L’inscription est facultative.",
          );
      controls.innerHTML = enrolled
        ? `<button type="button" class="btn btn-ghost btn-sm" data-face-enroll>${tr(bridge, "تحديث قالب الوجه", "Mettre à jour le modèle facial")}</button>`
        : `<button type="button" class="btn btn-primary btn-sm" data-face-enroll>${tr(bridge, "فتح الكاميرا وتسجيل الوجه", "Ouvrir la caméra et enregistrer le visage")}</button>`;
      controls
        .querySelector("[data-face-enroll]")
        ?.addEventListener("click", () => openConsentCamera(bridge, root, accountId));
    } else {
      console.warn("[PROMO MR] graduation face profile could not be loaded", profileResult.reason);
      panel.textContent = tr(
        bridge,
        "تعذر التحقق من حالة قالب الوجه الآن. ستتم إعادة المحاولة عند تحديث الصفحة.",
        "Impossible de vérifier le modèle facial pour le moment. Réessayez en actualisant la page.",
      );
      controls.replaceChildren();
    }
    if (photosResult.status === "fulfilled")
      renderGraduateGallery(bridge, list, photosResult.value);
    else {
      console.warn("[PROMO MR] graduation photos could not be loaded", photosResult.reason);
      if (list.dataset.photoLoaded !== "true") {
        list.textContent = tr(
          bridge,
          "تعذر تحميل الصور المنشورة الآن. ستتم إعادة المحاولة تلقائياً.",
          "Impossible de charger les photos publiées. Une nouvelle tentative sera effectuée automatiquement.",
        );
      }
    }
    if (
      new URLSearchParams(location.search).has("graduation-batch") ||
      new URLSearchParams(location.search).has("graduation-review")
    ) {
      root.scrollIntoView({ block: "center", behavior: "smooth" });
    }
  }

  async function openConsentCamera(bridge, parent, accountId) {
    const root = openPhotoDialog(
      bridge,
      `<div class="modal-head"><h3>${tr(bridge, "تسجيل قالب الوجه بموافقة صريحة", "Enregistrer le modèle facial avec consentement")}</h3><button class="icon-btn" data-photo-close aria-label="${tr(bridge, "إغلاق", "Fermer")}">×</button></div>
      <div class="modal-body"><p class="graduate-muted">${tr(bridge, "يُستخدم القالب لمطابقة صور التخرج داخل دفعتك فقط. لا تُحفظ صورة الكاميرا ولا تُرفع؛ يُرسل واصف رقمي فقط. التسجيل اختياري، ويمكنك تحديث القالب لاحقاً بموافقة جديدة. المطابقة الآلية ليست مضمونة تماماً.", "Le modèle sert uniquement à rechercher vos photos dans votre promotion. La photo de la caméra n’est ni enregistrée ni téléversée ; seul un descripteur numérique est transmis. L’inscription est facultative et le modèle peut être mis à jour avec un nouveau consentement. La reconnaissance automatique n’est pas infaillible.")}</p>
      <label class="graduation-consent"><input id="graduationFaceConsent" type="checkbox"><span>${tr(bridge, "أوافق على معالجة قالب وجهي لمطابقة صور التخرج وفق الشرح أعلاه.", "Je consens au traitement de mon modèle facial pour rechercher mes photos de fin d’études, comme expliqué ci-dessus.")}</span></label>
      <video id="graduationFaceVideo" class="graduation-photo-video" playsinline muted></video><p id="graduationFaceStatus" class="graduation-status-line" aria-live="polite"></p>
      <div class="graduate-actions"><button type="button" class="btn btn-ghost" id="graduationCameraStart">${tr(bridge, "السماح بالكاميرا", "Autoriser la caméra")}</button><button type="button" class="btn btn-primary" id="graduationFaceCapture" disabled>${tr(bridge, "استخراج القالب وحفظه", "Extraire et enregistrer le modèle")}</button><button type="button" class="btn btn-ghost" data-photo-close>${tr(bridge, "إلغاء", "Annuler")}</button></div></div>`,
      "graduation-face-dialog",
    );
    const video = root.querySelector("#graduationFaceVideo");
    const status = root.querySelector("#graduationFaceStatus");
    const start = root.querySelector("#graduationCameraStart");
    const capture = root.querySelector("#graduationFaceCapture");
    const consent = root.querySelector("#graduationFaceConsent");
    let stream = null;
    let cameraCancelled = false;
    let cameraOpening = false;
    const stop = () => {
      stream?.getTracks().forEach((track) => track.stop());
      stream = null;
      video.srcObject = null;
      if (!cameraOpening && activeCameraDialog === root) activeCameraDialog = null;
    };
    root
      .querySelectorAll("[data-photo-close]")
      .forEach((button) => button.addEventListener("click", stop));
    const cleanupObserver = new MutationObserver(() => {
      if (!root.isConnected) {
        stop();
        cleanupObserver.disconnect();
      }
    });
    cleanupObserver.observe(document.body, { childList: true, subtree: true });
    start.addEventListener("click", async () => {
      if (!consent.checked)
        return notify(
          bridge,
          tr(
            bridge,
            "يجب الموافقة قبل فتح الكاميرا.",
            "Veuillez donner votre consentement avant d’ouvrir la caméra.",
          ),
          "err",
        );
      if (activeCameraDialog && activeCameraDialog !== root)
        return notify(
          bridge,
          tr(bridge, "أغلق جلسة الكاميرا الأخرى أولاً.", "Fermez d’abord l’autre session caméra."),
          "err",
        );
      if (!navigator.mediaDevices?.getUserMedia)
        return notify(
          bridge,
          tr(
            bridge,
            "الكاميرا غير متاحة. استخدم متصفحاً آمناً يدعم الكاميرا.",
            "La caméra n’est pas disponible. Utilisez un navigateur sécurisé compatible.",
          ),
          "err",
        );
      activeCameraDialog = root;
      cameraCancelled = false;
      start.disabled = true;
      status.textContent = tr(
        bridge,
        "جارٍ فتح الكاميرا وتحميل نماذج الكشف…",
        "Ouverture de la caméra et chargement des modèles…",
      );
      try {
        await loadFaceModels();
        if (!consent.checked || cameraCancelled || !root.isConnected)
          throw new Error("CONSENT_REQUIRED");
        cameraOpening = true;
        const grantedStream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 720 } },
        });
        cameraOpening = false;
        if (!consent.checked || cameraCancelled || !root.isConnected) {
          grantedStream.getTracks().forEach((track) => track.stop());
          throw new Error("CONSENT_REQUIRED");
        }
        stream = grantedStream;
        video.srcObject = stream;
        await video.play();
        capture.disabled = false;
        status.textContent = tr(
          bridge,
          "ضع وجهك كاملاً داخل الإطار بإضاءة واضحة، ثم التقط القالب.",
          "Placez votre visage entier dans le cadre, avec un bon éclairage, puis capturez le modèle.",
        );
      } catch (error) {
        cameraOpening = false;
        start.disabled = false;
        capture.disabled = true;
        stop();
        status.textContent = error.message || "";
        if (error.message !== "CONSENT_REQUIRED")
          notify(
            bridge,
            tr(
              bridge,
              "تعذر فتح الكاميرا أو تحميل النماذج. تحقق من إذن الكاميرا والاتصال.",
              "Impossible d’ouvrir la caméra ou de charger les modèles. Vérifiez les autorisations et la connexion.",
            ),
            "err",
          );
      }
    });
    consent.addEventListener("change", () => {
      if (consent.checked) return;
      cameraCancelled = true;
      stop();
      capture.disabled = true;
      start.disabled = false;
      status.textContent = tr(
        bridge,
        "سُحبت الموافقة؛ أُغلقت الكاميرا. وافق مجدداً لبدء جلسة جديدة.",
        "Consentement retiré ; caméra fermée. Donnez à nouveau votre accord pour démarrer une nouvelle session.",
      );
    });
    capture.addEventListener("click", async () => {
      if (
        !consent.checked ||
        !stream?.getVideoTracks().some((track) => track.readyState === "live")
      ) {
        capture.disabled = true;
        stop();
        return notify(
          bridge,
          tr(
            bridge,
            "يلزم إبقاء الموافقة والكاميرا مفعّلتين لحظة الالتقاط.",
            "Le consentement et la caméra doivent rester actifs au moment de la capture.",
          ),
          "err",
        );
      }
      capture.disabled = true;
      status.textContent = tr(
        bridge,
        "جارٍ فحص الصورة محلياً وحفظ القالب…",
        "Analyse locale et enregistrement du modèle…",
      );
      try {
        await loadFaceModels();
        const detections = await window.faceapi
          .detectAllFaces(
            video,
            new window.faceapi.TinyFaceDetectorOptions({ inputSize: 416, scoreThreshold: 0.6 }),
          )
          .withFaceLandmarks()
          .withFaceDescriptors();
        if (
          !consent.checked ||
          cameraCancelled ||
          !stream?.getVideoTracks().some((track) => track.readyState === "live")
        )
          throw new Error("CONSENT_REQUIRED");
        if (detections.length !== 1 || detections[0].detection.score < 0.6)
          throw new Error(
            tr(
              bridge,
              "يجب ظهور وجه واحد واضح فقط داخل الإطار.",
              "Un seul visage net doit apparaître dans le cadre.",
            ),
          );
        const qualityProblem = assessReferenceQuality(bridge, video, detections[0]);
        if (qualityProblem) throw new Error(qualityProblem);
        const descriptor = Array.from(detections[0].descriptor);
        if (descriptor.length !== 128 || descriptor.some((value) => !Number.isFinite(value)))
          throw new Error("INVALID_FACE_TEMPLATE");
        if (!consent.checked || cameraCancelled) throw new Error("CONSENT_REQUIRED");
        await rpc(bridge, "save_my_graduation_face_profile", {
          _promotion_id: bridge.tenant.id,
          _descriptor: descriptor,
          _consent_version: CONSENT_VERSION,
        });
        stop();
        root.remove();
        notify(
          bridge,
          tr(
            bridge,
            "تم حفظ قالب الوجه بموافقتك. لم تُرفع صورة الكاميرا.",
            "Le modèle facial a été enregistré avec votre consentement. La photo de la caméra n’a pas été téléversée.",
          ),
          "success",
        );
        await refreshGraduateCard(bridge, parent, accountId);
      } catch (error) {
        capture.disabled =
          !consent.checked ||
          !stream?.getVideoTracks().some((track) => track.readyState === "live");
        status.textContent = error.message || "";
        notify(
          bridge,
          error.message ||
            tr(bridge, "تعذر حفظ قالب الوجه.", "Impossible d’enregistrer le modèle facial."),
          "err",
        );
      }
    });
  }

  async function mountGraduateCard(bridge, root) {
    if (!enabled(bridge) || root.querySelector("#graduateGraduationPhotosCard")) return;
    const pending = graduateMountPromises.get(root);
    if (pending) return pending;
    const mountPromise = (async () => {
      const anchor = root.querySelector("#graduatePhotoList")?.closest(".graduate-card");
      if (!anchor) return;
      const session = await currentSession(bridge).catch(() => null);
      if (!session?.user?.id) return;
      const { data: account, error } = await bridge.db
        .from("graduate_accounts")
        .select("id,user_id")
        .eq("promotion_id", bridge.tenant.id)
        .eq("user_id", session.user.id)
        .maybeSingle();
      if (
        error ||
        !account?.id ||
        !root.isConnected ||
        root.querySelector("#graduateGraduationPhotosCard")
      )
        return;
      const card = document.createElement("section");
      card.id = "graduateGraduationPhotosCard";
      card.className = "graduate-card graduation-photo-card";
      card.innerHTML = `<h4>${tr(bridge, "ألبوم صور التخرج", "Album de fin d’études")}</h4><p id="graduateFaceProfileStatus" class="graduate-muted">${tr(bridge, "جارٍ التحقق من حالة القالب…", "Vérification du modèle facial…")}</p><div id="graduateFaceControls" class="graduate-actions"></div><p class="graduate-muted">${tr(bridge, "تُحفظ إشعارات صورك داخل مساحة الخريج. وصول Push خارج المنصة يتطلب إذن الإشعارات واشتراكاً نشطاً على هذا الجهاز؛ لن نعرض إشعاراً على أنه أُرسل إذا لم يوجد اشتراك.", "Les notifications de vos photos restent enregistrées dans votre espace diplômé. Pour recevoir un Push hors de la plateforme, les notifications du navigateur et un abonnement actif sur cet appareil sont nécessaires ; aucun envoi ne sera annoncé sans abonnement.")}</p><hr><div id="graduateGraduationGallery"><p class="graduate-muted">${tr(bridge, "جارٍ تحميل صورك المؤكدة…", "Chargement de vos photos confirmées…")}</p></div>`;
      anchor.insertAdjacentElement("afterend", card);
      try {
        await refreshGraduateCard(bridge, root, account.id);
      } catch (err) {
        card.querySelector("#graduateFaceProfileStatus").textContent = tr(
          bridge,
          "تعذر تحميل حالة الألبوم الآن. ستتم إعادة المحاولة تلقائياً.",
          "Impossible de charger l’album pour le moment. Une nouvelle tentative sera effectuée automatiquement.",
        );
        console.warn("[PROMO MR] graduation album initial load failed", err);
      }
      if (card.isConnected) watchGraduatePhotos(bridge, root, card, session.user.id);
    })();
    graduateMountPromises.set(root, mountPromise);
    try {
      await mountPromise;
    } finally {
      if (graduateMountPromises.get(root) === mountPromise) graduateMountPromises.delete(root);
    }
  }

  function updateRow(ctx, text, percent = 0) {
    const row = ctx.row;
    if (!row?.isConnected) return;
    row.querySelector("[data-photo-row-status]").textContent = text;
    row.querySelector("progress").value = Math.max(0, Math.min(100, percent));
  }

  function fileImageType(file) {
    const ext = (file.name.split(".").pop() || "").toLowerCase();
    const types = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp" };
    return ["image/jpeg", "image/png", "image/webp"].includes(file.type)
      ? file.type
      : types[ext] || "";
  }

  /* كشف أعمق للوجوه: تمريرة كاملة بدقة أعلى + مقاطع متداخلة مكبّرة لالتقاط الوجوه الصغيرة،
     ثم إزالة التكرار (IoU) مع استبعاد الوجوه المقطوعة عند حواف المقاطع. */
  const DEEP_MIN_SCORE = 0.55;
  function boxIou(a, b) {
    const x1 = Math.max(a.x, b.x), y1 = Math.max(a.y, b.y);
    const x2 = Math.min(a.x + a.w, b.x + b.w), y2 = Math.min(a.y + a.h, b.y + b.h);
    const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
    const union = a.w * a.h + b.w * b.h - inter;
    return union > 0 ? inter / union : 0;
  }
  async function detectFacesDeep(image) {
    const W = image.naturalWidth, H = image.naturalHeight;
    const found = [];
    const run = async (source, ox, oy, scale, clip) => {
      const results = await window.faceapi
        .detectAllFaces(
          source,
          new window.faceapi.TinyFaceDetectorOptions({ inputSize: 608, scoreThreshold: DEEP_MIN_SCORE }),
        )
        .withFaceLandmarks()
        .withFaceDescriptors();
      for (const r of results) {
        if (r.detection.score < DEEP_MIN_SCORE) continue;
        const b = r.detection.box;
        if (clip) {
          const m = 3;
          if (
            (clip.left && b.x < m) || (clip.top && b.y < m) ||
            (clip.right && b.x + b.width > clip.cw - m) || (clip.bottom && b.y + b.height > clip.ch - m)
          ) continue;
        }
        found.push({
          score: r.detection.score,
          x: ox + b.x / scale, y: oy + b.y / scale, w: b.width / scale, h: b.height / scale,
          descriptor: Array.from(r.descriptor),
        });
      }
    };
    await run(image, 0, 0, 1, null);
    if (Math.max(W, H) > 1200) {
      const cols = W > 3200 ? 3 : 2, rows = H > 3200 ? 3 : 2;
      const tw = W / (cols - (cols - 1) * 0.25), th = H / (rows - (rows - 1) * 0.25);
      for (let r = 0; r < rows; r++)
        for (let c = 0; c < cols; c++) {
          const ox = Math.min(W - tw, c * tw * 0.75), oy = Math.min(H - th, r * th * 0.75);
          const scale = Math.min(2, 1100 / Math.max(tw, th));
          const canvas = document.createElement("canvas");
          canvas.width = Math.round(tw * scale);
          canvas.height = Math.round(th * scale);
          canvas.getContext("2d").drawImage(image, ox, oy, tw, th, 0, 0, canvas.width, canvas.height);
          await run(canvas, ox, oy, scale, {
            left: c > 0, top: r > 0, right: c < cols - 1, bottom: r < rows - 1,
            cw: canvas.width, ch: canvas.height,
          });
          canvas.width = canvas.height = 0;
        }
    }
    found.sort((a, b) => b.score - a.score);
    const kept = [];
    for (const f of found)
      if (!kept.some((k) => boxIou(k, f) > 0.3)) kept.push(f);
    return kept.map((f) => f.descriptor);
  }

  /* بند 3: فحص جودة صورة المرجع (حجم، مركزية، مواجهة، عينان مفتوحتان، إضاءة، وضوح). */
  function assessReferenceQuality(bridge, source, detection) {
    const sw = source.videoWidth || source.naturalWidth || source.width || 0;
    const sh = source.videoHeight || source.naturalHeight || source.height || 0;
    const box = detection.detection.box;
    const fail = (ar, fr) => tr(bridge, ar, fr);
    if (detection.detection.score < 0.8)
      return fail("الوجه غير واضح بما يكفي. حسّن الإضاءة وأعد المحاولة.", "Visage insuffisamment net. Améliorez l’éclairage et réessayez.");
    if (box.width < sw * 0.22 || box.height < sh * 0.22)
      return fail("الوجه صغير جداً. قرّب الكاميرا حتى يملأ وجهك الإطار.", "Visage trop petit. Rapprochez-vous de la caméra.");
    const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
    if (cx < sw * 0.2 || cx > sw * 0.8 || cy < sh * 0.15 || cy > sh * 0.85)
      return fail("ضع وجهك في وسط الإطار.", "Centrez votre visage dans le cadre.");
    const p = detection.landmarks.positions;
    const span = p[16].x - p[0].x;
    const ratio = span > 0 ? (p[30].x - p[0].x) / span : 0;
    if (ratio < 0.38 || ratio > 0.62)
      return fail("انظر مباشرةً إلى الكاميرا دون ميلان أو التفات.", "Regardez droit vers la caméra, sans tourner la tête.");
    const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
    const ear = (i) => (dist(p[i + 1], p[i + 5]) + dist(p[i + 2], p[i + 4])) / (2 * dist(p[i], p[i + 3]) || 1);
    if (ear(36) < 0.17 || ear(42) < 0.17)
      return fail("افتح عينيك جيداً وأعد الالتقاط.", "Ouvrez bien les yeux et réessayez.");
    try {
      const c = document.createElement("canvas");
      c.width = c.height = 96;
      const ctx = c.getContext("2d", { willReadFrequently: true });
      ctx.drawImage(source, Math.max(0, box.x), Math.max(0, box.y), box.width, box.height, 0, 0, 96, 96);
      const px = ctx.getImageData(0, 0, 96, 96).data;
      const lum = new Float32Array(96 * 96);
      let sum = 0;
      for (let i = 0; i < lum.length; i++) {
        lum[i] = 0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2];
        sum += lum[i];
      }
      const mean = sum / lum.length;
      if (mean < 55 || mean > 215)
        return fail(mean < 55 ? "الإضاءة ضعيفة جداً." : "الإضاءة قوية جداً.", mean < 55 ? "Éclairage trop faible." : "Éclairage trop fort.");
      let acc = 0, acc2 = 0, n = 0;
      for (let y = 1; y < 95; y++)
        for (let x = 1; x < 95; x++) {
          const i = y * 96 + x;
          const l = lum[i - 1] + lum[i + 1] + lum[i - 96] + lum[i + 96] - 4 * lum[i];
          acc += l; acc2 += l * l; n++;
        }
      if (acc2 / n - (acc / n) ** 2 < 40)
        return fail("الصورة ضبابية. ثبّت الهاتف وأعد المحاولة.", "Image floue. Stabilisez l’appareil et réessayez.");
    } catch (_) {}
    return "";
  }

  async function describePhoto(file) {
    await loadFaceModels();
    const sourceUrl = URL.createObjectURL(file);
    const image = new Image();
    try {
      await new Promise((resolve, reject) => {
        image.onload = resolve;
        image.onerror = () => reject(new Error("INVALID_IMAGE_FILE"));
        image.src = sourceUrl;
      });
      if (
        image.naturalWidth < 80 ||
        image.naturalHeight < 80 ||
        image.naturalWidth > 30000 ||
        image.naturalHeight > 30000
      )
        throw new Error("INVALID_IMAGE_DIMENSIONS");
      const faces = await detectFacesDeep(image);
      if (faces.length > 50) throw new Error("TOO_MANY_FACES_IN_IMAGE");
      return { width: image.naturalWidth, height: image.naturalHeight, faces };
    } finally {
      URL.revokeObjectURL(sourceUrl);
    }
  }

  function uploadToCloudinary(cloudName, apiKey, params, file, onProgress) {
    return new Promise((resolve, reject) => {
      const data = new FormData();
      data.append("file", file);
      data.append("api_key", apiKey);
      data.append("timestamp", String(params.timestamp));
      data.append("public_id", params.public_id);
      data.append("type", params.type);
      data.append("overwrite", String(params.overwrite));
      data.append("signature", params.signature);
      const xhr = new XMLHttpRequest();
      xhr.open(
        "POST",
        `https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudName)}/image/upload`,
      );
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable) onProgress(Math.round((100 * event.loaded) / event.total));
      };
      xhr.onerror = () => reject(new Error("CLOUDINARY_NETWORK_ERROR"));
      xhr.onload = () => {
        let result = {};
        try {
          result = JSON.parse(xhr.responseText || "{}");
        } catch (_) {}
        if (xhr.status < 200 || xhr.status >= 300)
          return reject(new Error(result?.error?.message || `CLOUDINARY_HTTP_${xhr.status}`));
        resolve(result);
      };
      xhr.send(data);
    });
  }

  async function stableAssetId(file) {
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", await file.arrayBuffer()));
    const bytes = digest.slice(0, 16);
    bytes[6] = (bytes[6] & 0x0f) | 0x50;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (value) => value.toString(16).padStart(2, "0")).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }

  async function runPhotoAttempt(bridge, ctx, batchId, promotionId) {
    updateRow(ctx, tr(bridge, "تحليل الوجوه محلياً…", "Analyse locale des visages…"), 0);
    if (!ctx.analysis) ctx.analysis = await describePhoto(ctx.file);
    if (!ctx.assetId) ctx.assetId = await stableAssetId(ctx.file);
    if (!ctx.cloudAsset) {
      const signed = await apiPost(bridge, "/api/public/graduate-photos/sign-upload", {
        promotion_id: promotionId,
        batch_id: batchId,
        asset_id: ctx.assetId,
      });
      updateRow(ctx, tr(bridge, "رفع الصورة…", "Téléversement de la photo…"), 0);
      const cloudAsset = await uploadToCloudinary(
        signed.cloud_name,
        signed.api_key,
        signed,
        ctx.file,
        (pct) => updateRow(ctx, `${tr(bridge, "جارٍ الرفع", "Téléversement")} ${pct}%`, pct),
      );
      if (
        cloudAsset.public_id !== signed.public_id ||
        !Number.isInteger(Number(cloudAsset.version))
      )
        throw new Error("INVALID_CLOUDINARY_RESPONSE");
      ctx.cloudAsset = cloudAsset;
    }
    updateRow(
      ctx,
      tr(bridge, "تسجيل المطابقة الآمن…", "Enregistrement sécurisé des correspondances…"),
      100,
    );
    const format = String(ctx.cloudAsset.format || "").toLowerCase();
    if (!["jpg", "jpeg", "png", "webp"].includes(format))
      throw new Error("UNSUPPORTED_IMAGE_FORMAT");
    await rpc(bridge, "record_graduation_photo", {
      _promotion_id: promotionId,
      _batch_id: batchId,
      _public_id: ctx.cloudAsset.public_id,
      _format: format,
      _version: Number(ctx.cloudAsset.version),
      _width: Number(ctx.cloudAsset.width || ctx.analysis.width),
      _height: Number(ctx.cloudAsset.height || ctx.analysis.height),
      _faces: ctx.analysis.faces,
    });
    const faceCount = ctx.analysis.faces.length;
    ctx.done = true;
    ctx.analysis = null;
    updateRow(
      ctx,
      tr(bridge, `اكتملت (${faceCount} وجه/وجوه)`, `Terminé (${faceCount} visage(s))`),
      100,
    );
  }

  /* صور بلا تطابق: حذف أو إرسال إلى خريج برقم التسجيل (للمشرف الرئيسي ومن منحه الصلاحية) */
  async function renderUnmatchedPhotos(bridge, panel) {
    const wrap = panel.querySelector("[data-unmatched-wrap]");
    if (!wrap) return;
    const allowed = await bridge.db.rpc("can_manage_unmatched_graduation_photos", {
      _promotion_id: bridge.tenant.id,
    });
    if (allowed.data !== true) {
      wrap.hidden = true;
      return;
    }
    wrap.hidden = false;
    const list = wrap.querySelector("[data-unmatched-list]");
    const items = await rpc(bridge, "list_unmatched_graduation_photos", {
      _promotion_id: bridge.tenant.id,
      _limit: 24,
    }).catch(() => []);
    list.replaceChildren();
    if (!items?.length) {
      list.innerHTML = `<p class="graduate-muted">${tr(bridge, "لا توجد صور بلا تطابق.", "Aucune photo sans correspondance.")}</p>`;
      return;
    }
    for (const item of items) {
      const row = document.createElement("article");
      row.className = "graduation-review-row";
      row.innerHTML = `<a data-un-photo target="_blank" rel="noopener" class="graduate-muted">${tr(bridge, "جارٍ تحميل الصورة…", "Chargement de la photo…")}</a><div class="graduate-actions"><input class="input" data-un-reg dir="ltr" maxlength="64" placeholder="${tr(bridge, "رقم تسجيل الخريج", "N° d’inscription du diplômé")}"><button class="btn btn-primary btn-sm" data-un-send>${tr(bridge, "إرسال إلى الخريج", "Envoyer au diplômé")}</button><button class="btn btn-ghost btn-sm" data-un-delete>${tr(bridge, "حذف الصورة", "Supprimer la photo")}</button></div>`;
      const link = row.querySelector("[data-un-photo]");
      apiPost(bridge, "/api/public/graduate-photos/asset", {
        promotion_id: bridge.tenant.id,
        photo_id: item.photo_id,
      })
        .then((asset) => {
          link.href = asset.url;
          link.innerHTML = `<img src="${esc(asset.url)}" alt="" loading="lazy" style="max-width:160px;max-height:120px;border-radius:8px;display:block">`;
        })
        .catch(() => {
          link.textContent = tr(bridge, "تعذر عرض الصورة", "Aperçu indisponible");
        });
      row.querySelector("[data-un-delete]").addEventListener("click", async (event) => {
        if (
          !window.confirm(
            tr(bridge, "حذف هذه الصورة نهائياً؟", "Supprimer définitivement cette photo ?"),
          )
        )
          return;
        const button = event.currentTarget;
        button.disabled = true;
        try {
          await apiPost(bridge, "/api/public/graduate-photos/cleanup-unmatched", {
            promotion_id: bridge.tenant.id,
            photo_id: item.photo_id,
          });
          notify(bridge, tr(bridge, "حُذفت الصورة.", "Photo supprimée."), "success");
          row.remove();
        } catch (error) {
          button.disabled = false;
          notify(
            bridge,
            error.message || tr(bridge, "تعذر حذف الصورة.", "Suppression impossible."),
            "err",
          );
        }
      });
      row.querySelector("[data-un-send]").addEventListener("click", async (event) => {
        const registration = row.querySelector("[data-un-reg]").value.trim().toUpperCase();
        if (!registration)
          return notify(
            bridge,
            tr(bridge, "أدخل رقم تسجيل الخريج.", "Saisissez le numéro d’inscription."),
            "err",
          );
        const button = event.currentTarget;
        button.disabled = true;
        try {
          const result = await rpc(bridge, "assign_unmatched_graduation_photo", {
            _promotion_id: bridge.tenant.id,
            _photo_id: item.photo_id,
            _registration: registration,
          });
          let message = tr(bridge, "أُرسلت الصورة إلى الخريج.", "Photo envoyée au diplômé.");
          const delivery = await apiPost(bridge, "/api/public/push/graduate-status", {
            promotion_id: bridge.tenant.id,
            event: "photos_ready",
            match_id: result?.match_id,
          }).catch((error) => error);
          message += ` ${pushDeliveryMessage(bridge, delivery)}`;
          notify(bridge, message, "success");
          row.remove();
        } catch (error) {
          button.disabled = false;
          const text = String(error.message || "");
          notify(
            bridge,
            /ACCOUNT_NOT_FOUND/.test(text)
              ? tr(
                  bridge,
                  "لا يوجد خريج بهذا الرقم في هذه الدفعة (أو لم ينشئ حساباً بعد).",
                  "Aucun diplômé avec ce numéro dans cette promotion (ou compte non créé).",
                )
              : /BATCH_NOT_FINALIZED/.test(text)
                ? tr(
                    bridge,
                    "أكمل دفعة الرفع أولاً ثم أعد المحاولة.",
                    "Terminez d’abord le lot de téléversement.",
                  )
                : text || tr(bridge, "تعذر إرسال الصورة.", "Envoi impossible."),
            "err",
          );
        }
      });
      list.appendChild(row);
    }
  }

  async function loadAdminData(bridge, panel, canUpload, canReview, onResume, onCleanup) {
    if (!enabled(bridge)) return;
    if (canUpload) {
      const batches = await rpc(bridge, "list_graduation_photo_batches", {
        _promotion_id: bridge.tenant.id,
        _limit: 10,
      }).catch(() => []);
      const target = panel.querySelector("[data-batch-list]");
      if (target) {
        target.innerHTML =
          (batches || [])
            .map(
              (batch) =>
                `<div class="graduation-batch-row"><b>${esc(tr(bridge, "دفعة", "Lot"))} ${esc(batch.batch_id.slice(0, 8))}</b> · ${esc(batch.status)}<br><span class="graduate-muted">${esc(batch.uploaded_count)} / ${esc(batch.expected_count)} · ${tr(bridge, "فاشلة", "échouées")} ${esc(batch.failed_count || 0)} · ${esc(batch.created_at ? new Date(batch.created_at).toLocaleString() : "")}</span><div class="graduate-actions">${batch.status !== "complete" && Number(batch.uploaded_count) < Number(batch.expected_count) ? `<button type="button" class="btn btn-ghost btn-sm" data-resume-batch="${esc(batch.batch_id)}">${tr(bridge, "استكمال هذه الدفعة", "Reprendre ce lot")}</button>` : ""}${batch.status === "complete" ? `<button type="button" class="btn btn-ghost btn-sm" data-cleanup-batch="${esc(batch.batch_id)}">${tr(bridge, "إعادة محاولة تنظيف الصور غير المطابقة", "Réessayer le nettoyage des photos sans correspondance")}</button>` : ""}</div></div>`,
            )
            .join("") ||
          `<p class="graduate-muted">${tr(bridge, "لا توجد دفعات رفع بعد.", "Aucun lot téléversé.")}</p>`;
        target
          .querySelectorAll("[data-resume-batch]")
          .forEach((button) =>
            button.addEventListener("click", () => onResume?.(button.dataset.resumeBatch)),
          );
        target
          .querySelectorAll("[data-cleanup-batch]")
          .forEach((button) =>
            button.addEventListener("click", () =>
              onCleanup?.(button.dataset.cleanupBatch, button),
            ),
          );
      }
    }
    await renderUnmatchedPhotos(bridge, panel).catch(() => {});
    if (!canReview) return;
    const reviews = await rpc(bridge, "list_graduation_photo_review_queue", {
      _promotion_id: bridge.tenant.id,
      _limit: 30,
    }).catch(() => []);
    const reviewList = panel.querySelector("[data-review-list]");
    if (!reviewList) return;
    reviewList.replaceChildren();
    if (!reviews?.length)
      reviewList.innerHTML = `<p class="graduate-muted">${tr(bridge, "لا توجد مطابقات بانتظار المراجعة.", "Aucune correspondance en attente de vérification.")}</p>`;
    else
      for (const item of reviews) {
        const row = document.createElement("article");
        row.className = "graduation-review-row";
        row.innerHTML = `<b>${esc(item.full_name || "")}</b> · <bdi dir="ltr">${esc(item.registration_number || "")}</bdi><br><span class="graduate-muted">${tr(bridge, "مسافة المطابقة", "Distance")} ${Number(item.distance).toFixed(3)}</span><div class="graduate-actions"><button class="btn btn-primary btn-sm" data-review-confirm>${tr(bridge, "تأكيد المطابقة", "Confirmer")}</button><button class="btn btn-danger btn-sm" data-review-reject>${tr(bridge, "رفض المطابقة", "Rejeter")}</button><a class="btn btn-ghost btn-sm" target="_blank" rel="noopener" data-review-photo>${tr(bridge, "جاري إنشاء رابط خاص…", "Création du lien privé…")}</a></div>`;
        const photoLink = row.querySelector("[data-review-photo]");
        apiPost(bridge, "/api/public/graduate-photos/asset", {
          promotion_id: bridge.tenant.id,
          photo_id: item.photo_id,
        })
          .then((asset) => {
            photoLink.href = asset.url;
            photoLink.textContent = tr(bridge, "فتح/تنزيل الصورة", "Ouvrir/télécharger");
          })
          .catch(() => {
            photoLink.remove();
          });
        const review = async (decision, button) => {
          button.disabled = true;
          try {
            await rpc(bridge, "review_graduation_photo_match", {
              _promotion_id: bridge.tenant.id,
              _match_id: item.match_id,
              _decision: decision,
            });
            let message =
              decision === "confirm"
                ? tr(
                    bridge,
                    "تم تأكيد المطابقة وحُفظ إشعار دائم داخل مساحة الخريج.",
                    "Correspondance confirmée ; une notification permanente a été enregistrée dans l’espace diplômé.",
                  )
                : tr(bridge, "تم رفض المطابقة.", "Correspondance rejetée.");
            if (decision === "confirm") {
              const delivery = await apiPost(bridge, "/api/public/push/graduate-status", {
                promotion_id: bridge.tenant.id,
                event: "photos_ready",
                match_id: item.match_id,
              }).catch((error) => error);
              message += ` ${pushDeliveryMessage(bridge, delivery)}`;
            }
            notify(bridge, message, decision === "confirm" ? "info" : "success");
            await loadAdminData(bridge, panel, canUpload, canReview, onResume, onCleanup);
          } catch (error) {
            button.disabled = false;
            notify(bridge, error.message, "err");
          }
        };
        row
          .querySelector("[data-review-confirm]")
          .addEventListener("click", (event) => review("confirm", event.currentTarget));
        row
          .querySelector("[data-review-reject]")
          .addEventListener("click", (event) => review("reject", event.currentTarget));
        reviewList.appendChild(row);
      }
  }

  async function mountManagerCard(bridge, stack) {
    if (!enabled(bridge) || stack.querySelector("#graduationPhotoManagerCard")) return;
    const [uploadPermission, reviewPermission] = await Promise.all([
      bridge.db.rpc("can_upload_graduation_photos", { _promotion_id: bridge.tenant.id }),
      bridge.db.rpc("can_manage_graduate_role", {
        _promotion_id: bridge.tenant.id,
        _role: "super_admin",
      }),
    ]);
    const canUpload = uploadPermission.data === true;
    const canReview = reviewPermission.data === true;
    if ((!canUpload && !canReview) || !stack.isConnected || !enabled(bridge)) return;
    const card = document.createElement("section");
    card.id = "graduationPhotoManagerCard";
    card.className = "graduate-card graduation-photo-card";
    const uploadMarkup = canUpload
      ? `<p class="graduate-muted">${tr(bridge, canReview ? "اختر الصور المراد رفعها للدفعة. تُحلل الوجوه في المتصفح. صلاحية الرفع لا تمنح صلاحية المراجعة." : "هذه صلاحية رفع محدودة: يمكنك رفع الصور واستكمال دفعاتك وإعادة محاولة تنظيف الصور غير المطابقة، ولا يمكنك مراجعة المطابقات أو إدارة مسؤولي الألبوم.", canReview ? "Sélectionnez les photos à téléverser pour la promotion. Les visages sont analysés dans le navigateur. Le droit de téléversement ne donne pas le droit de vérification." : "Ce rôle est limité au téléversement : vous pouvez envoyer des photos, reprendre vos lots et réessayer le nettoyage, mais vous ne pouvez ni vérifier les correspondances ni gérer les responsables.")}</p>
      <label>${tr(bridge, "صور الدفعة", "Photos de la promotion")}<input id="graduationPhotoFiles" class="graduate-file" type="file" accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp" multiple></label>
      <div class="graduate-actions"><button type="button" class="btn btn-primary btn-sm" id="graduationPhotoUpload">${tr(bridge, "بدء رفع الدفعة", "Démarrer le téléversement")}</button><button type="button" class="btn btn-ghost btn-sm" id="graduationPhotoRetry" hidden>${tr(bridge, "إعادة محاولة الصور الفاشلة", "Réessayer les photos échouées")}</button></div>
      <div class="graduation-progress" aria-hidden="true"><span id="graduationPhotoOverallProgress" style="width:0%"></span></div><p id="graduationPhotoUploadStatus" class="graduation-status-line" aria-live="polite"></p><div id="graduationPhotoUploadRows" class="graduation-upload-list"></div><hr><h4>${tr(bridge, "الدفعات الأخيرة", "Lots récents")}</h4><div data-batch-list class="graduation-batch-list"></div>`
      : "";
    const uploaderMarkup = canReview
      ? `<hr><h4>${tr(bridge, "مسؤول رفع الألبوم", "Responsable du téléversement")}</h4><p class="graduate-muted">${tr(bridge, "عيّن حساباً مسجلاً لرفع صور هذه الدفعة فقط. هذا الدور لا يتيح المالية أو المراجعة أو إدارة الحسابات.", "Désignez un compte existant pour téléverser les photos de cette promotion uniquement. Ce rôle ne donne accès ni aux finances, ni à la vérification, ni à la gestion des comptes.")}</p><label>${tr(bridge, "البريد الإلكتروني للحساب", "E-mail du compte")}<input class="input" type="email" id="graduationPhotoUploaderEmail" autocomplete="email" placeholder="name@example.com"></label><div class="graduate-actions"><button type="button" class="btn btn-primary btn-sm" id="graduationPhotoAssignUploader">${tr(bridge, "تعيين مسؤول الرفع", "Désigner le responsable")}</button></div><div data-uploader-list class="graduation-batch-list"></div>`
      : "";
    const reviewMarkup = canReview
      ? `<hr><h4>${tr(bridge, "مراجعة المطابقات غير المؤكدة", "Vérification des correspondances incertaines")}</h4><div data-review-list class="graduation-review-list"></div>`
      : "";
    const unmatchedMarkup = `<div data-unmatched-wrap hidden><hr><h4>${tr(bridge, "صور بلا تطابق", "Photos sans correspondance")}</h4><p class="graduate-muted">${tr(bridge, "صور لم يُعثر فيها على خريج مطابق. يمكنك حذف الصورة أو إرسالها إلى خريج معيّن برقم تسجيله.", "Photos sans diplômé correspondant. Vous pouvez les supprimer ou les envoyer à un diplômé précis via son numéro d’inscription.")}</p><div data-unmatched-list class="graduation-review-list"></div></div>`;
    card.innerHTML = `<h4>${tr(bridge, canReview ? "إدارة ألبوم صور التخرج" : "رفع صور التخرج", canReview ? "Gestion de l’album de fin d’études" : "Téléverser les photos de fin d’études")}</h4>${uploadMarkup}${uploaderMarkup}${reviewMarkup}${unmatchedMarkup}`;
    stack.prepend(card);
    const filesInput = card.querySelector("#graduationPhotoFiles");
    const uploadButton = card.querySelector("#graduationPhotoUpload");
    const retryButton = card.querySelector("#graduationPhotoRetry");
    const status = card.querySelector("#graduationPhotoUploadStatus");
    const progressBar = card.querySelector("#graduationPhotoOverallProgress");
    let queue = [];
    let batchId = null;
    let canResumeBatch = false;
    let running = false;
    let resumeBatch = () => {};
    const refreshAdminData = () =>
      loadAdminData(bridge, card, canUpload, canReview, resumeBatch, cleanupBatch);
    const cleanupBatch = async (id, button = null) => {
      if (!UUID_RE.test(String(id || ""))) return;
      if (button) button.disabled = true;
      try {
        const result = await apiPost(bridge, "/api/public/graduate-photos/cleanup-unmatched", {
          promotion_id: bridge.tenant.id,
          batch_id: id,
        }).catch((error) => error);
        const message = cleanupResultMessage(bridge, result);
        if (status) status.textContent = message;
        const hasFailure =
          result?.ok === false ||
          Number(result?.failed) > 0 ||
          Number(result?.recording_failed) > 0;
        notify(bridge, message, hasFailure ? "err" : "info");
      } catch (error) {
        const message = cleanupResultMessage(bridge, { error: error.message });
        if (status) status.textContent = message;
        notify(bridge, message, "err");
      } finally {
        if (button) button.disabled = false;
        await refreshAdminData();
      }
    };
    if (canReview) {
      const uploaderList = card.querySelector("[data-uploader-list]");
      const loadUploaders = async () => {
        if (!uploaderList) return;
        try {
          const rows = await rpc(bridge, "list_graduation_photo_uploaders", {
            _promotion_id: bridge.tenant.id,
          });
          uploaderList.innerHTML = rows?.length
            ? rows
                .map(
                  (user) =>
                    `<div class="graduation-batch-row"><b>${esc(user.full_name || user.email || user.user_id)}</b><br><span class="graduate-muted">${esc(user.email || "")} · ${user.is_active ? tr(bridge, "نشط", "Actif") : tr(bridge, "غير نشط", "Inactif")}</span>${user.is_active ? `<div class="graduate-actions"><button type="button" class="btn btn-ghost btn-sm" data-remove-uploader="${esc(user.user_id)}">${tr(bridge, "إلغاء صلاحية الرفع", "Retirer le droit de téléversement")}</button></div>` : ""}</div>`,
                )
                .join("")
            : `<p class="graduate-muted">${tr(bridge, "لم يُعيّن مسؤول رفع لهذا الألبوم بعد.", "Aucun responsable de téléversement n’a encore été désigné.")}</p>`;
          uploaderList.querySelectorAll("[data-remove-uploader]").forEach((button) =>
            button.addEventListener("click", async () => {
              button.disabled = true;
              try {
                await rpc(bridge, "remove_graduation_photo_uploader", {
                  _promotion_id: bridge.tenant.id,
                  _user_id: button.dataset.removeUploader,
                });
                notify(
                  bridge,
                  tr(
                    bridge,
                    "أُلغيت صلاحية مسؤول الرفع.",
                    "Le droit de téléversement a été retiré.",
                  ),
                  "success",
                );
                await loadUploaders();
              } catch (error) {
                button.disabled = false;
                notify(bridge, error.message, "err");
              }
            }),
          );
        } catch (error) {
          uploaderList.textContent = tr(
            bridge,
            `تعذر تحميل قائمة مسؤولي الرفع: ${error.message}`,
            `Impossible de charger la liste des responsables : ${error.message}`,
          );
        }
      };
      card
        .querySelector("#graduationPhotoAssignUploader")
        ?.addEventListener("click", async (event) => {
          const button = event.currentTarget;
          const input = card.querySelector("#graduationPhotoUploaderEmail");
          const email = String(input?.value || "").trim();
          if (!email)
            return notify(
              bridge,
              tr(
                bridge,
                "أدخل بريد حساب مسجل في المنصة.",
                "Saisissez l’e-mail d’un compte déjà inscrit.",
              ),
              "err",
            );
          button.disabled = true;
          try {
            await rpc(bridge, "assign_graduation_photo_uploader", {
              _promotion_id: bridge.tenant.id,
              _email: email,
            });
            input.value = "";
            notify(
              bridge,
              tr(
                bridge,
                "تم تعيين مسؤول رفع محدود لهذا الألبوم فقط.",
                "Un responsable de téléversement limité à cet album a été désigné.",
              ),
              "success",
            );
            await loadUploaders();
          } catch (error) {
            notify(bridge, error.message, "err");
          } finally {
            button.disabled = false;
          }
        });
      void loadUploaders();
    }
    if (canUpload) {
      const updateOverall = () => {
        const done = queue.filter((ctx) => ctx.done).length;
        progressBar.style.width = `${queue.length ? Math.round((done * 100) / queue.length) : 0}%`;
        retryButton.hidden = running || !queue.some((ctx) => !ctx.done);
      };
      const buildRows = (files) => {
        const list = card.querySelector("#graduationPhotoUploadRows");
        list.replaceChildren();
        queue = files.map((file, index) => {
          const row = document.createElement("div");
          row.className = "graduation-upload-row";
          row.innerHTML = `<b>${index + 1}. ${esc(file.name)}</b><div data-photo-row-status class="graduation-status-line">${tr(bridge, "بانتظار الرفع", "En attente")}</div><progress max="100" value="0"></progress>`;
          list.appendChild(row);
          return { file, row, done: false, analysis: null, cloudAsset: null, assetId: null };
        });
      };
      const processQueue = async (items) => {
        if (running) return;
        running = true;
        uploadButton.disabled = true;
        filesInput.disabled = true;
        retryButton.hidden = true;
        const worker = async () => {
          while (items.length) {
            const ctx = items.shift();
            try {
              await runPhotoAttempt(bridge, ctx, batchId, bridge.tenant.id);
            } catch (error) {
              updateRow(ctx, `${tr(bridge, "فشل", "Échec")}: ${error.message}`, 0);
              ctx.done = false;
            }
            updateOverall();
          }
        };
        await Promise.all(Array.from({ length: Math.min(3, items.length || 1) }, worker));
        running = false;
        uploadButton.disabled = false;
        filesInput.disabled = false;
        const successful = queue.filter((ctx) => ctx.done).length;
        status.textContent = `${tr(bridge, "اكتمل تسجيل", "Enregistrées")} ${successful} / ${queue.length} ${tr(bridge, "صورة. جارٍ حفظ حالة الدفعة…", "photos. Enregistrement de l’état du lot…")}`;
        try {
          const final = await rpc(bridge, "finalize_graduation_photo_batch", {
            _promotion_id: bridge.tenant.id,
            _batch_id: batchId,
          });
          canResumeBatch = final.status !== "complete";
          status.textContent = `${tr(bridge, "الدفعة", "Lot")} ${final.status}: ${final.uploaded}/${final.expected} · ${tr(bridge, "صور مؤكدة", "photos confirmées")} ${final.confirmed_photos} · ${tr(bridge, "مطابقات للمراجعة", "correspondances à vérifier")} ${final.review_matches}`;
          if (final.status === "complete") {
            const [delivery, cleanup] = await Promise.all([
              apiPost(bridge, "/api/public/push/graduate-status", {
                promotion_id: bridge.tenant.id,
                event: "photos_ready",
                batch_id: batchId,
              }).catch((error) => error),
              Number(final.queued_for_deletion) > 0
                ? apiPost(bridge, "/api/public/graduate-photos/cleanup-unmatched", {
                    promotion_id: bridge.tenant.id,
                    batch_id: batchId,
                  }).catch((error) => error)
                : Promise.resolve(null),
            ]);
            status.textContent += ` · ${pushDeliveryMessage(bridge, delivery)}`;
            if (cleanup) status.textContent += ` · ${cleanupResultMessage(bridge, cleanup)}`;
          }
        } catch (error) {
          status.textContent = `${tr(bridge, "تعذر إنهاء الدفعة", "Impossible de finaliser le lot")}: ${error.message}`;
        }
        updateOverall();
        await refreshAdminData();
      };
      uploadButton.addEventListener("click", async () => {
        const files = Array.from(filesInput.files || []);
        if (!files.length || files.length > MAX_FILES)
          return notify(
            bridge,
            tr(
              bridge,
              "عدد الصور المختارة غير مسموح؛ اختر مجموعة أصغر.",
              "Le nombre de photos sélectionnées n’est pas autorisé ; choisissez un groupe plus petit.",
            ),
            "err",
          );
        const invalid = files.find(
          (file) => !fileImageType(file) || file.size < 1 || file.size > MAX_FILE_SIZE,
        );
        if (invalid)
          return notify(
            bridge,
            `${invalid.name}: ${tr(bridge, "الملف غير مدعوم أو يتجاوز 25 ميغابايت. الأنواع المقبولة JPG وPNG وWEBP.", "format non pris en charge ou fichier supérieur à 25 Mo. Formats : JPG, PNG et WEBP.")}`,
            "err",
          );
        uploadButton.disabled = true;
        try {
          if (!batchId || !canResumeBatch) {
            batchId = await rpc(bridge, "create_graduation_photo_batch", {
              _promotion_id: bridge.tenant.id,
              _expected_count: files.length,
            });
            canResumeBatch = true;
            if (!UUID_RE.test(String(batchId))) throw new Error("INVALID_BATCH_ID");
          }
          buildRows(files);
          status.textContent = `${tr(bridge, "الدفعة", "Lot")} ${batchId.slice(0, 8)} · ${files.length} ${tr(bridge, "صورة", "photos")}`;
          filesInput.value = "";
          await processQueue([...queue]);
        } catch (error) {
          uploadButton.disabled = false;
          status.textContent = error.message;
          notify(bridge, error.message, "err");
        }
      });
      retryButton.addEventListener("click", async () => {
        if (!batchId) return;
        const failed = queue.filter((ctx) => !ctx.done);
        await processQueue([...failed]);
      });
      resumeBatch = (id) => {
        if (!UUID_RE.test(String(id || "")) || running) return;
        batchId = id;
        canResumeBatch = true;
        queue = [];
        card.querySelector("#graduationPhotoUploadRows").replaceChildren();
        status.textContent = `${tr(bridge, "تم اختيار الدفعة", "Lot sélectionné")} ${id.slice(0, 8)}. ${tr(bridge, "أعد اختيار الصور التي تريد استكمالها، ويفضل اختيار الملفات الأصلية نفسها.", "Sélectionnez à nouveau les photos à reprendre, de préférence les fichiers originaux.")}`;
        uploadButton.textContent = tr(
          bridge,
          "رفع / استكمال هذه الدفعة",
          "Téléverser / reprendre ce lot",
        );
        filesInput.focus();
      };
    }
    await refreshAdminData();
  }

  async function mountPlatformToggle(bridge, stack) {
    if (stack.querySelector("#graduationPhotoPlatformCard")) return;
    const { data: promotions, error } = await bridge.db.rpc(
      "platform_list_graduation_photo_promotions",
    );
    if (error || !Array.isArray(promotions) || !stack.isConnected) return;
    const card = document.createElement("section");
    card.id = "graduationPhotoPlatformCard";
    card.className = "graduate-card graduation-photo-card";
    card.innerHTML = `<h4>${tr(bridge, "إتاحة ألبوم صور التخرج", "Activer l’album de fin d’études")}</h4><p class="graduate-muted">${tr(bridge, "هذه الصلاحية للمشرف العام فقط. اختر الدفعة ثم فعّل الميزة أو عطّلها؛ تظل مغلقة افتراضياً.", "Réservé à l’administrateur général. Choisissez une promotion puis activez ou désactivez la fonctionnalité. Elle est désactivée par défaut.")}</p><label>${tr(bridge, "الدفعة", "Promotion")}<select class="input" id="graduationPhotoPromotion">${promotions.map((item) => `<option value="${esc(item.promotion_id)}" data-enabled="${item.enabled ? "true" : "false"}">${esc(item.promotion_number)} — ${esc(item.promotion_name)}</option>`).join("")}</select></label><label class="graduation-consent"><input type="checkbox" id="graduationPhotoEnabled"><span>${tr(bridge, "إتاحة تسجيل الوجه ورفع صور التخرج لهذه الدفعة", "Autoriser l’inscription faciale et le téléversement des photos")}</span></label><div class="graduate-actions"><button class="btn btn-primary btn-sm" id="graduationPhotoSaveFeature">${tr(bridge, "حفظ الإعداد", "Enregistrer")}</button></div><p class="graduate-muted" id="graduationPhotoToggleStatus" aria-live="polite"></p>`;
    stack.prepend(card);
    const select = card.querySelector("#graduationPhotoPromotion");
    const checkbox = card.querySelector("#graduationPhotoEnabled");
    const result = card.querySelector("#graduationPhotoToggleStatus");
    const sync = () => {
      checkbox.checked = select.selectedOptions[0]?.dataset.enabled === "true";
    };
    select.addEventListener("change", sync);
    sync();
    card.querySelector("#graduationPhotoSaveFeature").addEventListener("click", async (event) => {
      const button = event.currentTarget;
      button.disabled = true;
      try {
        await rpc(bridge, "platform_set_graduation_photos_enabled", {
          _promotion_id: select.value,
          _enabled: checkbox.checked,
        });
        select.selectedOptions[0].dataset.enabled = String(checkbox.checked);
        result.textContent = tr(
          bridge,
          "تم حفظ إعداد الميزة. قد يحتاج المستخدمون إلى إعادة تحميل الصفحة.",
          "Paramètre enregistré. Les utilisateurs devront peut-être recharger la page.",
        );
        if (select.value === bridge.tenant.id && bridge.state?.promo)
          bridge.state.promo.graduation_photos_enabled = checkbox.checked;
        notify(bridge, result.textContent, "success");
        if (select.value === bridge.tenant.id) {
          if (checkbox.checked) await mountManagerCard(bridge, stack);
          else {
            stack.querySelector("#graduationPhotoManagerCard")?.remove();
            document
              .querySelectorAll(".graduate-modal")
              .forEach((root) => root.querySelector("#graduateGraduationPhotosCard")?.remove());
          }
        }
      } catch (err) {
        result.textContent = err.message;
        notify(bridge, err.message, "err");
      } finally {
        button.disabled = false;
      }
    });
  }

  async function scanPanels(bridge) {
    if (!bridge?.tenant?.id) return;
    document.querySelectorAll(".graduate-modal").forEach((root) => {
      if (enabled(bridge) && root.querySelector("#graduatePhotoList"))
        mountGraduateCard(bridge, root).catch(() => {});
      else root.querySelector("#graduateGraduationPhotosCard")?.remove();
    });
    document.querySelectorAll(".graduate-admin-stack").forEach((stack) => {
      const ensure = async () => {
        await mountPlatformToggle(bridge, stack);
        await mountManagerCard(bridge, stack);
      };
      if (!stack.dataset.graduationPhotoScan) {
        stack.dataset.graduationPhotoScan = "pending";
        ensure().catch(() => {});
      }
    });
  }

  function start(bridge) {
    style();
    const observer = new MutationObserver(() => scanPanels(window.PromoMRFeatureBridge || bridge));
    observer.observe(document.documentElement, { childList: true, subtree: true });
    scanPanels(bridge);
    bridge.db.auth.onAuthStateChange(() => window.setTimeout(() => scanPanels(bridge), 0));
  }

  waitForBridge();
})();
