/**
 * The shopping pixel for a brand's website: a Shopify custom pixel (Settings → Customer events),
 * pasted by whoever runs the store. It tells the CRM which products a shopper looked at and what is
 * in their cart, by product id only.
 *
 * Nothing leaves the browser until Shopify says marketing cookies are allowed and the shopper can
 * be known: signed in, or having entered their details at a checkout on this browser before. It never
 * reads or sends a phone number, name, email or address.
 * Shopify's reference: https://shopify.dev/docs/api/web-pixels-api
 */
export function buildPixelCode({ endpoint, key, brandLabel }) {
  return `// VFI CRM: shopping reminders for ${brandLabel}. Shopify → Settings → Customer events → custom pixel.
// Permission: Required → Marketing. Sends product ids, quantities and an id the CRM can match to a
// checkout or customer account; never a name, phone, email or address. Sends nothing at all for
// visitors who aren't signed in and never entered their details at a checkout here.
(function () {
  var ENDPOINT = ${JSON.stringify(endpoint)};
  var KEY = ${JSON.stringify(key)};
  var STORE_KEY = 'vfi_crm_checkout';
  var privacy = init.customerPrivacy;
  var token = null;
  var ready = browser.localStorage.getItem(STORE_KEY).then(
    function (value) { token = token || value || null; },
    function () {}
  );

  try {
    api.customerPrivacy.subscribe('visitorConsentCollected', function (event) {
      privacy = event.customerPrivacy;
    });
  } catch (error) {
    // Older pages: the status read above stays.
  }

  function digits(value) {
    var match = /(\\d+)$/.exec(String(value == null ? '' : value));
    return match ? match[1] : undefined;
  }
  function handleOf(url) {
    var match = /\\/products\\/([^/?#]+)/.exec(String(url == null ? '' : url));
    try { return match ? decodeURIComponent(match[1]) : undefined; } catch (error) { return undefined; }
  }
  function lineOf(variant, quantity) {
    if (!variant) return null;
    var product = variant.product || {};
    return { p: digits(product.id), vr: digits(variant.id), h: handleOf(product.url), q: quantity };
  }
  function linesOf(cart) {
    return ((cart && cart.lines) || []).slice(0, 20).map(function (line) {
      return lineOf(line.merchandise, line.quantity);
    }).filter(Boolean);
  }

  function send(event, kind, lines) {
    ready.then(function () {
      if (privacy && privacy.marketingAllowed === false) return;
      var customer = init.data && init.data.customer;
      var customerId = customer ? digits(customer.id) : undefined;
      if (!customerId && !token) return; // not someone we can know: say nothing
      fetch(ENDPOINT, {
        method: 'POST',
        keepalive: true,
        credentials: 'omit',
        headers: { 'Content-Type': 'text/plain' },
        body: JSON.stringify({
          k: KEY, v: event.clientId, id: event.id, e: kind,
          u: customerId, c: token || undefined, l: lines || []
        })
      }).catch(function () {});
    });
  }
  function remember(event) {
    var checkout = event.data && event.data.checkout;
    if (!checkout || !checkout.token || token === checkout.token) return;
    if (privacy && privacy.marketingAllowed === false) return;
    token = String(checkout.token);
    browser.localStorage.setItem(STORE_KEY, token).catch(function () {});
  }

  analytics.subscribe('product_viewed', function (event) {
    var line = lineOf(event.data && event.data.productVariant, 1);
    if (line) send(event, 'view', [line]);
  });
  analytics.subscribe('product_added_to_cart', function (event) {
    var line = event.data && event.data.cartLine;
    if (line) send(event, 'add', [lineOf(line.merchandise, line.quantity)]);
  });
  analytics.subscribe('product_removed_from_cart', function (event) {
    var line = event.data && event.data.cartLine;
    if (line) send(event, 'remove', [lineOf(line.merchandise, line.quantity)]);
  });
  analytics.subscribe('cart_viewed', function (event) {
    send(event, 'cart', linesOf(event.data && event.data.cart));
  });
  ['checkout_started', 'checkout_contact_info_submitted'].forEach(function (name) {
    analytics.subscribe(name, function (event) {
      remember(event);
      send(event, 'checkout');
    });
  });
  analytics.subscribe('checkout_completed', function (event) {
    remember(event);
    send(event, 'bought');
  });
})();
`;
}
