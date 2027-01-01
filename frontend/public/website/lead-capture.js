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
 *
 * WhatsApp marketing consent: a tick box whose text mentions WhatsApp and how to stop ("Reply STOP…")
 * is the consent box. It is never sent as a form field; whether it was ticked goes along with the
 * exact words next to it, and the CRM only accepts words saved there for the brand. A box that was
 * already ticked when the page opened never counts. Without a box nothing changes.
 *
 * SK Form Builder draws its forms in a closed shadow root: no script on the page can see their fields
 * or their box. There the answer is read from what SK sends, checked against the form's own settings,
 * which SK leaves on the page.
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

  // ---- The WhatsApp marketing consent box ----

  // The whole form (own forms, SK Form Builder, Nerdy Form Builder).
  var FORM_ROOT = 'form, [sk-form-block], .sk-form, [id^="nerdy-form-"]';

  function isConsentText(text) {
    // Form apps may turn a box's words into its field name: "…on_WhatsApp__I_can_reply_STOP…".
    var words = String(text).replace(/_/g, " ");
    return (
      /whatsapp/i.test(words) &&
      /\b(stop|unsubscribe|opt[\s-]?out)\b/i.test(words)
    );
  }

  function wordsOf(el) {
    return (el ? el.textContent : "")
      .replace(/\s+/g, " ")
      .replace(/[\s*]+$/, "") // the "required" star
      .trim();
  }

  /** All the words next to a tick box, or "" (Nerdy writes `htmlFor`, SK doesn't link them at all). */
  function boxWords(box) {
    var id = box.id ? cssEscape(box.id) : "";
    var words =
      (id &&
        wordsOf(
          document.querySelector(
            'label[for="' + id + '"], label[htmlfor="' + id + '"]',
          ),
        )) ||
      wordsOf(box.closest("label")) ||
      (box.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim();
    // Not linked: the text right around the box, as long as nothing else to fill in is in there.
    var node = box.parentElement;
    for (var up = 0; !words && node && up < 3; up++, node = node.parentElement) {
      if (node.querySelectorAll("input, select, textarea").length > 1) break;
      words = wordsOf(node);
    }
    return words.slice(0, 1024);
  }

  function isConsentBox(el) {
    return (
      (el.type || "").toLowerCase() === "checkbox" && isConsentText(boxWords(el))
    );
  }

  /** { whatsapp, text } for the form's consent box, or null when it has none. */
  function consentIn(root) {
    if (!root) return null;
    var boxes = root.querySelectorAll('input[type="checkbox"]');
    for (var i = 0; i < boxes.length; i++) {
      if (!isConsentBox(boxes[i])) continue;
      return {
        whatsapp: boxes[i].checked && !boxes[i].defaultChecked,
        text: boxWords(boxes[i]),
      };
    }
    return null;
  }

  /** Is this answer the consent box's own words (an app that sends the ticked option's text)? */
  function isConsentAnswer(value) {
    var box = consentIn(document);
    return !!box && value.replace(/\s+/g, " ").trim() === box.text;
  }

  /**
   * The form on the page whose phone field holds this enquiry's number. Null when there is none, or
   * more than one: which box belongs to the enquiry is then a guess, so no consent is taken.
   */
  function rootByPhone(fields) {
    var key = phoneKey(fields);
    var found = null;
    var inputs = document.querySelectorAll("input");
    for (var i = 0; i < inputs.length; i++) {
      var digits = String(inputs[i].value || "").replace(/\D/g, "");
      if (digits.length < 10 || digits.slice(-10) !== key) continue;
      var root = inputs[i].closest(FORM_ROOT);
      if (!root || root === found) continue;
      if (found) return null;
      found = root;
    }
    return found;
  }

  function spaced(text) {
    return String(text).replace(/\s+/g, " ").trim();
  }

  /**
   * Is this tick box in the settings SK Form Builder leaves on the page, and not ticked from the start?
   * Null when the page has no such box: then nothing is known about it.
   */
  function skBoxStartsEmpty(token, words) {
    var scripts = document.querySelectorAll("script[sk-forms]");
    for (var i = 0; i < scripts.length; i++) {
      if (scripts[i].getAttribute("data-id") !== token) continue;
      try {
        var pages = JSON.parse(scripts[i].textContent).formData;
        if (typeof pages === "string") pages = JSON.parse(pages);
        for (var p = 0; p < pages.length; p++) {
          // Older SK forms list their fields directly, without pages.
          var elements = pages[p].elements || [pages[p]];
          for (var e = 0; e < elements.length; e++) {
            if (elements[e].type !== "single_checkbox") continue;
            // The words may be formatted text ("<p>…</p>"). A parsed document runs nothing.
            var label = new DOMParser().parseFromString(
              String(elements[e].label || ""),
              "text/html",
            );
            if (spaced(label.body.textContent) !== words) continue;
            var start = elements[e].defaultValue;
            return !start || start === "false" || start === "0";
          }
        }
      } catch (error) {}
    }
    return null;
  }

  /**
   * { whatsapp, text } from the answers of a submitted SK form: the box arrives as its own words with
   * "true" or "false". Null when it has no box, or the box isn't in the form's settings.
   */
  function skConsent(entries) {
    var token = "";
    var box = null;
    entries.forEach(function (entry) {
      if (entry[0] === "token") token = String(entry[1]);
      else if (!box && isConsentText(entry[0])) box = entry;
    });
    if (!box) return null;
    var words = spaced(box[0]);
    var startsEmpty = skBoxStartsEmpty(token, words);
    if (startsEmpty === null) return null;
    return {
      whatsapp: startsEmpty && /^(true|yes|on|1)$/i.test(spaced(box[1])),
      text: words.slice(0, 1024),
    };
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
      if (isConsentBox(el)) continue;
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

  /** The phone number's digits: the same enquiry seen twice (form + network) is sent once. */
  function phoneKey(fields) {
    for (var i = 0; i < fields.length; i++) {
      var digits = fields[i].value.replace(/\D/g, "");
      if (digits.length >= 10 && digits.length <= 15) return digits.slice(-10);
    }
    return JSON.stringify(fields);
  }

  function deliver(fields, formInfo, consent) {
    var key = phoneKey(fields);
    var ticked = !!(consent && consent.whatsapp);
    var last = recent[key];
    // Sent again only when the box has been ticked since (the first try was stopped by the form).
    if (last && Date.now() - last.at < 15000 && (last.ticked || !ticked)) return;
    recent[key] = { at: Date.now(), ticked: ticked };

    var body = JSON.stringify({
      id: uuid(),
      form: formInfo,
      page: {
        url: location.href.slice(0, 2000),
        title: document.title.slice(0, 300),
        referrer: document.referrer.slice(0, 500),
      },
      utm: readUtm(),
      fields: fields.slice(0, 40),
      consent: consent || undefined,
    });
    var blob = new Blob([body], { type: "text/plain" });
    if (!(navigator.sendBeacon && navigator.sendBeacon(ENDPOINT, blob))) {
      realFetch(ENDPOINT, {
        method: "POST",
        body: blob,
        mode: "no-cors",
        keepalive: true,
        credentials: "omit",
      }).catch(function () {});
    }
  }

  function send(form) {
    try {
      var fields = collect(form);
      if (!fields.length || !isEnquiry(form, fields)) return;
      deliver(
        fields,
        { name: formName(form), id: (form.id || "").slice(0, 200) },
        consentIn(form),
      );
    } catch (e) {
      // Never break the website's own form.
    }
  }

  // ---- Form apps that send in the background (SK Form Builder, Nerdy Form Builder) ----
  // Their forms don't always fire "submit", so the request they send is read instead.

  var FORM_APP_SUBMIT =
    /formbuilder\.magento2extensions\.com\/api\/(?!verify|get|upload)|nerdy-apps\.com\/contact-form\/submit/i;
  // SK's own submission. It also sends unfinished forms and field events, to other addresses: a tick
  // there is not consent, because the visitor hasn't sent the form.
  var SK_SUBMIT = /formbuilder\.magento2extensions\.com\/api\/saveResponse\b/i;
  var realFetch = window.fetch ? window.fetch.bind(window) : null;

  function entriesOf(body) {
    var list = [];
    try {
      if (!body) return list;
      if (typeof FormData !== "undefined" && body instanceof FormData) {
        body.forEach(function (value, key) {
          if (typeof value === "string") list.push([key, value]);
        });
      } else if (
        typeof URLSearchParams !== "undefined" &&
        body instanceof URLSearchParams
      ) {
        body.forEach(function (value, key) {
          list.push([key, value]);
        });
      } else if (typeof body === "string") {
        var text = body.trim();
        if (text.charAt(0) === "{") {
          var data = JSON.parse(text);
          flatten(data, "", list);
        } else {
          new URLSearchParams(text).forEach(function (value, key) {
            list.push([key, value]);
          });
        }
      }
    } catch (e) {}
    return list;
  }

  function flatten(value, prefix, list) {
    if (value === null || value === undefined || list.length > 60) return;
    if (typeof value === "object") {
      for (var key in value) {
        if (Object.prototype.hasOwnProperty.call(value, key)) {
          flatten(value[key], prefix ? prefix + "[" + key + "]" : key, list);
        }
      }
    } else {
      list.push([prefix, String(value)]);
    }
  }

  function fromRequest(url, body) {
    try {
      if (!FORM_APP_SUBMIT.test(String(url))) return;
      if (SKIP_PATH.test(location.pathname)) return;
      var fields = [];
      var container = null;
      var entries = entriesOf(body);
      entries.forEach(function (entry) {
        var name = entry[0];
        var value = String(entry[1] || "").trim();
        if (
          !value ||
          value.length > 2000 ||
          SKIP_FIELD.test(name) ||
          /^(shop|form_?id|field_?id|lang|locale|page|url|customer_?id)$/i.test(
            name,
          )
        )
          return;
        // The consent box under its own words (SK), or with its words as the answer.
        if (isConsentText(name) || isConsentAnswer(value)) return;
        var el = null;
        try {
          // Nerdy sends a ticked box as "name[]".
          el =
            document.querySelector('[name="' + cssEscape(name) + '"]') ||
            document.querySelector(
              '[name="' + cssEscape(name.replace(/\[\]$/, "")) + '"]',
            );
        } catch (e) {}
        if (el && isConsentBox(el)) return;
        if (el && /^(hidden|password|file)$/i.test(el.type || "")) return;
        if (el && !container)
          container = el.closest("form, [sk-form-block], .sk-form, [data-id]");
        fields.push({
          name: name.slice(0, 200),
          label: el ? labelFor(el) : name.slice(0, 200),
          value: value,
        });
      });
      if (!fields.length || !hasPhone(fields)) return;
      var labels = fields
        .map(function (field) {
          return field.name + " " + field.label;
        })
        .join(" ");
      var name = container ? formName(container) : document.title;
      if (SKIP_TEXT.test(labels) || SKIP_TEXT.test(name)) return;
      deliver(
        fields,
        {
          name: name.slice(0, 200),
          id: ((container && container.id) || "").slice(0, 200),
        },
        (SK_SUBMIT.test(String(url)) && skConsent(entries)) ||
          consentIn(rootByPhone(fields)),
      );
    } catch (e) {}
  }

  if (realFetch) {
    window.fetch = function (input, init) {
      try {
        var url = typeof input === "string" ? input : input && input.url;
        if (init && init.body) fromRequest(url, init.body);
      } catch (e) {}
      return realFetch.apply(this, arguments);
    };
  }

  if (window.XMLHttpRequest) {
    var open = XMLHttpRequest.prototype.open;
    var sendXhr = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (method, url) {
      try {
        this.__vfiUrl = url;
      } catch (e) {}
      return open.apply(this, arguments);
    };
    XMLHttpRequest.prototype.send = function (body) {
      try {
        if (this.__vfiUrl) fromRequest(this.__vfiUrl, body);
      } catch (e) {}
      return sendXhr.apply(this, arguments);
    };
  }

  // ---- Ordinary forms (Shopify contact form and the like) ----

  // Capture phase: runs even if the form app stops the event later on.
  document.addEventListener(
    "submit",
    function (event) {
      send(event.target);
    },
    true,
  );

  // Forms sent with JavaScript that never fire "submit": catch the click on their button.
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
