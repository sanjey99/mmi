// supabase/functions/mmi-billing/index.ts
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

// supabase/functions/_shared/http.ts
var ALLOWED_METHODS = "POST, OPTIONS";
var ALLOWED_HEADERS = "authorization, x-client-info, apikey, content-type";
function originHeaders(origin) {
  const headers = new Headers({
    "Access-Control-Allow-Methods": ALLOWED_METHODS,
    "Access-Control-Allow-Headers": ALLOWED_HEADERS,
    "Access-Control-Expose-Headers": "Retry-After"
  });
  if (origin !== null) {
    headers.set("Access-Control-Allow-Origin", origin);
    headers.set("Vary", "Origin");
  }
  return headers;
}
function json(headers, body, status = 200, extraHeaders) {
  const responseHeaders = new Headers(headers);
  if (extraHeaders) new Headers(extraHeaders).forEach((value, key) => responseHeaders.set(key, value));
  responseHeaders.set("Content-Type", "application/json");
  return new Response(JSON.stringify(body), { status, headers: responseHeaders });
}
var EdgeRequestError = class extends Error {
  status;
  constructor(status) {
    super("Invalid request");
    this.status = status;
  }
};
async function readBoundedJson(request, maxBytes = 4096) {
  const mediaType = request.headers.get("Content-Type")?.split(";", 1)[0].trim().toLowerCase();
  if (mediaType !== "application/json") throw new EdgeRequestError(415);
  const declared = request.headers.get("Content-Length");
  if (declared && (!/^\d+$/.test(declared) || Number(declared) > maxBytes)) throw new EdgeRequestError(413);
  if (!request.body) throw new EdgeRequestError(400);
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) throw new EdgeRequestError(413);
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new EdgeRequestError(400);
  }
}
function prepareEdgeHttpRequest(request, allowedOrigins) {
  const origin = request.headers.get("Origin");
  const allowed = new Set(allowedOrigins.split(",").map((value) => value.trim()).filter(Boolean));
  if (origin !== null && !allowed.has(origin)) {
    const headers2 = originHeaders(null);
    headers2.set("Vary", "Origin");
    return { headers: headers2, response: json(headers2, { error: "Origin not allowed" }, 403), json: (body, status, extraHeaders) => json(headers2, body, status, extraHeaders) };
  }
  const headers = originHeaders(origin);
  const makeJson = (body, status = 200, extraHeaders) => json(headers, body, status, extraHeaders);
  if (request.method === "OPTIONS") {
    return { headers, response: new Response(null, { status: 204, headers }), json: makeJson };
  }
  if (request.method !== "POST") {
    return { headers, response: makeJson({ error: "Method not allowed" }, 405), json: makeJson };
  }
  return { headers, json: makeJson };
}

// supabase/functions/mmi-billing/catalog.ts
var PLAN_AMOUNTS = { starter: 799, plus: 1299, unlimited: 1799 };
const TRIAL_DAYS = 3;
function isBillingPlan(value) {
  return typeof value === "string" && Object.hasOwn(PLAN_AMOUNTS, value);
}
function normalizedTrialEmail(email) {
  const address = email.trim().toLowerCase();
  const [local, host] = address.split("@");
  if (host === "gmail.com" || host === "googlemail.com") {
    return `${local.split("+")[0].replaceAll(".", "")}@gmail.com`;
  }
  return address;
}

