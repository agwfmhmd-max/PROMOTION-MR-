/* PROMO MR — فواتير الدفع (عربي / فرنسي) · Factures de paiement
 * وحدة مستقلة تُضاف إلى مساحة الخريج ولوحة الإدارة دون تعديل بقية الوظائف.
 * البيانات تأتي من جدول payment_invoices (نسخة ثابتة وقت تأكيد الدفع) عبر RLS.
 */
(function () {
  "use strict";
  if (window.PromoMRInvoices) return;

  var LOGO_PATH = "/site/brand/promo-mr-logo.png";
  var SITE = "www.promomr.com";
  var TZ = "Africa/Nouakchott";
  var libsPromise = null;

  function esc(v) {
    return String(v == null ? "" : v).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function isFr(bridge) {
    return String((bridge && (bridge.lang || (bridge.state && bridge.state.lang))) || document.documentElement.lang || "")
      .toLowerCase()
      .indexOf("fr") === 0;
  }
  function gf() {
    return window.PromoMRGF || {};
  }
  function say(bridge, msg, type) {
    try {
      if (gf().notify) return gf().notify(bridge, msg, type || "info");
    } catch (e) {}
    try {
      alert(msg);
    } catch (e2) {}
  }
  function money(n) {
    var x = Number(n);
    if (!isFinite(x)) return String(n == null ? "" : n);
    return x.toLocaleString("en-US", { maximumFractionDigits: 2 });
  }
  function fmtDateTime(iso, fr) {
    try {
      return new Date(iso).toLocaleString(fr ? "fr-FR" : "ar-MR", { timeZone: TZ });
    } catch (e) {
      return String(iso || "");
    }
  }

  /* ───────────── قالب الفاتورة ───────────── */
  var CSS =
    ".pmi-page{position:relative;width:794px;height:1123px;box-sizing:border-box;background:#fff;color:#12274d;overflow:hidden;font-family:'Tajawal','Almarai',system-ui,sans-serif;direction:rtl}" +
    ".pmi-page *{box-sizing:border-box}" +
    ".pmi-top{position:absolute;top:0;left:0;width:794px;height:92px}" +
    ".pmi-bot{position:absolute;bottom:0;left:0;width:794px;height:120px}" +
    ".pmi-head{position:absolute;top:44px;left:50px;right:50px;display:flex;align-items:center;gap:26px;direction:ltr}" +
    ".pmi-logo{width:128px;height:128px;border-radius:22px;object-fit:cover;flex:none;box-shadow:0 2px 10px rgba(18,39,77,.25)}" +
    ".pmi-vr{width:3px;height:100px;background:#c9a24a;flex:none}" +
    ".pmi-brand{flex:1;text-align:center;direction:ltr}" +
    ".pmi-brand b{display:block;font-size:58px;line-height:1.05;font-weight:900;letter-spacing:1px;color:#12274d;font-family:'Tajawal',system-ui,sans-serif}" +
    ".pmi-brand span{display:block;margin-top:6px;font-size:22px;font-weight:700;line-height:1.3;color:#12274d}" +
    ".pmi-brand i{display:block;width:230px;height:3px;margin:8px auto 0;background:#c9a24a;border-radius:3px}" +
    ".pmi-titlewrap{position:absolute;top:196px;left:0;right:0;display:flex;align-items:center;justify-content:center;gap:0;direction:ltr}" +
    ".pmi-titlewrap u{flex:1;height:5px;background:linear-gradient(90deg,transparent,#c9a24a);margin:0 12px 0 40px;border-radius:5px}" +
    ".pmi-titlewrap u:last-child{background:linear-gradient(270deg,transparent,#c9a24a);margin:0 40px 0 12px}" +
    ".pmi-title{display:flex;align-items:center;gap:16px;background:#12274d;color:#fff;border:3px solid #c9a24a;border-radius:20px;padding:8px 34px;font-size:31px;font-weight:900;direction:rtl}" +
    ".pmi-title svg{width:40px;height:40px;flex:none}" +
    ".pmi-body{position:absolute;top:296px;left:34px;right:34px;display:flex;flex-direction:column;gap:38px}.pmi-sec{position:relative}" +
    ".pmi-sec .pmi-tab{position:absolute;top:-24px;right:0;z-index:2;display:flex;align-items:center;gap:12px;background:#12274d;color:#fff;border-radius:16px 16px 0 0;padding:6px 26px;font-size:26px;font-weight:800;min-width:300px;height:44px;direction:rtl}" +
    ".pmi-sec .pmi-tab svg{width:30px;height:30px;flex:none;margin-inline-start:auto}" +
    ".pmi-box{border:2px solid #12274d;border-radius:14px 0 14px 14px;overflow:hidden;background:#fff}" +
    ".pmi-row{display:flex;direction:rtl;align-items:stretch;border-top:1px solid #d5dcee;min-height:39px}" +
    ".pmi-row:first-child{border-top:0}" +
    ".pmi-lab{width:50%;max-width:340px;flex:none;background:#eaf0fb;padding:5px 16px;font-size:20px;font-weight:700;display:flex;align-items:center;gap:10px;line-height:1.25}" +
    ".pmi-lab svg{width:24px;height:24px;flex:none;margin-inline-start:auto}.pmi-lab.l{direction:ltr;text-align:right;justify-content:flex-end}.pmi-lab.l svg{margin-inline-start:0}" +
    ".pmi-val{flex:1;min-width:0;padding:5px 16px;font-size:21px;font-weight:800;display:flex;align-items:center;line-height:1.35;overflow-wrap:anywhere;word-break:break-word}" +
    ".pmi-val.l{justify-content:flex-start;text-align:left}.pmi-val.r{justify-content:flex-start;text-align:right}" +
    ".pmi-val.sm{font-size:17px}.pmi-val.xs{font-size:14px}" +
    ".pmi-stamp{position:absolute;left:46px;bottom:112px;transform:rotate(-6deg);border:5px solid #1f8a3b;outline:2px solid #1f8a3b;outline-offset:3px;border-radius:12px;color:#1f8a3b;background:rgba(255,255,255,.9);padding:6px 20px;display:flex;align-items:center;gap:12px;font-size:32px;font-weight:900;line-height:1.05;direction:rtl}" +
    ".pmi-stamp svg{width:50px;height:50px;flex:none}" +
    ".pmi-stamp.fr{font-size:25px;direction:ltr;text-align:left}" +
    ".pmi-slogan{position:absolute;right:50px;bottom:122px;width:340px;text-align:center;font-size:23px;font-weight:700;color:#12274d;line-height:1.4}" +
    ".pmi-slogan.fr{font-style:italic;font-weight:600;font-size:20px}" +
    ".pmi-slogan i{display:block;width:200px;height:3px;background:#c9a24a;margin:8px auto 0;border-radius:3px}" +
    ".pmi-foot{position:absolute;left:0;right:0;bottom:0;height:74px;display:flex;align-items:center;justify-content:space-between;padding:0 44px;color:#fff;direction:ltr}" +
    ".pmi-foot .site{display:flex;align-items:center;gap:14px;font-size:24px;font-weight:700}" +
    ".pmi-foot .site svg{width:40px;height:40px}" +
    ".pmi-foot .vr{width:3px;height:44px;background:#c9a24a}" +
    ".pmi-foot .tg{font-size:18px;font-weight:700;max-width:340px;line-height:1.3;text-align:center}" +
    ".pmi-val .pmi-vt{display:block;width:100%}.pmi-page[data-lang=ar] .pmi-vt{text-align:right}.pmi-page[data-lang=fr] .pmi-vt{text-align:left}" +
    /* الفاتورة الفرنسية: اتجاه من اليسار إلى اليمين (العناوين يساراً والقيم يميناً) */
    ".pmi-page[data-lang=fr]{direction:ltr}" +
    ".pmi-page[data-lang=fr] .pmi-row{direction:ltr}" +
    ".pmi-page[data-lang=fr] .pmi-lab,.pmi-page[data-lang=fr] .pmi-lab.l{direction:ltr;text-align:left;justify-content:flex-start;font-size:18px;width:52%;max-width:400px}" +
    ".pmi-page[data-lang=fr] .pmi-lab svg,.pmi-page[data-lang=fr] .pmi-lab.l svg{margin-inline-start:auto}" +
    ".pmi-page[data-lang=fr] .pmi-val,.pmi-page[data-lang=fr] .pmi-val.l{direction:ltr;text-align:left;justify-content:flex-start}" +
    ".pmi-page[data-lang=fr] .pmi-sec .pmi-tab{right:auto;left:0;direction:ltr;flex-direction:row-reverse;justify-content:flex-end;min-width:340px}" +
    ".pmi-page[data-lang=fr] .pmi-sec .pmi-tab svg{margin-inline-start:0}" +
    ".pmi-page[data-lang=fr] .pmi-box{border-radius:0 14px 14px 14px}" +
    ".pmi-page[data-lang=fr] .pmi-title{direction:ltr}" +
    /* واجهة العرض */
    ".pmi-modal-body{padding:10px 12px 16px}" +
    ".pmi-tabs{display:flex;gap:8px;margin:0 0 10px}" +
    ".pmi-tabs button{flex:1}" +
    ".pmi-tabs button.on{background:#12274d;color:#fff;border-color:#12274d}" +
    ".pmi-frame{width:100%;overflow:hidden;border:1px solid #d5dcee;border-radius:10px;background:#fff;position:relative}" +
    ".pmi-frame .pmi-page{transform-origin:top left;position:absolute;top:0;left:0}" +
    ".pmi-actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:12px}" +
    ".pmi-warn{margin:12px 0;padding:12px 14px;border:2px solid #d4a017;border-radius:14px;background:#fff8e1;color:#5c4300;line-height:1.8;font-size:14px}" +
    ".pmi-warn strong{display:block;font-size:15px;color:#7a3b00;margin-bottom:4px}" +
    ".pmi-warn .pmi-names{margin:8px 0;padding:8px 10px;background:#fff;border:1px dashed #d4a017;border-radius:10px}" +
    ".pmi-warn label{display:flex;gap:8px;align-items:flex-start;font-weight:800;margin-top:8px;cursor:pointer}" +
    ".pmi-warn input[type=checkbox]{width:20px;height:20px;margin-top:3px;flex:none}" +
    /* وضوح تام في الوضعين: الصندوق كريمي ثابت، فكل نصوصه وأزراره بألوان ثابتة لا ترثها من الوضع الداكن */
    '.pmi-warn,.pmi-warn label,.pmi-warn label span,.pmi-warn .pmi-names,.pmi-warn .pmi-names div,.pmi-warn .pmi-names b{color:#5c4300!important;-webkit-text-fill-color:#5c4300!important;opacity:1!important}' +
    '.pmi-warn strong{color:#7a3b00!important;-webkit-text-fill-color:#7a3b00!important}' +
    '.pmi-warn .pmi-names{background:#fff!important}' +
    '.pmi-warn .btn,.pmi-warn button{background:#fff!important;color:#5c4300!important;-webkit-text-fill-color:#5c4300!important;border:1.5px solid #d4a017!important;font-weight:800}' +
    '.pmi-warn input[type=checkbox]{accent-color:#b45309;background:#fff;border:2px solid #b45309}' +
    ".pmi-inv-row{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;padding:10px 12px;margin-top:8px;border:1px solid var(--stroke,#dde3f1);border-radius:12px;background:var(--surface-solid,#fff)}" +
    ".pmi-inv-row small{display:block;color:var(--muted,#667)}" +
    ".pmi-badge{display:inline-block;margin-inline-start:6px;padding:2px 9px;border-radius:99px;background:#e6f4ea;color:#166534;font-size:11px;font-weight:800}" +
    ".pmi-badge.cash{background:#fff3ce;color:#805600}";

  var ICON = {
    user: '<svg viewBox="0 0 48 48" fill="#fff"><circle cx="24" cy="15" r="9"/><path d="M6 44c0-11 8-17 18-17s18 6 18 17z"/></svg>',
    card: '<svg viewBox="0 0 48 48" fill="none" stroke="#fff" stroke-width="3.5"><rect x="4" y="9" width="40" height="30" rx="5" fill="#fff" stroke="none"/><path d="M4 18h40" stroke="#12274d" stroke-width="4"/><path d="M10 31h10" stroke="#12274d" stroke-width="3.5"/></svg>',
    doc: '<svg viewBox="0 0 48 48"><path d="M10 4h20l10 10v30H10z" fill="#fff"/><path d="M16 22h16M16 28h12M16 34h9" stroke="#12274d" stroke-width="3"/><circle cx="35" cy="37" r="10" fill="#12274d" stroke="#fff" stroke-width="3"/><path d="M30 37l4 4 7-8" fill="none" stroke="#fff" stroke-width="3.5"/></svg>',
    cal: '<svg viewBox="0 0 48 48" fill="none" stroke="#12274d" stroke-width="3.5"><rect x="6" y="9" width="36" height="33" rx="5"/><path d="M6 19h36M15 4v9M33 4v9"/><path d="M14 27h4M22 27h4M30 27h4M14 34h4M22 34h4" stroke-width="3"/></svg>',
    clock: '<svg viewBox="0 0 48 48" fill="none" stroke="#12274d" stroke-width="3.5"><circle cx="24" cy="24" r="19"/><path d="M24 12v13l8 5"/></svg>',
    file: '<svg viewBox="0 0 48 48" fill="none" stroke="#12274d" stroke-width="3.5"><path d="M11 4h18l9 9v31H11z"/><path d="M17 24h14M17 31h14M17 17h7"/></svg>',
    globe: '<svg viewBox="0 0 48 48" fill="none" stroke="#fff" stroke-width="3"><circle cx="24" cy="24" r="19"/><ellipse cx="24" cy="24" rx="8" ry="19"/><path d="M5 24h38M8 14h32M8 34h32"/></svg>',
    check: '<svg viewBox="0 0 48 48"><circle cx="24" cy="24" r="22" fill="#1f8a3b"/><path d="M13 25l8 8 15-17" fill="none" stroke="#fff" stroke-width="5.5" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  };

  var T = {
    ar: {
      dir: "rtl",
      brandTag: "منصتكم الرقمية لدفعات التخرج",
      title: "فاتورة دفع",
      s1: "بيانات الخريج",
      s2: "بيانات الدفع",
      promo: "اسم الدفعة :",
      rankGeneral: "الترتيب في الدفعة :",
      rankSpec: "الترتيب في التخصص :",
      spec: "التخصص :",
      name: "الاسم الكامل :",
      cert: "الاسم في شهادة التكريم :",
      sash: "الاسم على الوشاح :",
      amount: "المبلغ المدفوع :",
      method: "طريقة الدفع :",
      wallet: "المحفظة البنكية :",
      date: "تاريخ التأكيد :",
      time: "توقيت التأكيد :",
      receipt: "رقم الوصل :",
      stamp: "تم الدفع",
      slogan: "معاً نبني مستقبلنا في PROMO MR",
      foot: "ذكريات دفعتكم، في مكان واحد.",
      cashWallet: "— (دفع نقدي)",
      tzNote: "بتوقيت موريتانيا",
    },
    fr: {
      dir: "ltr",
      brandTag: "Votre promotion, vos souvenirs,<br>en un seul endroit",
      title: "Facture de Paiement",
      s1: "Informations sur le Diplômé",
      s2: "Informations sur le Paiement",
      promo: "Nom de la promotion :",
      rankGeneral: "Rang dans la promotion :",
      rankSpec: "Rang dans la spécialité :",
      spec: "Filière / Spécialité :",
      name: "Nom complet :",
      cert: "Nom sur le certificat de distinction :",
      sash: "Nom sur l’écharpe :",
      amount: "Montant payé :",
      method: "Mode de paiement :",
      wallet: "Portefeuille bancaire :",
      date: "Date de confirmation :",
      time: "Heure de confirmation :",
      receipt: "Numéro du reçu :",
      stamp: "PAIEMENT<br>EFFECTUÉ",
      slogan: "Ensemble, construisons<br>notre avenir avec PROMO MR",
      foot: "Vos souvenirs de promotion,<br>en un seul endroit.",
      cashWallet: "— (paiement en espèces)",
      tzNote: "heure de Mauritanie",
    },
  };

  function sizeClass(text) {
    var n = String(text || "").length;
    return n > 70 ? "xs" : n > 27 ? "sm" : "";
  }
  function row(label, value, icon, fr) {
    var v = value == null || value === "" ? "—" : value;
    return (
      '<div class="pmi-row"><div class="pmi-lab' + (fr ? " l" : "") + '">' + label + (icon || "") + '</div><div class="pmi-val ' +
      (fr ? "l" : "r") + " " + sizeClass(v) + '"><span class="pmi-vt" dir="auto">' + esc(v) + "</span></div></div>"
    );
  }

  function pageHtml(s, lang, origin) {
    var fr = lang === "fr";
    var L = T[lang];
    var rankVal = s.rank == null || s.rank === "" ? "—" : String(s.rank);
    var name = fr ? s.full_name_fr || s.full_name_ar : s.full_name_ar || s.full_name_fr;
    var promoName = fr ? s.promotion_name_fr || s.promotion_name_ar : s.promotion_name_ar || s.promotion_name_fr;
    var specName = fr ? s.specialty_fr || s.specialty_ar : s.specialty_ar || s.specialty_fr;
    var method = fr ? s.method_fr : s.method_ar;
    var wallet = s.is_cash ? L.cashWallet : s.wallet;
    var amount = money(s.amount) + " " + (s.currency || "MRU");
    var timeVal = s.time_local ? s.time_local + " (" + L.tzNote + ")" : "";
    var navy = "#12274d";
    var top =
      '<svg class="pmi-top" viewBox="0 0 794 92" preserveAspectRatio="none"><path d="M0 0H794V34C640 86 420 8 0 66Z" fill="' + navy +
      '"/><path d="M0 66C420 8 640 86 794 34" fill="none" stroke="#c9a24a" stroke-width="4"/></svg>';
    var bot =
      '<svg class="pmi-bot" viewBox="0 0 794 120" preserveAspectRatio="none"><path d="M0 120V58C180 20 380 90 560 56C650 40 730 20 794 36V120Z" fill="' + navy +
      '"/><path d="M0 52C190 8 380 84 560 50C650 34 730 12 794 28" fill="none" stroke="#c9a24a" stroke-width="4"/></svg>';
    return (
      '<div class="pmi-page" lang="' + lang + '" data-lang="' + lang + '">' + top +
      '<div class="pmi-head"><img class="pmi-logo" src="' + origin + LOGO_PATH + '" alt="PROMO MR" crossorigin="anonymous">' +
      '<div class="pmi-vr"></div><div class="pmi-brand" dir="' + L.dir + '"><b>PROMO MR</b><span>' + L.brandTag + "</span><i></i></div></div>" +
      '<div class="pmi-titlewrap"><u></u><div class="pmi-title" dir="' + L.dir + '">' + ICON.doc + "<span>" + L.title + "</span></div><u></u></div>" +
      '<div class="pmi-body"><div class="pmi-sec"><div class="pmi-tab">' + L.s1 + ICON.user + '</div><div class="pmi-box" style="padding-top:26px">' +
      row(L.promo, promoName, "", fr) +
      row(s.rank_scope === "specialty" ? L.rankSpec : L.rankGeneral, rankVal, "", fr) +
      row(L.spec, specName, "", fr) +
      row(L.name, name, "", fr) +
      row(L.cert, s.certificate_name, "", fr) +
      row(L.sash, s.sash_name, "", fr) +
      "</div></div>" +
      '<div class="pmi-sec"><div class="pmi-tab">' + L.s2 + ICON.card + '</div><div class="pmi-box" style="padding-top:26px">' +
      row(L.amount, amount, "", fr) +
      row(L.method, method, "", fr) +
      row(L.wallet, wallet, "", fr) +
      row(L.date, s.date_local, ICON.cal, fr) +
      row(L.time, timeVal, ICON.clock, fr) +
      row(L.receipt, s.receipt_number, ICON.file, fr) +
      "</div></div></div>" +
      '<div class="pmi-stamp ' + lang + '">' + ICON.check + "<span>" + L.stamp + "</span></div>" +
      '<div class="pmi-slogan ' + lang + '">' + L.slogan + "<i></i></div>" + bot +
      '<div class="pmi-foot"><div class="site">' + ICON.globe + "<span>" + SITE + '</span></div><div class="vr"></div><div class="tg" dir="' + L.dir + '">' + L.foot + "</div></div>" +
      "</div>"
    );
  }

  function pagesHtml(inv, origin) {
    var s = Object.assign({}, inv.snapshot || {});
    s.receipt_number = s.receipt_number || inv.receipt_number;
    if (s.amount == null) s.amount = inv.amount;
    if (!s.currency) s.currency = inv.currency;
    if (s.is_cash == null) s.is_cash = inv.is_cash;
    return pageHtml(s, "ar", origin) + pageHtml(s, "fr", origin);
  }

  function ensureStyle() {
    if (document.getElementById("pmiStyle")) return;
    var st = document.createElement("style");
    st.id = "pmiStyle";
    st.textContent = CSS;
    document.head.appendChild(st);
    if (!document.getElementById("pmiFont")) {
      var l = document.createElement("link");
      l.id = "pmiFont";
      l.rel = "stylesheet";
      l.href = "https://fonts.googleapis.com/css2?family=Tajawal:wght@400;700;800;900&display=swap";
      document.head.appendChild(l);
    }
  }

  function loadScript(src) {
    return new Promise(function (res, rej) {
      var s = document.createElement("script");
      s.src = src;
      s.onload = res;
      s.onerror = function () {
        rej(new Error("SCRIPT_LOAD_FAILED"));
      };
      document.head.appendChild(s);
    });
  }
  function loadLibs() {
    if (window.html2canvas && window.jspdf && window.jspdf.jsPDF) return Promise.resolve();
    if (!libsPromise) {
      libsPromise = Promise.all([
        window.html2canvas ? 0 : loadScript("https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js"),
        window.jspdf ? 0 : loadScript("https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js"),
      ]).catch(function (e) {
        libsPromise = null;
        throw e;
      });
    }
    return libsPromise;
  }
  function fontsReady() {
    try {
      return Promise.all([
        document.fonts.load("900 30px Tajawal"),
        document.fonts.load("700 20px Tajawal"),
        document.fonts.ready,
      ]).catch(function () {});
    } catch (e) {
      return Promise.resolve();
    }
  }
  function imagesReady(host) {
    return Promise.all(
      Array.prototype.map.call(host.querySelectorAll("img"), function (img) {
        return img.complete
          ? Promise.resolve()
          : new Promise(function (r) {
              img.onload = img.onerror = r;
            });
      }),
    );
  }

  async function downloadPdf(inv) {
    ensureStyle();
    await Promise.all([loadLibs(), fontsReady()]);
    var host = document.createElement("div");
    host.style.cssText = "position:fixed;left:-12000px;top:0;width:794px;pointer-events:none";
    host.innerHTML = pagesHtml(inv, location.origin);
    document.body.appendChild(host);
    try {
      await imagesReady(host);
      var JsPDF = window.jspdf.jsPDF;
      var pdf = new JsPDF({ unit: "pt", format: "a4", orientation: "portrait", compress: true });
      var pages = host.querySelectorAll(".pmi-page");
      for (var i = 0; i < pages.length; i++) {
        var canvas = await window.html2canvas(pages[i], {
          scale: 2,
          useCORS: true,
          backgroundColor: "#ffffff",
          width: 794,
          height: 1123,
          windowWidth: 794,
        });
        if (i) pdf.addPage();
        pdf.addImage(canvas.toDataURL("image/jpeg", 0.93), "JPEG", 0, 0, 595.28, 841.89);
      }
      pdf.save("PROMO-MR-" + (inv.receipt_number || "facture") + ".pdf");
    } finally {
      host.remove();
    }
  }

  function printInvoice(inv) {
    ensureStyle();
    var w = window.open("", "_blank");
    if (!w) return false;
    w.document.write(
      '<!DOCTYPE html><html><head><meta charset="utf-8"><title>PROMO MR — ' + esc(inv.receipt_number) + "</title>" +
        '<link href="https://fonts.googleapis.com/css2?family=Tajawal:wght@400;700;800;900&display=swap" rel="stylesheet">' +
        "<style>@page{size:A4;margin:0}html,body{margin:0;padding:0;background:#fff}.pmi-page{page-break-after:always;break-after:page;-webkit-print-color-adjust:exact;print-color-adjust:exact}.pmi-page:last-child{page-break-after:auto}" +
        CSS + "</style></head><body>" + pagesHtml(inv, location.origin) +
        "<script>window.onload=function(){var go=function(){setTimeout(function(){window.print()},400)};(document.fonts&&document.fonts.ready)?document.fonts.ready.then(go):go()}<\/script></body></html>",
    );
    w.document.close();
    return true;
  }

  /* ───────────── جلب البيانات ───────────── */
  async function fetchInvoice(bridge, id) {
    var r = await bridge.db
      .from("payment_invoices")
      .select("id,receipt_number,confirmed_at,amount,currency,is_cash,snapshot,request_id,account_id")
      .eq("id", id)
      .maybeSingle();
    if (r.error) throw r.error;
    return r.data;
  }

  /* ───────────── نافذة العرض ───────────── */
  async function openInvoice(bridge, invoiceId) {
    var G = gf();
    if (!G.modal) return;
    ensureStyle();
    var fr = isFr(bridge);
    var inv;
    try {
      inv = await fetchInvoice(bridge, invoiceId);
    } catch (e) {
      return say(bridge, e.message || String(e), "err");
    }
    if (!inv) return say(bridge, fr ? "Facture introuvable." : "تعذر العثور على الفاتورة.", "err");
    var root = G.modal(
      bridge,
      '<div class="modal-head"><h3>' + (fr ? "Facture de paiement" : "فاتورة الدفع") + " · " + esc(inv.receipt_number) +
        '</h3><button class="icon-btn" data-close aria-label="close">×</button></div><div class="modal-body pmi-modal-body">' +
        '<div class="pmi-tabs"><button class="btn btn-ghost btn-sm on" data-pmi-tab="ar">العربية</button><button class="btn btn-ghost btn-sm" data-pmi-tab="fr">Français</button></div>' +
        '<div class="pmi-frame" id="pmiFrame"></div>' +
        '<div class="pmi-actions"><button class="btn btn-primary btn-sm" id="pmiPdf">' + (fr ? "Télécharger PDF" : "تنزيل PDF") +
        '</button><button class="btn btn-ghost btn-sm" id="pmiPrint">' + (fr ? "Imprimer" : "طباعة") + "</button></div></div>",
    );
    var frame = root.querySelector("#pmiFrame");
    frame.innerHTML = pagesHtml(inv, location.origin);
    var pages = frame.querySelectorAll(".pmi-page");
    var cur = "ar";
    function fit() {
      var w = frame.clientWidth || 340;
      var sc = Math.min(1, w / 794);
      pages.forEach(function (p) {
        p.style.transform = "scale(" + sc + ")";
        p.style.display = p.dataset.lang === cur ? "block" : "none";
      });
      frame.style.height = Math.round(1123 * sc) + "px";
    }
    root.querySelectorAll("[data-pmi-tab]").forEach(function (b) {
      b.addEventListener("click", function () {
        cur = b.dataset.pmiTab;
        root.querySelectorAll("[data-pmi-tab]").forEach(function (x) {
          x.classList.toggle("on", x === b);
        });
        fit();
      });
    });
    setTimeout(fit, 30);
    window.addEventListener("resize", fit);
    root.querySelector("#pmiPdf").addEventListener("click", async function (ev) {
      var btn = ev.currentTarget;
      btn.disabled = true;
      try {
        await downloadPdf(inv);
      } catch (e) {
        say(bridge, fr ? "Échec de la génération du PDF. Utilisez « Imprimer ».": "تعذر إنشاء ملف PDF. جرّب زر «طباعة» ثم احفظ كـ PDF.", "err");
      } finally {
        btn.disabled = false;
      }
    });
    root.querySelector("#pmiPrint").addEventListener("click", function () {
      if (!printInvoice(inv)) say(bridge, fr ? "Autorisez les fenêtres pop-up pour imprimer." : "اسمح بالنوافذ المنبثقة لإتمام الطباعة.", "err");
    });
  }

  /* ───────────── مساحة الخريج ───────────── */
  async function mountSpace(bridge, root, acc, ctx) {
    try {
      ensureStyle();
      var fr = isFr(bridge);
      var r = await bridge.db
        .from("payment_invoices")
        .select("id,receipt_number,confirmed_at,amount,currency,is_cash")
        .eq("account_id", acc.id)
        .order("confirmed_at", { ascending: false });
      if (r.error) return;
      var list = r.data || [];
      var grid = root.querySelector(".graduate-grid");
      if (!grid || root.querySelector("#pmiSpaceCard")) return;
      if (!list.length && !(ctx && ctx.paid)) return;
      var sec = document.createElement("section");
      sec.className = "graduate-card";
      sec.id = "pmiSpaceCard";
      sec.innerHTML =
        "<h4>" + (fr ? "Mes factures de paiement" : "فواتير الدفع") + "</h4>" +
        (list.length
          ? list
              .map(function (i) {
                return (
                  '<div class="pmi-inv-row"><div><b dir="ltr">' + esc(i.receipt_number) + "</b>" +
                  (i.is_cash ? '<span class="pmi-badge cash">' + (fr ? "Espèces" : "نقداً") + "</span>" : "") +
                  "<small>" + esc(fmtDateTime(i.confirmed_at, fr)) + " · " + esc(money(i.amount)) + " " + esc(i.currency) + '</small></div><div class="graduate-actions">' +
                  '<button class="btn btn-primary btn-sm" data-pmi-open="' + esc(i.id) + '">' + (fr ? "Afficher / PDF / Imprimer" : "عرض / تنزيل / طباعة") + "</button></div></div>"
                );
              })
              .join("")
          : '<p class="graduate-muted">' + (fr ? "Votre facture sera disponible ici." : "ستظهر فاتورتك هنا بعد تأكيد الدفع.") + "</p>");
      grid.appendChild(sec);
      sec.querySelectorAll("[data-pmi-open]").forEach(function (b) {
        b.addEventListener("click", function () {
          openInvoice(bridge, b.dataset.pmiOpen);
        });
      });
      var want = new URLSearchParams(location.search).get("invoice");
      if (want && list.some(function (i) { return i.id === want; }) && !window.__pmiAutoOpened) {
        window.__pmiAutoOpened = true;
        openInvoice(bridge, want);
      }
    } catch (e) {
      /* لا نُفسد مساحة الخريج بسبب الفواتير */
    }
  }

  /* ───────────── لوحة الإدارة ───────────── */
  function cashError(msg) {
    msg = String(msg || "");
    if (/ACCOUNT_NOT_FOUND/.test(msg)) return "لا يوجد حساب خريج بهذا الرقم في هذه الدفعة. يجب أن يكون للخريج حساب أولاً.";
    if (/SUBSCRIPTION_ALREADY_APPROVED/.test(msg)) return "هذا الخريج دفع بالفعل ولا يمكن إصدار وصل مكرر.";
    if (/PENDING_REQUEST_EXISTS/.test(msg)) return "لدى الخريج طلب دفع قيد المراجعة؛ اقبله أو ارفضه أولاً.";
    if (/FORBIDDEN/.test(msg)) return "هذه العملية للمشرف الرئيسي، أو لرئيس الدفعة إذا منحه المشرف الرئيسي الصلاحية.";
    return msg;
  }

  async function mountAdmin(bridge, root, ctx) {
    try {
      ensureStyle();
      var stack = root.querySelector(".graduate-admin-stack");
      if (!stack || root.querySelector("#pmiAdminCard") || !ctx || !ctx.canManageFinance) return;
      var sec = document.createElement("section");
      sec.className = "graduate-card";
      sec.id = "pmiAdminCard";
      sec.innerHTML =
        "<h4>فواتير الدفع</h4>" +
        ((ctx.canCash === undefined ? ctx.isPlatformAdmin : ctx.canCash)
          ? '<div class="graduate-staff-note" style="margin-bottom:10px"><b>دفع نقدي:</b> أدخل رقم تسجيل الخريج (يجب أن يكون لديه حساب) وأكّد استلام المبلغ؛ سيُفعَّل اشتراكه وتصدر فاتورته وإشعاره تلقائياً.</div><div class="graduate-grid"><label>رقم تسجيل الخريج<input id="pmiCashReg" class="input" dir="ltr" maxlength="40" autocomplete="off"></label></div><div class="graduate-actions"><button id="pmiCashBtn" class="btn btn-primary btn-sm">تأكيد الدفع النقدي وإصدار الفاتورة</button></div><hr>'
          : "") +
        '<label>بحث في الفواتير<input id="pmiSearch" class="input" placeholder="رقم الوصل / الاسم / رقم التسجيل"></label><div id="pmiList"><p class="graduate-muted">جاري التحميل…</p></div>';
      stack.appendChild(sec);
      var rows = [];
      function paint() {
        var q = (sec.querySelector("#pmiSearch").value || "").trim().toLowerCase();
        var shown = rows.filter(function (r) {
          return !q || [r.receipt_number, r.full_name, r.registration_number].join(" ").toLowerCase().indexOf(q) >= 0;
        });
        sec.querySelector("#pmiList").innerHTML =
          shown
            .map(function (r) {
              return (
                '<div class="pmi-inv-row"><div><b dir="ltr">' + esc(r.receipt_number) + "</b>" +
                (r.is_cash ? '<span class="pmi-badge cash">نقداً</span>' : "") +
                "<small>" + esc(r.full_name || "") + " · <bdi dir=\"ltr\">" + esc(r.registration_number || "") + "</bdi><br>" +
                esc(fmtDateTime(r.confirmed_at, false)) + " · " + esc(money(r.amount)) + " " + esc(r.currency) +
                (r.resent_count ? " · أُعيد إرسالها " + esc(r.resent_count) + " مرة" : "") +
                '</small></div><div class="graduate-actions"><button class="btn btn-ghost btn-sm" data-pmi-view="' + esc(r.id) +
                '">عرض</button><button class="btn btn-primary btn-sm" data-pmi-resend="' + esc(r.id) + '">إعادة إرسال للخريج</button></div></div>'
              );
            })
            .join("") || '<p class="graduate-muted">لا توجد فواتير.</p>';
        sec.querySelectorAll("[data-pmi-view]").forEach(function (b) {
          b.addEventListener("click", function () {
            openInvoice(bridge, b.dataset.pmiView);
          });
        });
        sec.querySelectorAll("[data-pmi-resend]").forEach(function (b) {
          b.addEventListener("click", async function () {
            b.disabled = true;
            var r = await bridge.db.rpc("resend_payment_invoice", { _invoice_id: b.dataset.pmiResend });
            b.disabled = false;
            if (r.error) return say(bridge, r.error.message, "err");
            var pushed = null;
            try {
              pushed = gf().postPromotionPush
                ? await gf().postPromotionPush(bridge, { event: "invoice_resent", invoice_id: b.dataset.pmiResend })
                : null;
            } catch (e) {}
            say(
              bridge,
              pushed && pushed.sent > 0
                ? "أُعيد إرسال الفاتورة إلى الخريج: إشعار داخل حسابه + إشعار على هاتفه."
                : "أُعيد إرسال الفاتورة إلى الخريج (إشعار داخل حسابه؛ لا يوجد جهاز مشترك نشط لإشعار الهاتف).",
              "success",
            );
            load();
          });
        });
      }
      async function load() {
        var r = await bridge.db.rpc("list_promotion_payment_invoices", { _promotion_id: ctx.promotionId, _limit: 300 });
        if (r.error) {
          sec.querySelector("#pmiList").innerHTML = '<p class="graduate-muted">' + esc(r.error.message) + "</p>";
          return;
        }
        rows = r.data || [];
        paint();
      }
      sec.querySelector("#pmiSearch").addEventListener("input", paint);
      var cashBtn = sec.querySelector("#pmiCashBtn");
      if (cashBtn)
        cashBtn.addEventListener("click", async function () {
          var reg = (sec.querySelector("#pmiCashReg").value || "").trim();
          if (reg.length < 1) return say(bridge, "أدخل رقم تسجيل الخريج.", "err");
          if (!window.confirm("تأكيد استلام مبلغ الاشتراك نقداً من الخريج صاحب رقم التسجيل " + reg + " وإصدار فاتورته؟ لا يمكن التراجع عن هذه العملية.")) return;
          cashBtn.disabled = true;
          var r = await bridge.db.rpc("platform_confirm_cash_payment", { _promotion_id: ctx.promotionId, _registration: reg });
          cashBtn.disabled = false;
          if (r.error) return say(bridge, cashError(r.error.message), "err");
          var d = r.data || {};
          sec.querySelector("#pmiCashReg").value = "";
          say(bridge, "تم تأكيد الدفع النقدي وإصدار الفاتورة رقم " + (d.receipt_number || ""), "success");
          try {
            bridge.refreshStudentPaymentStatus && bridge.refreshStudentPaymentStatus();
            if (gf().sendGraduateStatusPush && d.request_id) gf().sendGraduateStatusPush(bridge, d.request_id).catch(function () {});
          } catch (e) {}
          await load();
          if (d.invoice_id) openInvoice(bridge, d.invoice_id);
        });
      load();
    } catch (e) {
      /* لا نُفسد لوحة الإدارة */
    }
  }

  /* رقم الوصل بعد قبول طلب دفع */
  async function receiptFor(bridge, requestId) {
    try {
      var r = await bridge.db.from("payment_invoices").select("id,receipt_number").eq("request_id", requestId).maybeSingle();
      return r.data || null;
    } catch (e) {
      return null;
    }
  }

  window.PromoMRInvoices = {
    mountSpace: mountSpace,
    mountAdmin: mountAdmin,
    openInvoice: openInvoice,
    receiptFor: receiptFor,
    _pagesHtml: pagesHtml,
    _downloadPdf: downloadPdf,
    _css: CSS,
  };
})();
