/*!
 * VFI CRM website lead capture.
 *
 * Add once to each brand website's theme (Shopify: Online Store → Themes → Edit code →
 * layout/theme.liquid, just before </body>):
 *
 *   <script src="https://crm.vfigroup.org/website/lead-capture.js" defer></script>
 *
 * Sends a copy of every enquiry form submission (one with a phone number) to the CRM. The
 * form keeps working exactly as before: nothing here stops or changes the submission.
 * Skipped: search, cart, login/account, newsletter-only, review, dealer/partner and
 * spin-the-wheel forms.
 */
(function () {
  "use strict";
  if (window.__vfiLeadCapture) return;
  window.__vfiLeadCapture = true;

  var script = document.currentScript;
  var base =
    script && script.src
      ? new URL(script.src).origin
      : "https://crm.vfigroup.org";
  var ENDPOINT = base + "/api/v1/webhooks/website";
  var UTM_KEY = "vfi_crm_utm";
  var UTM_DAYS = 30;

  // ---- First-touch ad tags (kept 30 days, so a lead that comes back later is still credited) ----

  function readUtm() {
    try {
      var saved = JSON.parse(localStorage.getItem(UTM_KEY) || "null");
      if (saved && saved.at > Date.now() - UTM_DAYS * 864e5) return saved.utm;
    } catch (e) {}
    return {};
  }

  function saveUtm() {
    try {
      var params = new URLSearchParams(location.search);
      var utm = {};
      var found = false;
      ["source", "medium", "campaign", "term", "content"].forEach(
        function (key) {
          var value = params.get("utm_" + key);
          if (value) {
            utm[key] = value.slice(0, 200);
            found = true;
          }
        },
      );
      ["gclid", "fbclid"].forEach(function (key) {
        var value = params.get(key);
        if (value) {
          utm[key] = value.slice(0, 300);
          found = true;
        }
      });
      if (found && !Object.keys(readUtm()).length) {
        localStorage.setItem(
          UTM_KEY,
          JSON.stringify({ at: Date.now(), utm: utm }),
        );
      }
    } catch (e) {}
  }
  saveUtm();

  // ---- Which forms count ----

  var SKIP_ACTION =
    /\/(search|cart|account|challenge|password|localization|contact#newsletter)/i;
  var SKIP_TEXT =
    /dealer|partner|distribut|showroom owner|franchise|turnover|sq\.?\s*ft|sqft|rating|review|spin|wheel/i;
  var SKIP_PATH = /dealer|partner-with-us|dealership|distributor|franchise/i;
  var SKIP_FIELD =
    /password|token|captcha|recaptcha|authenticity|csrf|utf8|form_type|^_|card|cvv|otp/i;

  function labelFor(el) {
    var text = "";
    if (el.id) {
      var label = document.querySelector(
        'label[for="' + cssEscape(el.id) + '"]',
      );
      if (label) text = label.textContent;
    }
    if (!text) {
      var wrap = el.closest("label");
      if (wrap) text = wrap.textContent;
    }
    text =
      text ||
      el.getAttribute("aria-label") ||
      el.getAttribute("placeholder") ||
      el.name ||
      "";
    return text.replace(/\s+/g, " ").trim().slice(0, 200);
  }

  function cssEscape(value) {
    return window.CSS && CSS.escape
      ? CSS.escape(value)
      : String(value).replace(/["\\]/g, "\\$&");
  }

  function formName(form) {
    var named =
      form.getAttribute("data-form-name") || form.getAttribute("aria-label");
    if (named) return named.trim().slice(0, 200);
    // The nearest heading above or inside the form.
    var node = form;
    for (var depth = 0; node && depth < 5; depth++, node = node.parentElement) {
      var heading = node.querySelector("h1, h2, h3, h4, legend");
      if (heading && heading.textContent.trim())
        return heading.textContent.replace(/\s+/g, " ").trim().slice(0, 200);
    }
    return (form.id || document.title || "").slice(0, 200);
  }

  function collect(form) {
    var fields = [];
    var elements = form.querySelectorAll("input, select, textarea");
    for (var i = 0; i < elements.length && fields.length < 40; i++) {
      var el = elements[i];
      var type = (el.type || "").toLowerCase();
      if (
        el.disabled ||
        /^(password|hidden|file|submit|button|reset|image|search)$/.test(type)
      )
        continue;
      if ((type === "checkbox" || type === "radio") && !el.checked) continue;
      if (SKIP_FIELD.test(el.name || "") || SKIP_FIELD.test(el.id || ""))
        continue;
      var value =
        el.tagName === "SELECT"
          ? (el.selectedOptions[0] || {}).text || el.value
          : el.value;
      value = String(value || "").trim();
      if (!value) continue;
      fields.push({
        name: (el.name || el.id || "").slice(0, 200),
        label: labelFor(el),
        value: value.slice(0, 2000),
      });
    }
    return fields;
  }

  function hasPhone(fields) {
    return fields.some(function (field) {
      var digits = field.value.replace(/\D/g, "").length;
      return (
        digits >= 10 &&
        digits <= 15 &&
        (/phone|mobile|contact|whatsapp|number|tel/i.test(
          field.name + " " + field.label,
        ) ||
          /^[+\d][\d\s()-]{9,}$/.test(field.value))
      );
    });
  }

  function isEnquiry(form, fields) {
    if (
      form.closest(
        '[class*="bitespeed"], [id*="bitespeed"], [class*="spin"], [class*="review"]',
      )
    )
      return false;
    if (SKIP_ACTION.test(form.getAttribute("action") || "")) return false;
    if (SKIP_PATH.test(location.pathname)) return false;
    var labels = fields
      .map(function (field) {
        return field.name + " " + field.label;
      })
      .join(" ");
    if (SKIP_TEXT.test(labels) || SKIP_TEXT.test(formName(form))) return false;
    return hasPhone(fields);
  }

  // ---- Sending ----

  var recent = {};

  function uuid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return (
      "x" + Date.now().toString(36) + Math.random().toString(36).slice(2, 12)
    );
  }

  function send(form) {
    try {
      var fields = collect(form);
      if (!fields.length || !isEnquiry(form, fields)) return;

      // Some form apps fire submit twice (or the visitor double-clicks): send once.
      var fingerprint = JSON.stringify(fields);
      if (recent[fingerprint] && Date.now() - recent[fingerprint] < 3000)
        return;
      recent[fingerprint] = Date.now();

      var body = JSON.stringify({
        id: uuid(),
        form: { name: formName(form), id: (form.id || "").slice(0, 200) },
        page: {
          url: location.href.slice(0, 2000),
          title: document.title.slice(0, 300),
          referrer: document.referrer.slice(0, 500),
        },
        utm: readUtm(),
        fields: fields,
      });
      var blob = new Blob([body], { type: "text/plain" });
      if (!(navigator.sendBeacon && navigator.sendBeacon(ENDPOINT, blob))) {
        fetch(ENDPOINT, {
          method: "POST",
          body: blob,
          mode: "no-cors",
          keepalive: true,
          credentials: "omit",
        }).catch(function () {});
      }
    } catch (e) {
      // Never break the website's own form.
    }
  }

  // Capture phase: runs even if the form app stops the event later on.
  document.addEventListener(
    "submit",
    function (event) {
      send(event.target);
    },
    true,
  );

  // Form apps that send with JavaScript and never fire "submit": catch the click on their button.
  document.addEventListener(
    "click",
    function (event) {
      var button =
        event.target.closest &&
        event.target.closest('button, input[type="submit"], [role="button"]');
      if (!button) return;
      var form = button.closest("form");
      if (!form) return;
      var type = (button.getAttribute("type") || "").toLowerCase();
      // A real submit button fires "submit" itself, unless the app blocks it: wait to see.
      setTimeout(function () {
        if (type !== "button" && !form.checkValidity()) return;
        send(form);
      }, 300);
    },
    true,
  );
})();