// supabase/functions/mmi-billing/stripe.ts
function createStripe({ key, live, request = fetch }) {
  if (!new RegExp(live ? "^(rk|sk)_live_[A-Za-z0-9]+$" : "^(rk|sk)_test_[A-Za-z0-9]+$").test(key)) {
    throw new Error("Incorrect Stripe key mode");
  }
  return async function stripe(path, fields = {}, options = {}) {
    const data = new URLSearchParams(Object.entries(fields).map(([name, value]) => [name, String(value)]));
    const headers = new Headers({ Authorization: `Bearer ${key}`, "Stripe-Version": "2026-11-18.endive" });
    if (options.key) headers.set("Idempotency-Key", options.key);
    if (options.post) headers.set("Content-Type", "application/x-www-form-urlencoded");
    const query = !options.post && data.size ? `?${data}` : "";
    const response = await request(`https://api.stripe.com/v1/${path}${query}`, {
      method: options.post ? "POST" : "GET",
      headers,
      body: options.post ? data : void 0,
      redirect: "error",
      signal: AbortSignal.timeout(12e3)
    });
    if (!response.ok) throw new Error("Stripe request unavailable");
    const result = await response.json();
    if ("livemode" in result && result.livemode !== live) throw new Error("Stripe response mode mismatch");
    return result;
  };
}
async function hmacHex(secret, content) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const hash = await crypto.subtle.sign("HMAC", key, content);
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
async function readSignedStripeEvent(request, secret, now) {
  const header = request.headers.get("Stripe-Signature");
  if (!header || header.length > 4096 || !request.body) return null;
  const parts = header.split(",");
  const timestamp = parts.filter((part) => /^t=\d{1,12}$/.test(part)).map((part) => part.slice(2));
  if (timestamp.length !== 1 || Math.abs(now / 1e3 - Number(timestamp[0])) > 300) return null;
  const signatures = parts.filter((part) => /^v1=[0-9a-f]{64}$/.test(part)).map((part) => part.slice(3));
  if (!signatures.length) return null;
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (; ; ) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 256 * 1024) {
        void reader.cancel().catch(() => {
        });
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const prefix = new TextEncoder().encode(`${timestamp[0]}.`);
  const signed = new Uint8Array(prefix.length + size);
  signed.set(prefix);
  let offset = prefix.length;
  for (const chunk of chunks) {
    signed.set(chunk, offset);
    offset += chunk.length;
  }
  const expected = await hmacHex(secret, signed);
  let verified = false;
  for (const actual of signatures) {
    let diff = 0;
    for (let i = 0; i < expected.length; i += 1) diff |= actual.charCodeAt(i) ^ expected.charCodeAt(i);
    verified = verified || diff === 0;
  }
  if (!verified) return null;
  try {
    const event = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(signed.subarray(prefix.length)));
    if (typeof event.type !== "string" || typeof event.livemode !== "boolean" || typeof event.data?.object?.id !== "string") return null;
    return event;
  } catch {
    return null;
  }
}

