(() => {
  'use strict';

  const CONSENT_VERSION = 'graduation-face-consent-v1';
  const MAX_FILES = 500;
  const MAX_FILE_SIZE = 25 * 1024 * 1024;
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  let modelsPromise = null;
  let activeCameraDialog = null;
  const graduateMountPromises = new WeakMap();
  const GALLERY_REFRESH_INTERVAL_MS = 15000;

  const tr = (bridge, ar, fr) => String(bridge?.lang || bridge?.state?.lang || document.documentElement.lang || '').toLowerCase().startsWith('fr') ? fr : ar;
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const notify = (bridge, message, kind = 'info') => bridge?.toast?.(message, kind);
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
    if (!session?.access_token) throw new Error('AUTH_REQUIRED');
    const response = await fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', Authorization: `Bearer ${session.access_token}` },
      body: JSON.stringify(payload),
      cache: 'no-store',
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || `HTTP_${response.status}`);
    return result;
  }

  function renderGraduateGallery(bridge, list, photos) {
    if (!list) return;
    const rows = Array.isArray(photos) ? photos : [];
    const signature = rows.map((photo) => String(photo?.photo_id || '')).join('|');
    if (list.dataset.photoLoaded === 'true' && list.dataset.photoSignature === signature) return;
    list.dataset.photoSignature = signature;
    list.dataset.photoLoaded = 'true';
    list.replaceChildren();
    if (!rows.length) {
      const empty = document.createElement('p');
      empty.className = 'graduate-muted';
      empty.textContent = tr(bridge,
        'لا توجد صور منشورة مؤكدة لك بعد. تظهر الصور بعد اكتمال الدفعة واعتماد المطابقة؛ المطابقات غير المؤكدة تنتظر المراجعة. إذا سُجل قالبك بعد معالجة دفعة منشورة، اطلب من مسؤول الألبوم إعادة فحص صورها.',
        'Aucune photo publiée et confirmée pour le moment. Les photos apparaissent après la fin du lot et la confirmation de la correspondance ; les correspondances incertaines restent en attente de vérification. Si votre modèle a été enregistré après le traitement d’un lot publié, demandez au responsable de l’album de réexaminer ses photos.');
      list.appendChild(empty);
      return;
    }
    let cursor = 0;
    const gallery = document.createElement('div'); gallery.className = 'graduation-gallery'; list.appendChild(gallery);
    const more = document.createElement('button'); more.type = 'button'; more.className = 'btn btn-ghost btn-sm';
    const loadPage = async () => {
      if (more.disabled || !list.isConnected || list.dataset.photoSignature !== signature) return;
      more.disabled = true;
      const page = rows.slice(cursor, cursor + 24); cursor += page.length;
      const entries = await Promise.all(page.map(async (photo) => {
        try {
          const asset = await apiPost(bridge, '/api/public/graduate-photos/asset', { promotion_id: bridge.tenant.id, photo_id: photo.photo_id });
          return { photo, url: asset.url };
        } catch (_) { return { photo, url: '' }; }
      }));
      if (!list.isConnected || list.dataset.photoSignature !== signature) return;
      for (const { photo, url } of entries) {
        const item = document.createElement('article'); item.className = 'graduation-gallery-item'; item.dataset.photoId = String(photo.photo_id || '');
        if (!url) {
          const failed = document.createElement('p'); failed.className = 'graduate-muted';
          failed.textContent = tr(bridge, 'تعذر تحميل هذه الصورة الآن.', 'Impossible de charger cette photo pour le moment.');
          item.appendChild(failed); gallery.appendChild(item); continue;
        }
        const image = document.createElement('img'); image.loading = 'lazy';
        image.alt = tr(bridge, 'صورة تخرج مؤكدة', 'Photo de fin d’études confirmée'); image.src = url;
        const link = document.createElement('a'); link.target = '_blank'; link.rel = 'noopener noreferrer'; link.href = url;
        link.textContent = tr(bridge, 'فتح / تنزيل الصورة', 'Ouvrir / télécharger');
        item.append(image, link); gallery.appendChild(item);
      }
      if (cursor < rows.length) {
        more.disabled = false;
        more.textContent = `${tr(bridge, 'تحميل صور إضافية', 'Charger plus de photos')} (${rows.length - cursor})`;
      } else more.remove();
    };
    more.textContent = `${tr(bridge, 'تحميل صور إضافية', 'Charger plus de photos')} (${rows.length})`;
    more.addEventListener('click', () => { void loadPage(); });
    list.appendChild(more);
    void loadPage();
  }

  async function refreshGraduatePhotosOnly(bridge, root) {
    const list = root.querySelector('#graduateGraduationGallery');
    if (!list || !root.isConnected) return;
    try {
      const photos = await rpc(bridge, 'get_my_graduation_photos', { _promotion_id: bridge.tenant.id });
      if (list.isConnected) renderGraduateGallery(bridge, list, photos);
    } catch (error) {
      console.warn('[PROMO MR] published graduation photos could not be refreshed', error);
      if (list.isConnected && list.dataset.photoLoaded !== 'true') {
        list.textContent = tr(bridge, 'تعذر تحميل الصور المنشورة الآن. ستتم إعادة المحاولة تلقائياً.', 'Impossible de charger les photos publiées. Une nouvelle tentative sera effectuée automatiquement.');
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
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('focus', onWindowFocus);
      observer.disconnect();
      if (channel) { try { bridge.db.removeChannel(channel); } catch (_) {} }
    };
    const refresh = async () => {
      if (stopped || refreshing || document.hidden || !card.isConnected || !root.isConnected || !enabled(bridge)) return;
      refreshing = true;
      try { await refreshGraduatePhotosOnly(bridge, root); }
      finally { refreshing = false; }
    };
    const onVisibilityChange = () => { if (!document.hidden) void refresh(); };
    const onWindowFocus = () => { void refresh(); };
    const timer = window.setInterval(() => { void refresh(); }, GALLERY_REFRESH_INTERVAL_MS);
    const observer = new MutationObserver(() => { if (!card.isConnected || !root.isConnected) cleanup(); });
    observer.observe(document.documentElement, { childList: true, subtree: true });
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('focus', onWindowFocus);
    try {
      channel = bridge.db.channel(`graduation-gallery-${bridge.tenant.id}-${userId}`)
        .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'graduate_notifications', filter: `promotion_id=eq.${bridge.tenant.id}` }, (payload) => {
          const notice = payload?.new;
          if (notice?.user_id === userId && String(notice.url || '').includes('graduation-')) void refresh();
        })
        .subscribe((status) => { if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') console.warn('[PROMO MR] graduation gallery realtime unavailable; polling fallback enabled'); });
    } catch (error) { console.warn('[PROMO MR] graduation gallery realtime subscription unavailable', error); }
    card._graduateGalleryCleanup = cleanup;
  }

  function style() {
    if (document.getElementById('graduation-photos-style')) return;
    const node = document.createElement('style');
    node.id = 'graduation-photos-style';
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
    if (!window.faceapi) throw new Error('FACE_LIBRARY_UNAVAILABLE');
    if (!modelsPromise) modelsPromise = Promise.all([
      window.faceapi.nets.tinyFaceDetector.loadFromUri('/site/models'),
      window.faceapi.nets.faceLandmark68Net.loadFromUri('/site/models'),
      window.faceapi.nets.faceRecognitionNet.loadFromUri('/site/models'),
    ]);
    await modelsPromise;
  }

  function openPhotoDialog(bridge, html, className = '') {
    const root = bridge.openModal(`<div class="modal graduate-modal ${className}" dir="${tr(bridge, 'rtl', 'ltr')}" lang="${tr(bridge, 'ar', 'fr')}">${html}</div>`);
    root.querySelectorAll('[data-photo-close]').forEach((button) => button.addEventListener('click', () => root.remove()));
    return root;
  }

  async function refreshGraduateCard(bridge, root, accountId) {
    if (!enabled(bridge) || !root.isConnected) return;
    const promotionId = bridge.tenant.id;
    const [profileResult, photosResult] = await Promise.allSettled([
      rpc(bridge, 'get_my_graduation_face_profile', { _promotion_id: promotionId }),
      rpc(bridge, 'get_my_graduation_photos', { _promotion_id: promotionId }),
    ]);
    const panel = root.querySelector('#graduateFaceProfileStatus');
    const list = root.querySelector('#graduateGraduationGallery');
    const controls = root.querySelector('#graduateFaceControls');
    if (!panel || !list || !controls) return;
    if (profileResult.status === 'fulfilled') {
      const profile = profileResult.value;
      const enrolled = profile?.enrolled === true;
      panel.textContent = enrolled
        ? tr(bridge, `قالب وجهك محفوظ بموافقتك منذ ${new Date(profile.consented_at).toLocaleDateString('ar')}. لا تظهر هنا إلا صور الدفعات المكتملة والمطابقات المؤكدة؛ وتُحدّث النتائج تلقائياً بعد النشر أو المراجعة.`, `Votre modèle facial est enregistré avec votre consentement depuis le ${new Date(profile.consented_at).toLocaleDateString('fr-FR')}. Seules les photos des lots terminés et les correspondances confirmées s’affichent ici ; les résultats sont actualisés automatiquement après publication ou vérification.`)
        : tr(bridge, 'لم تسجل قالب وجهك بعد. التسجيل اختياري.', 'Vous n’avez pas encore enregistré votre modèle facial. L’inscription est facultative.');
      controls.innerHTML = enrolled
        ? `<button type="button" class="btn btn-ghost btn-sm" data-face-enroll>${tr(bridge, 'تحديث قالب الوجه', 'Mettre à jour le modèle facial')}</button>`
        : `<button type="button" class="btn btn-primary btn-sm" data-face-enroll>${tr(bridge, 'فتح الكاميرا وتسجيل الوجه', 'Ouvrir la caméra et enregistrer le visage')}</button>`;
      controls.querySelector('[data-face-enroll]')?.addEventListener('click', () => openConsentCamera(bridge, root, accountId));
    } else {
      console.warn('[PROMO MR] graduation face profile could not be loaded', profileResult.reason);
      panel.textContent = tr(bridge, 'تعذر التحقق من حالة قالب الوجه الآن. ستتم إعادة المحاولة عند تحديث الصفحة.', 'Impossible de vérifier le modèle facial pour le moment. Réessayez en actualisant la page.');
      controls.replaceChildren();
    }
    if (photosResult.status === 'fulfilled') renderGraduateGallery(bridge, list, photosResult.value);
    else {
      console.warn('[PROMO MR] graduation photos could not be loaded', photosResult.reason);
      if (list.dataset.photoLoaded !== 'true') {
        list.textContent = tr(bridge, 'تعذر تحميل الصور المنشورة الآن. ستتم إعادة المحاولة تلقائياً.', 'Impossible de charger les photos publiées. Une nouvelle tentative sera effectuée automatiquement.');
      }
    }
    if (new URLSearchParams(location.search).has('graduation-batch') || new URLSearchParams(location.search).has('graduation-review')) {
      root.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
  }

  async function openConsentCamera(bridge, parent, accountId) {
    const root = openPhotoDialog(bridge, `<div class="modal-head"><h3>${tr(bridge, 'تسجيل قالب الوجه بموافقة صريحة', 'Enregistrer le modèle facial avec consentement')}</h3><button class="icon-btn" data-photo-close aria-label="${tr(bridge, 'إغلاق', 'Fermer')}">×</button></div>
      <div class="modal-body"><p class="graduate-muted">${tr(bridge, 'يُستخدم القالب لمطابقة صور التخرج داخل دفعتك فقط. لا تُحفظ صورة الكاميرا ولا تُرفع إلى Cloudinary؛ يُرسل واصف رقمي فقط. التسجيل اختياري، ويمكنك تحديث القالب لاحقاً بموافقة جديدة. المطابقة الآلية ليست مضمونة تماماً.', 'Le modèle sert uniquement à rechercher vos photos dans votre promotion. La photo de la caméra n’est ni enregistrée ni téléversée vers Cloudinary ; seul un descripteur numérique est transmis. L’inscription est facultative et le modèle peut être mis à jour avec un nouveau consentement. La reconnaissance automatique n’est pas infaillible.')}</p>
      <label class="graduation-consent"><input id="graduationFaceConsent" type="checkbox"><span>${tr(bridge, 'أوافق على معالجة قالب وجهي لمطابقة صور التخرج وفق الشرح أعلاه.', 'Je consens au traitement de mon modèle facial pour rechercher mes photos de fin d’études, comme expliqué ci-dessus.')}</span></label>
      <video id="graduationFaceVideo" class="graduation-photo-video" playsinline muted></video><p id="graduationFaceStatus" class="graduation-status-line" aria-live="polite"></p>
      <div class="graduate-actions"><button type="button" class="btn btn-ghost" id="graduationCameraStart">${tr(bridge, 'السماح بالكاميرا', 'Autoriser la caméra')}</button><button type="button" class="btn btn-primary" id="graduationFaceCapture" disabled>${tr(bridge, 'استخراج القالب وحفظه', 'Extraire et enregistrer le modèle')}</button><button type="button" class="btn btn-ghost" data-photo-close>${tr(bridge, 'إلغاء', 'Annuler')}</button></div></div>`, 'graduation-face-dialog');
    const video = root.querySelector('#graduationFaceVideo');
    const status = root.querySelector('#graduationFaceStatus');
    const start = root.querySelector('#graduationCameraStart');
    const capture = root.querySelector('#graduationFaceCapture');
    const consent = root.querySelector('#graduationFaceConsent');
    let stream = null;
    let cameraCancelled = false;
    let cameraOpening = false;
    const stop = () => {
      stream?.getTracks().forEach((track) => track.stop());
      stream = null; video.srcObject = null;
      if (!cameraOpening && activeCameraDialog === root) activeCameraDialog = null;
    };
    root.querySelectorAll('[data-photo-close]').forEach((button) => button.addEventListener('click', stop));
    const cleanupObserver = new MutationObserver(() => { if (!root.isConnected) { stop(); cleanupObserver.disconnect(); } });
    cleanupObserver.observe(document.body, { childList: true, subtree: true });
    start.addEventListener('click', async () => {
      if (!consent.checked) return notify(bridge, tr(bridge, 'يجب الموافقة قبل فتح الكاميرا.', 'Veuillez donner votre consentement avant d’ouvrir la caméra.'), 'err');
      if (activeCameraDialog && activeCameraDialog !== root) return notify(bridge, tr(bridge, 'أغلق جلسة الكاميرا الأخرى أولاً.', 'Fermez d’abord l’autre session caméra.'), 'err');
      if (!navigator.mediaDevices?.getUserMedia) return notify(bridge, tr(bridge, 'الكاميرا غير متاحة. استخدم متصفحاً آمناً يدعم الكاميرا.', 'La caméra n’est pas disponible. Utilisez un navigateur sécurisé compatible.'), 'err');
      activeCameraDialog = root; cameraCancelled = false;
      start.disabled = true; status.textContent = tr(bridge, 'جارٍ فتح الكاميرا وتحميل نماذج الكشف…', 'Ouverture de la caméra et chargement des modèles…');
      try {
        await loadFaceModels();
        if (!consent.checked || cameraCancelled || !root.isConnected) throw new Error('CONSENT_REQUIRED');
        cameraOpening = true;
        const grantedStream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } } });
        cameraOpening = false;
        if (!consent.checked || cameraCancelled || !root.isConnected) { grantedStream.getTracks().forEach((track) => track.stop()); throw new Error('CONSENT_REQUIRED'); }
        stream = grantedStream;
        video.srcObject = stream; await video.play(); capture.disabled = false;
        status.textContent = tr(bridge, 'ضع وجهك كاملاً داخل الإطار بإضاءة واضحة، ثم التقط القالب.', 'Placez votre visage entier dans le cadre, avec un bon éclairage, puis capturez le modèle.');
      } catch (error) {
        cameraOpening = false; start.disabled = false; capture.disabled = true; stop(); status.textContent = error.message || '';
        if (error.message !== 'CONSENT_REQUIRED') notify(bridge, tr(bridge, 'تعذر فتح الكاميرا أو تحميل النماذج. تحقق من إذن الكاميرا والاتصال.', 'Impossible d’ouvrir la caméra ou de charger les modèles. Vérifiez les autorisations et la connexion.'), 'err');
      }
    });
    consent.addEventListener('change', () => {
      if (consent.checked) return;
      cameraCancelled = true; stop(); capture.disabled = true; start.disabled = false;
      status.textContent = tr(bridge, 'سُحبت الموافقة؛ أُغلقت الكاميرا. وافق مجدداً لبدء جلسة جديدة.', 'Consentement retiré ; caméra fermée. Donnez à nouveau votre accord pour démarrer une nouvelle session.');
    });
    capture.addEventListener('click', async () => {
      if (!consent.checked || !stream?.getVideoTracks().some((track) => track.readyState === 'live')) {
        capture.disabled = true; stop(); return notify(bridge, tr(bridge, 'يلزم إبقاء الموافقة والكاميرا مفعّلتين لحظة الالتقاط.', 'Le consentement et la caméra doivent rester actifs au moment de la capture.'), 'err');
      }
      capture.disabled = true; status.textContent = tr(bridge, 'جارٍ فحص الصورة محلياً وحفظ القالب…', 'Analyse locale et enregistrement du modèle…');
      try {
        await loadFaceModels();
        const detections = await window.faceapi.detectAllFaces(video, new window.faceapi.TinyFaceDetectorOptions({ inputSize: 416, scoreThreshold: 0.6 })).withFaceLandmarks().withFaceDescriptors();
        if (!consent.checked || cameraCancelled || !stream?.getVideoTracks().some((track) => track.readyState === 'live')) throw new Error('CONSENT_REQUIRED');
        if (detections.length !== 1 || detections[0].detection.score < 0.6) throw new Error(tr(bridge, 'يجب ظهور وجه واحد واضح فقط داخل الإطار.', 'Un seul visage net doit apparaître dans le cadre.'));
        const descriptor = Array.from(detections[0].descriptor);
        if (descriptor.length !== 128 || descriptor.some((value) => !Number.isFinite(value))) throw new Error('INVALID_FACE_TEMPLATE');
        if (!consent.checked || cameraCancelled) throw new Error('CONSENT_REQUIRED');
        await rpc(bridge, 'save_my_graduation_face_profile', { _promotion_id: bridge.tenant.id, _descriptor: descriptor, _consent_version: CONSENT_VERSION });
        stop(); root.remove(); notify(bridge, tr(bridge, 'تم حفظ قالب الوجه بموافقتك. لم تُرفع صورة الكاميرا.', 'Le modèle facial a été enregistré avec votre consentement. La photo de la caméra n’a pas été téléversée.'), 'success');
        await refreshGraduateCard(bridge, parent, accountId);
      } catch (error) {
        capture.disabled = !consent.checked || !stream?.getVideoTracks().some((track) => track.readyState === 'live'); status.textContent = error.message || '';
        notify(bridge, error.message || tr(bridge, 'تعذر حفظ قالب الوجه.', 'Impossible d’enregistrer le modèle facial.'), 'err');
      }
    });
  }

  async function mountGraduateCard(bridge, root) {
    if (!enabled(bridge) || root.querySelector('#graduateGraduationPhotosCard')) return;
    const pending = graduateMountPromises.get(root);
    if (pending) return pending;
    const mountPromise = (async () => {
      const anchor = root.querySelector('#graduatePhotoList')?.closest('.graduate-card');
      if (!anchor) return;
      const session = await currentSession(bridge).catch(() => null);
      if (!session?.user?.id) return;
      const { data: account, error } = await bridge.db.from('graduate_accounts').select('id,user_id').eq('promotion_id', bridge.tenant.id).eq('user_id', session.user.id).maybeSingle();
      if (error || !account?.id || !root.isConnected || root.querySelector('#graduateGraduationPhotosCard')) return;
      const card = document.createElement('section'); card.id = 'graduateGraduationPhotosCard'; card.className = 'graduate-card graduation-photo-card';
      card.innerHTML = `<h4>${tr(bridge, 'ألبوم صور التخرج', 'Album de fin d’études')}</h4><p id="graduateFaceProfileStatus" class="graduate-muted">${tr(bridge, 'جارٍ التحقق من حالة القالب…', 'Vérification du modèle facial…')}</p><div id="graduateFaceControls" class="graduate-actions"></div><hr><div id="graduateGraduationGallery"><p class="graduate-muted">${tr(bridge, 'جارٍ تحميل صورك المؤكدة…', 'Chargement de vos photos confirmées…')}</p></div>`;
      anchor.insertAdjacentElement('afterend', card);
      try { await refreshGraduateCard(bridge, root, account.id); }
      catch (err) {
        card.querySelector('#graduateFaceProfileStatus').textContent = tr(bridge, 'تعذر تحميل حالة الألبوم الآن. ستتم إعادة المحاولة تلقائياً.', 'Impossible de charger l’album pour le moment. Une nouvelle tentative sera effectuée automatiquement.');
        console.warn('[PROMO MR] graduation album initial load failed', err);
      }
      if (card.isConnected) watchGraduatePhotos(bridge, root, card, session.user.id);
    })();
    graduateMountPromises.set(root, mountPromise);
    try { await mountPromise; }
    finally { if (graduateMountPromises.get(root) === mountPromise) graduateMountPromises.delete(root); }
  }

  function updateRow(ctx, text, percent = 0) {
    const row = ctx.row;
    if (!row?.isConnected) return;
    row.querySelector('[data-photo-row-status]').textContent = text;
    row.querySelector('progress').value = Math.max(0, Math.min(100, percent));
  }

  function fileImageType(file) {
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    const types = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
    return ['image/jpeg', 'image/png', 'image/webp'].includes(file.type) ? file.type : types[ext] || '';
  }

  async function describePhoto(file) {
    await loadFaceModels();
    const sourceUrl = URL.createObjectURL(file);
    const image = new Image();
    try {
      await new Promise((resolve, reject) => { image.onload = resolve; image.onerror = () => reject(new Error('INVALID_IMAGE_FILE')); image.src = sourceUrl; });
      if (image.naturalWidth < 80 || image.naturalHeight < 80 || image.naturalWidth > 30000 || image.naturalHeight > 30000) throw new Error('INVALID_IMAGE_DIMENSIONS');
      const detections = await window.faceapi.detectAllFaces(image, new window.faceapi.TinyFaceDetectorOptions({ inputSize: 416, scoreThreshold: 0.55 })).withFaceLandmarks().withFaceDescriptors();
      if (detections.length > 50) throw new Error('TOO_MANY_FACES_IN_IMAGE');
      const faces = detections.filter((d) => d.detection.score >= 0.55).map((d) => Array.from(d.descriptor));
      return { width: image.naturalWidth, height: image.naturalHeight, faces };
    } finally { URL.revokeObjectURL(sourceUrl); }
  }

  function uploadToCloudinary(cloudName, apiKey, params, file, onProgress) {
    return new Promise((resolve, reject) => {
      const data = new FormData();
      data.append('file', file);
      data.append('api_key', apiKey);
      data.append('timestamp', String(params.timestamp));
      data.append('public_id', params.public_id);
      data.append('type', params.type);
      data.append('overwrite', String(params.overwrite));
      data.append('signature', params.signature);
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudName)}/image/upload`);
      xhr.upload.onprogress = (event) => { if (event.lengthComputable) onProgress(Math.round(100 * event.loaded / event.total)); };
      xhr.onerror = () => reject(new Error('CLOUDINARY_NETWORK_ERROR'));
      xhr.onload = () => {
        let result = {};
        try { result = JSON.parse(xhr.responseText || '{}'); } catch (_) {}
        if (xhr.status < 200 || xhr.status >= 300) return reject(new Error(result?.error?.message || `CLOUDINARY_HTTP_${xhr.status}`));
        resolve(result);
      };
      xhr.send(data);
    });
  }

  async function stableAssetId(file) {
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer()));
    const bytes = digest.slice(0, 16);
    bytes[6] = (bytes[6] & 0x0f) | 0x50;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (value) => value.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }

  async function runPhotoAttempt(bridge, ctx, batchId, promotionId) {
    updateRow(ctx, tr(bridge, 'تحليل الوجوه محلياً…', 'Analyse locale des visages…'), 0);
    if (!ctx.analysis) ctx.analysis = await describePhoto(ctx.file);
    if (!ctx.assetId) ctx.assetId = await stableAssetId(ctx.file);
    if (!ctx.cloudAsset) {
      const signed = await apiPost(bridge, '/api/public/graduate-photos/sign-upload', { promotion_id: promotionId, batch_id: batchId, asset_id: ctx.assetId });
      updateRow(ctx, tr(bridge, 'رفع الصورة إلى Cloudinary…', 'Téléversement vers Cloudinary…'), 0);
      const cloudAsset = await uploadToCloudinary(signed.cloud_name, signed.api_key, signed, ctx.file, (pct) => updateRow(ctx, `${tr(bridge, 'جارٍ الرفع', 'Téléversement')} ${pct}%`, pct));
      if (cloudAsset.public_id !== signed.public_id || !Number.isInteger(Number(cloudAsset.version))) throw new Error('INVALID_CLOUDINARY_RESPONSE');
      ctx.cloudAsset = cloudAsset;
    }
    updateRow(ctx, tr(bridge, 'تسجيل المطابقة الآمن…', 'Enregistrement sécurisé des correspondances…'), 100);
    const format = String(ctx.cloudAsset.format || '').toLowerCase();
    if (!['jpg', 'jpeg', 'png', 'webp'].includes(format)) throw new Error('UNSUPPORTED_IMAGE_FORMAT');
    await rpc(bridge, 'record_graduation_photo', {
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
    ctx.done = true; ctx.analysis = null;
    updateRow(ctx, tr(bridge, `اكتملت (${faceCount} وجه/وجوه)`, `Terminé (${faceCount} visage(s))`), 100);
  }

  async function loadAdminData(bridge, panel, isManager, onResume) {
    if (!enabled(bridge)) return;
    if (isManager) {
      const batches = await rpc(bridge, 'list_graduation_photo_batches', { _promotion_id: bridge.tenant.id, _limit: 10 }).catch(() => []);
      const target = panel.querySelector('[data-batch-list]');
      target.innerHTML = (batches || []).map((batch) => `<div class="graduation-batch-row"><b>${esc(tr(bridge, 'دفعة', 'Lot'))} ${esc(batch.batch_id.slice(0, 8))}</b> · ${esc(batch.status)}<br><span class="graduate-muted">${esc(batch.uploaded_count)} / ${esc(batch.expected_count)} · ${tr(bridge, 'فاشلة', 'échouées')} ${esc(batch.failed_count || 0)} · ${esc(batch.created_at ? new Date(batch.created_at).toLocaleString() : '')}</span>${batch.status !== 'complete' && Number(batch.uploaded_count) < Number(batch.expected_count) ? `<div class="graduate-actions"><button type="button" class="btn btn-ghost btn-sm" data-resume-batch="${esc(batch.batch_id)}">${tr(bridge, 'استكمال هذه الدفعة', 'Reprendre ce lot')}</button></div>` : ''}</div>`).join('') || `<p class="graduate-muted">${tr(bridge, 'لا توجد دفعات رفع بعد.', 'Aucun lot téléversé.')}</p>`;
      target.querySelectorAll('[data-resume-batch]').forEach((button) => button.addEventListener('click', () => onResume?.(button.dataset.resumeBatch)));
      const reviews = await rpc(bridge, 'list_graduation_photo_review_queue', { _promotion_id: bridge.tenant.id, _limit: 30 }).catch(() => []);
      const reviewList = panel.querySelector('[data-review-list]');
      reviewList.replaceChildren();
      if (!reviews?.length) reviewList.innerHTML = `<p class="graduate-muted">${tr(bridge, 'لا توجد مطابقات بانتظار المراجعة.', 'Aucune correspondance en attente de vérification.')}</p>`;
      else for (const item of reviews) {
        const row = document.createElement('article'); row.className = 'graduation-review-row';
        row.innerHTML = `<b>${esc(item.full_name || '')}</b> · <bdi dir="ltr">${esc(item.registration_number || '')}</bdi><br><span class="graduate-muted">${tr(bridge, 'مسافة المطابقة', 'Distance')} ${Number(item.distance).toFixed(3)}</span><div class="graduate-actions"><button class="btn btn-primary btn-sm" data-review-confirm>${tr(bridge, 'تأكيد المطابقة', 'Confirmer')}</button><button class="btn btn-danger btn-sm" data-review-reject>${tr(bridge, 'رفض المطابقة', 'Rejeter')}</button><a class="btn btn-ghost btn-sm" target="_blank" rel="noopener" data-review-photo>${tr(bridge, 'جاري إنشاء رابط خاص…', 'Création du lien privé…')}</a></div>`;
        const photoLink = row.querySelector('[data-review-photo]');
        apiPost(bridge, '/api/public/graduate-photos/asset', { promotion_id: bridge.tenant.id, photo_id: item.photo_id }).then((asset) => { photoLink.href = asset.url; photoLink.textContent = tr(bridge, 'فتح/تنزيل الصورة', 'Ouvrir/télécharger'); }).catch(() => { photoLink.remove(); });
        const review = async (decision, button) => {
          button.disabled = true;
          try {
            await rpc(bridge, 'review_graduation_photo_match', { _promotion_id: bridge.tenant.id, _match_id: item.match_id, _decision: decision });
            if (decision === 'confirm') await apiPost(bridge, '/api/public/push/graduate-status', { promotion_id: bridge.tenant.id, event: 'photos_ready', match_id: item.match_id }).catch(() => null);
            notify(bridge, tr(bridge, decision === 'confirm' ? 'تم تأكيد المطابقة وإشعار الخريج.' : 'تم رفض المطابقة.', decision === 'confirm' ? 'Correspondance confirmée et diplômé notifié.' : 'Correspondance rejetée.'), 'success');
            await loadAdminData(bridge, panel, isManager, onResume);
          } catch (error) { button.disabled = false; notify(bridge, error.message, 'err'); }
        };
        row.querySelector('[data-review-confirm]').addEventListener('click', (event) => review('confirm', event.currentTarget));
        row.querySelector('[data-review-reject]').addEventListener('click', (event) => review('reject', event.currentTarget));
        reviewList.appendChild(row);
      }
    }
  }

  async function mountManagerCard(bridge, stack) {
    if (!enabled(bridge) || stack.querySelector('#graduationPhotoManagerCard')) return;
    const { data: canManage } = await bridge.db.rpc('can_manage_graduate_role', { _promotion_id: bridge.tenant.id, _role: 'super_admin' });
    if (canManage !== true || !stack.isConnected || !enabled(bridge)) return;
    const card = document.createElement('section'); card.id = 'graduationPhotoManagerCard'; card.className = 'graduate-card graduation-photo-card';
    card.innerHTML = `<h4>${tr(bridge, 'رفع ومراجعة صور التخرج', 'Téléverser et vérifier les photos')}</h4>
      <p class="graduate-muted">${tr(bridge, 'اختر من صورة واحدة إلى 500 صورة. تُرفع الصور مباشرةً إلى Cloudinary كأصول authenticated؛ تُحلل الوجوه في المتصفح ولا تحفظ واصفات وجوه الصور في قاعدة البيانات. المطابقات غير الواثقة تذهب إلى المراجعة.', 'Sélectionnez de 1 à 500 photos. Les originaux sont téléversés directement vers Cloudinary en accès authenticated. Les visages sont analysés dans le navigateur ; les descripteurs détectés ne sont pas conservés en base. Les correspondances incertaines sont mises en vérification.')}</p>
      <label>${tr(bridge, 'صور الدفعة', 'Photos de la promotion')}<input id="graduationPhotoFiles" class="graduate-file" type="file" accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp" multiple></label>
      <div class="graduate-actions"><button type="button" class="btn btn-primary btn-sm" id="graduationPhotoUpload">${tr(bridge, 'بدء رفع الدفعة', 'Démarrer le téléversement')}</button><button type="button" class="btn btn-ghost btn-sm" id="graduationPhotoRetry" hidden>${tr(bridge, 'إعادة محاولة الصور الفاشلة', 'Réessayer les photos échouées')}</button></div>
      <div class="graduation-progress" aria-hidden="true"><span id="graduationPhotoOverallProgress" style="width:0%"></span></div><p id="graduationPhotoUploadStatus" class="graduation-status-line" aria-live="polite"></p>
      <div id="graduationPhotoUploadRows" class="graduation-upload-list"></div><hr><h4>${tr(bridge, 'الدفعات الأخيرة', 'Lots récents')}</h4><div data-batch-list class="graduation-batch-list"></div><hr><h4>${tr(bridge, 'مراجعة المطابقات غير المؤكدة', 'Vérification des correspondances incertaines')}</h4><div data-review-list class="graduation-review-list"></div>`;
    stack.prepend(card);
    const filesInput = card.querySelector('#graduationPhotoFiles');
    const uploadButton = card.querySelector('#graduationPhotoUpload');
    const retryButton = card.querySelector('#graduationPhotoRetry');
    const status = card.querySelector('#graduationPhotoUploadStatus');
    const progressBar = card.querySelector('#graduationPhotoOverallProgress');
    let queue = [];
    let batchId = null;
    let canResumeBatch = false;
    let running = false;
    const manager = true;
    const updateOverall = () => {
      const done = queue.filter((ctx) => ctx.done).length;
      progressBar.style.width = `${queue.length ? Math.round(done * 100 / queue.length) : 0}%`;
      retryButton.hidden = running || !queue.some((ctx) => !ctx.done);
    };
    const buildRows = (files) => {
      const list = card.querySelector('#graduationPhotoUploadRows'); list.replaceChildren();
      queue = files.map((file, index) => {
        const row = document.createElement('div'); row.className = 'graduation-upload-row';
        row.innerHTML = `<b>${index + 1}. ${esc(file.name)}</b><div data-photo-row-status class="graduation-status-line">${tr(bridge, 'بانتظار الرفع', 'En attente')}</div><progress max="100" value="0"></progress>`;
        list.appendChild(row); return { file, row, done: false, analysis: null, cloudAsset: null, assetId: null };
      });
    };
    const processQueue = async (items) => {
      if (running) return;
      running = true; uploadButton.disabled = true; filesInput.disabled = true; retryButton.hidden = true;
      const worker = async () => {
        while (items.length) {
          const ctx = items.shift();
          try { await runPhotoAttempt(bridge, ctx, batchId, bridge.tenant.id); }
          catch (error) { updateRow(ctx, `${tr(bridge, 'فشل', 'Échec')}: ${error.message}`, 0); ctx.done = false; }
          updateOverall();
        }
      };
      await Promise.all(Array.from({ length: Math.min(3, items.length || 1) }, worker));
      running = false; uploadButton.disabled = false; filesInput.disabled = false;
      const successful = queue.filter((ctx) => ctx.done).length;
      status.textContent = `${tr(bridge, 'اكتمل تسجيل', 'Enregistrées')} ${successful} / ${queue.length} ${tr(bridge, 'صورة. جارٍ حفظ حالة الدفعة…', 'photos. Enregistrement de l’état du lot…')}`;
      try {
        const final = await rpc(bridge, 'finalize_graduation_photo_batch', { _promotion_id: bridge.tenant.id, _batch_id: batchId });
        canResumeBatch = final.status !== 'complete';
        status.textContent = `${tr(bridge, 'الدفعة', 'Lot')} ${final.status}: ${final.uploaded}/${final.expected} · ${tr(bridge, 'صور مؤكدة', 'photos confirmées')} ${final.confirmed_photos} · ${tr(bridge, 'مطابقات للمراجعة', 'correspondances à vérifier')} ${final.review_matches}`;
        if (final.status === 'complete') await apiPost(bridge, '/api/public/push/graduate-status', { promotion_id: bridge.tenant.id, event: 'photos_ready', batch_id: batchId }).catch(() => null);
      } catch (error) { status.textContent = `${tr(bridge, 'تعذر إنهاء الدفعة', 'Impossible de finaliser le lot')}: ${error.message}`; }
      updateOverall();
      await loadAdminData(bridge, card, manager, resumeBatch);
    };
    uploadButton.addEventListener('click', async () => {
      const files = Array.from(filesInput.files || []);
      if (!files.length || files.length > MAX_FILES) return notify(bridge, tr(bridge, 'اختر من صورة واحدة إلى 500 صورة فقط.', 'Sélectionnez de 1 à 500 photos.'), 'err');
      const invalid = files.find((file) => !fileImageType(file) || file.size < 1 || file.size > MAX_FILE_SIZE);
      if (invalid) return notify(bridge, `${invalid.name}: ${tr(bridge, 'الملف غير مدعوم أو يتجاوز 25 ميغابايت. الأنواع المقبولة JPG وPNG وWEBP.', 'format non pris en charge ou fichier supérieur à 25 Mo. Formats : JPG, PNG et WEBP.')}`, 'err');
      uploadButton.disabled = true;
      try {
        if (!batchId || !canResumeBatch) {
          batchId = await rpc(bridge, 'create_graduation_photo_batch', { _promotion_id: bridge.tenant.id, _expected_count: files.length });
          canResumeBatch = true;
          if (!UUID_RE.test(String(batchId))) throw new Error('INVALID_BATCH_ID');
        }
        buildRows(files); status.textContent = `${tr(bridge, 'الدفعة', 'Lot')} ${batchId.slice(0, 8)} · ${files.length} ${tr(bridge, 'صورة', 'photos')}`;
        filesInput.value = '';
        await processQueue([...queue]);
      } catch (error) { uploadButton.disabled = false; status.textContent = error.message; notify(bridge, error.message, 'err'); }
    });
    retryButton.addEventListener('click', async () => {
      if (!batchId) return;
      const failed = queue.filter((ctx) => !ctx.done);
      await processQueue([...failed]);
    });
    const resumeBatch = (id) => {
      if (!UUID_RE.test(String(id || '')) || running) return;
      batchId = id; canResumeBatch = true; queue = []; card.querySelector('#graduationPhotoUploadRows').replaceChildren();
      status.textContent = `${tr(bridge, 'تم اختيار الدفعة', 'Lot sélectionné')} ${id.slice(0, 8)}. ${tr(bridge, 'أعد اختيار الصور التي تريد استكمالها، ويفضل اختيار الملفات الأصلية نفسها.', 'Sélectionnez à nouveau les photos à reprendre, de préférence les fichiers originaux.')}`;
      uploadButton.textContent = tr(bridge, 'رفع / استكمال هذه الدفعة', 'Téléverser / reprendre ce lot');
      filesInput.focus();
    };
    await loadAdminData(bridge, card, manager, resumeBatch);
  }

  async function mountPlatformToggle(bridge, stack) {
    if (stack.querySelector('#graduationPhotoPlatformCard')) return;
    const { data: promotions, error } = await bridge.db.rpc('platform_list_graduation_photo_promotions');
    if (error || !Array.isArray(promotions) || !stack.isConnected) return;
    const card = document.createElement('section'); card.id = 'graduationPhotoPlatformCard'; card.className = 'graduate-card graduation-photo-card';
    card.innerHTML = `<h4>${tr(bridge, 'إتاحة ألبوم صور التخرج', 'Activer l’album de fin d’études')}</h4><p class="graduate-muted">${tr(bridge, 'هذه الصلاحية للمشرف العام فقط. اختر الدفعة ثم فعّل الميزة أو عطّلها؛ تظل مغلقة افتراضياً.', 'Réservé à l’administrateur général. Choisissez une promotion puis activez ou désactivez la fonctionnalité. Elle est désactivée par défaut.')}</p><label>${tr(bridge, 'الدفعة', 'Promotion')}<select class="input" id="graduationPhotoPromotion">${promotions.map((item) => `<option value="${esc(item.promotion_id)}" data-enabled="${item.enabled ? 'true' : 'false'}">${esc(item.promotion_number)} — ${esc(item.promotion_name)}</option>`).join('')}</select></label><label class="graduation-consent"><input type="checkbox" id="graduationPhotoEnabled"><span>${tr(bridge, 'إتاحة تسجيل الوجه ورفع صور التخرج لهذه الدفعة', 'Autoriser l’inscription faciale et le téléversement des photos')}</span></label><div class="graduate-actions"><button class="btn btn-primary btn-sm" id="graduationPhotoSaveFeature">${tr(bridge, 'حفظ الإعداد', 'Enregistrer')}</button></div><p class="graduate-muted" id="graduationPhotoToggleStatus" aria-live="polite"></p>`;
    stack.prepend(card);
    const select = card.querySelector('#graduationPhotoPromotion'); const checkbox = card.querySelector('#graduationPhotoEnabled'); const result = card.querySelector('#graduationPhotoToggleStatus');
    const sync = () => { checkbox.checked = select.selectedOptions[0]?.dataset.enabled === 'true'; };
    select.addEventListener('change', sync); sync();
    card.querySelector('#graduationPhotoSaveFeature').addEventListener('click', async (event) => {
      const button = event.currentTarget; button.disabled = true;
      try {
        await rpc(bridge, 'platform_set_graduation_photos_enabled', { _promotion_id: select.value, _enabled: checkbox.checked });
        select.selectedOptions[0].dataset.enabled = String(checkbox.checked);
        result.textContent = tr(bridge, 'تم حفظ إعداد الميزة. قد يحتاج المستخدمون إلى إعادة تحميل الصفحة.', 'Paramètre enregistré. Les utilisateurs devront peut-être recharger la page.');
        if (select.value === bridge.tenant.id && bridge.state?.promo) bridge.state.promo.graduation_photos_enabled = checkbox.checked;
        notify(bridge, result.textContent, 'success');
        if (select.value === bridge.tenant.id) {
          if (checkbox.checked) await mountManagerCard(bridge, stack);
          else {
            stack.querySelector('#graduationPhotoManagerCard')?.remove();
            document.querySelectorAll('.graduate-modal').forEach((root) => root.querySelector('#graduateGraduationPhotosCard')?.remove());
          }
        }
      } catch (err) { result.textContent = err.message; notify(bridge, err.message, 'err'); }
      finally { button.disabled = false; }
    });
  }

  async function scanPanels(bridge) {
    if (!bridge?.tenant?.id) return;
    document.querySelectorAll('.graduate-modal').forEach((root) => {
      if (enabled(bridge) && root.querySelector('#graduatePhotoList')) mountGraduateCard(bridge, root).catch(() => {});
      else root.querySelector('#graduateGraduationPhotosCard')?.remove();
    });
    document.querySelectorAll('.graduate-admin-stack').forEach((stack) => {
      const ensure = async () => {
        await mountPlatformToggle(bridge, stack);
        await mountManagerCard(bridge, stack);
      };
      if (!stack.dataset.graduationPhotoScan) { stack.dataset.graduationPhotoScan = 'pending'; ensure().catch(() => {}); }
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