// supabase/functions/mmi-billing/handler.ts
var uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
var priceId = /^price_[A-Za-z0-9]{1,128}$/;
var subId = /^sub_[A-Za-z0-9]{1,128}$/;
var sessionId = /^cs_(test|live)_[A-Za-z0-9]{1,128}$/;
var setupId = /^seti_[A-Za-z0-9]{1,128}$/;
function priceMatches(price, plan, id) {
  return price.id === id && price.currency === "gbp" && price.unit_amount === PLAN_AMOUNTS[plan] && price.type === "recurring" && price.recurring?.interval === "month" && price.recurring.interval_count === 1 && price.recurring.usage_type === "licensed";
}
function createBillingHandler({ config, store, authenticate, request, now = Date.now }) {
  const origin = new URL(config.origin);
  if (origin.protocol !== "https:" || origin.origin !== config.origin || !/^whsec_[A-Za-z0-9]+$/.test(config.webhookSecret) || !/^[a-f0-9]{64}$/i.test(config.abuseKey) || new Set(Object.values(config.prices)).size !== 3 || Object.values(config.prices).some((id) => !priceId.test(id))) throw new Error("Billing configuration is incomplete");
  const stripe = createStripe({ key: config.stripeKey, live: config.live, request });
  const returnUrl = `${origin.origin}/plans`;
  async function ensureAccount(user) {
    const current = await store.account(user.id);
    if (current) return current;
    const customer = await stripe("customers", { "metadata[app_user]": user.id }, { post: true, key: `app-customer-${user.id}` });
    if (!/^cus_[A-Za-z0-9]{1,128}$/.test(customer.id)) throw new Error("Invalid Stripe customer");
    await store.saveAccount(user.id, customer.id);
    const stored = await store.account(user.id);
    if (!stored) throw new Error("Billing account was not saved");
    return stored;
  }
  async function syncSubscription(id) {
    if (!subId.test(id)) throw new Error("Invalid subscription");
    const observedAt = new Date(now()).toISOString();
    const sub = await stripe(`subscriptions/${id}`);
    const attemptId = sub.metadata?.attempt;
    if (!attemptId || !uuid.test(attemptId)) return;
    const checkout = await store.checkout(attemptId);
    if (!checkout || checkout.state === "expired" || checkout.state === "rejected") return;
    const item = sub.items.data.length === 1 && !sub.items.has_more ? sub.items.data[0] : null;
    const plan = Object.keys(config.prices).find((key) => config.prices[key] === item?.price.id);
    const eligible = !!plan && !!item && item.quantity === 1 && priceMatches(item.price, plan, config.prices[plan]);
    const status = (sub.pause_collection || !eligible) && ["active", "trialing"].includes(sub.status) ? "paused" : sub.status;
    const periodEnd = status === "trialing" ? sub.trial_end : item?.current_period_end;
    const expires = periodEnd ? Math.min(periodEnd, sub.cancel_at ?? periodEnd) : null;
    await store.rpc("mmi_sync_billing_subscription", {
      p_attempt: checkout.id,
      p_customer: sub.customer,
      p_subscription: sub.id,
      p_plan: plan ?? checkout.plan,
      p_status: status,
      p_access_until: expires ? new Date(expires * 1e3).toISOString() : null,
      p_observed_at: observedAt
    });
  }
  async function finishCheckout(session, checkout, account) {
    if (checkout.state !== "open") return;
    if (session.customer !== account.stripe_customer || session.metadata?.attempt !== checkout.id || session.mode !== (checkout.trial ? "setup" : "subscription")) throw new Error("Checkout ownership mismatch");
    if (session.status === "expired") {
      await store.rpc("mmi_expire_billing_checkout", { p_attempt: checkout.id });
      return;
    }
    if (session.status !== "complete") return;
    if (!checkout.trial) {
      if (!session.subscription) throw new Error("Subscription is missing");
      await syncSubscription(session.subscription);
      return;
    }
    if (!session.setup_intent || !setupId.test(session.setup_intent)) throw new Error("Card setup is missing");
    const setup = await stripe(`setup_intents/${session.setup_intent}`, { "expand[0]": "payment_method" });
    const method = setup.payment_method;
    if (setup.status !== "succeeded" || setup.customer !== account.stripe_customer || method?.customer !== account.stripe_customer || method.type !== "card" || !method.card?.fingerprint) throw new Error("Card verification not complete");
    const fingerprint = await hmacHex(config.abuseKey, new TextEncoder().encode(`card:${method.card.fingerprint}`));
    const allowed = await store.rpc("mmi_claim_billing_trial", { p_attempt: checkout.id, p_card: fingerprint });
    if (!allowed) return;
    const subscriptions = await stripe("subscriptions", {
      customer: account.stripe_customer,
      status: "all",
      limit: 100
    });
    const previous = subscriptions.data.find((item) => item.metadata?.attempt === checkout.id);
    if (previous) {
      await syncSubscription(previous.id);
      return;
    }
    if (subscriptions.has_more || subscriptions.data.some((item) => !["canceled", "incomplete_expired"].includes(item.status))) {
      throw new Error("Existing Stripe subscriptions require reconciliation");
    }
    const attached = await stripe(`setup_intents/${session.setup_intent}`);
    if (!/^pm_[A-Za-z0-9]{1,128}$/.test(attached.payment_method)) throw new Error("Card setup is incomplete");
    const sub = await stripe("subscriptions", {
      customer: account.stripe_customer,
      "items[0][price]": checkout.price,
      default_payment_method: attached.payment_method,
      trial_period_days: TRIAL_DAYS,
      "trial_settings[end_behavior][missing_payment_method]": "cancel",
      "metadata[attempt]": checkout.id
    }, { post: true, key: `app-trial-${checkout.id}` });
    await syncSubscription(sub.id);
  }
  async function recoverCheckout(account, checkout) {
    if (checkout.stripe_session) {
      if (!sessionId.test(checkout.stripe_session)) throw new Error("Invalid stored checkout");
      return await stripe(`checkout/sessions/${checkout.stripe_session}`);
    }
    const sessions = await stripe("checkout/sessions", {
      customer: account.stripe_customer,
      limit: 100,
      "created[gte]": Math.floor(Date.parse(checkout.created_at) / 1e3) - 1
    });
    const found = sessions.data.find((item) => item.metadata?.attempt === checkout.id);
    if (!found && sessions.has_more) throw new Error("Could not reconcile open checkout");
    if (found) {
      if (!sessionId.test(found.id)) throw new Error("Invalid Stripe checkout");
      await store.bindCheckout(checkout.id, found.id);
    }
    return found ?? null;
  }
  async function startCheckout(user, plan, trial) {
    const account = await ensureAccount(user);
    const email = await hmacHex(config.abuseKey, new TextEncoder().encode(`email:${normalizedTrialEmail(user.email)}`));
    const price = config.prices[plan];
    const definition = await stripe(`prices/${price}`);
    if (!definition.active || !priceMatches(definition, plan, price)) throw new Error("Stripe price does not match the advertised plan");
    for (let i = 0; i < 2; i += 1) {
      const result = await store.rpc("mmi_reserve_billing_checkout", {
        p_user: user.id,
        p_plan: plan,
        p_trial: trial,
        p_email: email,
        p_price: price
      });
      const checkout = result.checkout;
      if (!checkout) return { result: result.result };
      if (result.result === "existing") {
        const session2 = await recoverCheckout(account, checkout);
        if (session2?.status === "expired" || !session2 && Date.parse(checkout.expires_at) <= now()) {
          await store.rpc("mmi_expire_billing_checkout", { p_attempt: checkout.id });
          continue;
        }
        if (session2?.status === "complete") {
          await finishCheckout(session2, checkout, account);
          const updated = await store.checkout(checkout.id);
          return { result: updated?.state === "rejected" ? "trial_used" : "refresh_status" };
        }
        if (checkout.plan !== plan || checkout.trial !== trial || checkout.price !== price) {
          return { result: "checkout_in_progress" };
        }
        if (session2?.status === "open") return { url: validStripeUrl(session2.url, "checkout.stripe.com") };
      }
      const expiry = Math.floor(Date.parse(checkout.expires_at) / 1e3);
      if (expiry - Math.floor(now() / 1e3) <= 30 * 60) return { result: "try_later" };
      const fields = {
        customer: account.stripe_customer,
        mode: trial ? "setup" : "subscription",
        expires_at: expiry,
        success_url: `${returnUrl}?checkout=complete`,
        cancel_url: returnUrl,
        "metadata[attempt]": checkout.id,
        "allowed_payment_method_types[0]": "card",
        ...trial ? {
          currency: "gbp",
          "custom_text[submit][message]": `\xA3${(PLAN_AMOUNTS[plan] / 100).toFixed(2)} per month after your ${TRIAL_DAYS}-day trial. Cancel before your trial ends to avoid the first charge.`
        } : {
          "adaptive_pricing[enabled]": false,
          "line_items[0][price]": price,
          "line_items[0][quantity]": 1,
          "subscription_data[metadata][attempt]": checkout.id
        }
      };
      await stripe(`customers/${account.stripe_customer}`, { email: user.email }, { post: true });
      const session = await stripe("checkout/sessions", fields, { post: true, key: `app-checkout-${checkout.id}` });
      if (!sessionId.test(session.id) || session.status !== "open") throw new Error("Checkout is unavailable");
      await store.bindCheckout(checkout.id, session.id);
      return { url: validStripeUrl(session.url, "checkout.stripe.com") };
    }
    return { result: "try_later" };
  }
  async function webhook(req) {
    try {
      const event = await readSignedStripeEvent(req, config.webhookSecret, now());
      if (!event || event.livemode !== config.live) return new Response("Invalid signature or event", { status: 400 });
      const id = event.data.object.id;
      if (["checkout.session.completed", "checkout.session.expired"].includes(event.type) && sessionId.test(id)) {
        const session = await stripe(`checkout/sessions/${id}`);
        const attempt = session.metadata?.attempt;
        if (attempt && uuid.test(attempt)) {
          const checkout = await store.checkout(attempt);
          const account = checkout ? await store.account(checkout.user_id) : null;
          if (checkout && account) {
            if (checkout.stripe_session && checkout.stripe_session !== id) throw new Error("Checkout ID mismatch");
            if (!checkout.stripe_session) await store.bindCheckout(checkout.id, id);
            await finishCheckout(session, checkout, account);
          }
        }
      }
      if ([
        "customer.subscription.created",
        "customer.subscription.updated",
        "customer.subscription.deleted",
        "customer.subscription.paused",
        "customer.subscription.resumed"
      ].includes(event.type) && subId.test(id)) {
        await syncSubscription(id);
      }
      return new Response("ok");
    } catch {
      return new Response("Retry event", { status: 503 });
    }
  }
  return async (req) => {
    if (req.method === "POST" && req.headers.has("Stripe-Signature")) return webhook(req);
    const http = prepareEdgeHttpRequest(req, config.origin);
    if (http.response) return http.response;
    try {
      const bearer = req.headers.get("Authorization")?.match(/^Bearer ([A-Za-z0-9._-]+)$/i)?.[1];
      const user = bearer ? await authenticate(bearer) : null;
      if (!user || !uuid.test(user.id) || !user.email) return http.json({ result: "verify_email" }, 401);
      const body = await readBoundedJson(req, 1024);
      if (body?.action === "status") {
        let account = await store.account(user.id);
        let checkout = await store.latestCheckout(user.id);
        if (body.recover === true && account && checkout?.state === "open") {
          const session = await recoverCheckout(account, checkout);
          if (session) await finishCheckout(session, checkout, account);
          account = await store.account(user.id);
          checkout = await store.latestCheckout(user.id);
        }
        return http.json({
          plan: account?.plan ?? null,
          status: account?.status ?? null,
          accessUntil: account?.access_until ?? null,
          checkoutState: checkout?.state ?? null,
          canManage: Boolean(account?.stripe_subscription && !["canceled", "incomplete_expired"].includes(account.status ?? ""))
        });
      }
      if (body?.action === "checkout" && isBillingPlan(body.plan) && typeof body.trial === "boolean") {
        return http.json(await startCheckout(user, body.plan, body.trial));
      }
      if (body?.action === "cancel_checkout") {
        const account = await store.account(user.id);
        const checkout = await store.latestCheckout(user.id);
        if (!account || checkout?.state !== "open") return http.json({ result: "checkout_canceled" });
        const session = await recoverCheckout(account, checkout);
        if (!session) return http.json({ result: "try_later" });
        if (session.status === "open") {
          await stripe(`checkout/sessions/${session.id}/expire`, {}, { post: true });
          await store.rpc("mmi_expire_billing_checkout", { p_attempt: checkout.id });
          return http.json({ result: "checkout_canceled" });
        }
        await finishCheckout(session, checkout, account);
        return http.json({ result: session.status === "expired" ? "checkout_canceled" : "refresh_status" });
      }
      if (body?.action === "portal") {
        const account = await store.account(user.id);
        if (!account?.stripe_subscription) return http.json({ result: "no_subscription" }, 409);
        const portal = await stripe("billing_portal/sessions", {
          customer: account.stripe_customer,
          return_url: returnUrl
        }, { post: true });
        return http.json({ url: validStripeUrl(portal.url, "billing.stripe.com") });
      }
      return http.json({ result: "invalid_request" }, 400);
    } catch (error) {
      return error instanceof EdgeRequestError ? http.json({ result: "invalid_request" }, error.status) : http.json({ result: "unavailable" }, 503);
    }
  };
}
function validStripeUrl(input, host) {
  if (!input) throw new Error("Stripe URL is missing");
  const url = new URL(input);
  if (url.origin !== `https://${host}` || url.username || url.password) throw new Error("Invalid Stripe URL");
  return url.href;
}

// supabase/functions/mmi-billing/index.ts
var Deno = globalThis.Deno;
var get = (name) => Deno.env.get(name) ?? "";
function configure() {
  const mode = get("STRIPE_MODE");
  if (get("STRIPE_BILLING_ENABLED") !== "true" || !["test", "live"].includes(mode)) return null;
  const db = createClient(get("SUPABASE_URL"), get("SUPABASE_SERVICE_ROLE_KEY"), {
    auth: { persistSession: false, autoRefreshToken: false }
  });
  const unwrap = (response) => {
    if (response.error) throw new Error("Billing storage unavailable");
    return response.data;
  };
  const store = {
    account: async (id) => unwrap(await db.from("mmi_billing_accounts").select("user_id,stripe_customer,stripe_subscription,status,plan,access_until").eq("user_id", id).maybeSingle()),
    saveAccount: async (id, customer) => {
      unwrap(await db.from("mmi_billing_accounts").upsert(
        { user_id: id, stripe_customer: customer },
        { onConflict: "user_id", ignoreDuplicates: true }
      ));
    },
    checkout: async (id) => unwrap(await db.from("mmi_billing_checkouts").select("*").eq("id", id).maybeSingle()),
    latestCheckout: async (id) => unwrap(await db.from("mmi_billing_checkouts").select("*").eq("user_id", id).order("created_at", { ascending: false }).limit(1).maybeSingle()),
    bindCheckout: async (id, session) => {
      const updated = unwrap(await db.from("mmi_billing_checkouts").update({ stripe_session: session }).eq("id", id).is("stripe_session", null).select("stripe_session").maybeSingle());
      if (updated?.stripe_session === session) return;
      const previous = await store.checkout(id);
      if (previous?.stripe_session !== session) throw new Error("Checkout binding failed");
    },
    rpc: async (name, args) => unwrap(await db.rpc(name, args))
  };
  return createBillingHandler({
    config: {
      origin: get("BILLING_APP_ORIGIN"),
      live: mode === "live",
      stripeKey: get("STRIPE_API_KEY"),
      webhookSecret: get("STRIPE_WEBHOOK_SECRET"),
      abuseKey: get("BILLING_ABUSE_HMAC_KEY"),
      prices: { starter: get("STRIPE_PRICE_STARTER"), plus: get("STRIPE_PRICE_PLUS"), unlimited: get("STRIPE_PRICE_UNLIMITED") }
    },
    store,
    authenticate: async (bearer) => {
      const { data: { user }, error } = await db.auth.getUser(bearer);
      return !error && user?.email && user.email_confirmed_at && user.role === "authenticated" ? { id: user.id, email: user.email } : null;
    }
  });
}
var handler = null;
try {
  handler = configure();
} catch {
  console.error("Invalid billing configuration");
}
Deno.serve((request) => handler?.(request) ?? new Response("Billing unavailable", { status: 503 }));
