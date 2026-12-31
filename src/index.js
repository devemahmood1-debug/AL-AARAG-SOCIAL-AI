import { AGENTS } from './config.js';
import { authorizeAdmin, handleTelegramUpdate } from './engine.js';
import { safeEqual } from './guards.js';
import { deriveWebhookSecret, registerAllWebhooks } from './telegram.js';

const VERSION = '0.3.0';
const MAX_WEBHOOK_BYTES = 64 * 1024;

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }
});

async function handleWebhook(request, env, agentId) {
  const agent = AGENTS.find(item => item.id === agentId);
  if (!agent) return json({ ok: false }, 404);

  const expectedSecret = await deriveWebhookSecret(env.WEBHOOK_MASTER_SECRET, agentId);
  const receivedSecret = request.headers.get('X-Telegram-Bot-Api-Secret-Token') || '';
  if (!safeEqual(receivedSecret, expectedSecret)) return json({ ok: false }, 403);

  let update;
  try {
    const rawBody = await request.arrayBuffer();
    if (rawBody.byteLength > MAX_WEBHOOK_BYTES) return json({ ok: false, error: 'payload_too_large' }, 413);
    update = JSON.parse(new TextDecoder().decode(rawBody));
  } catch {
    return json({ ok: false, error: 'invalid_json' }, 400);
  }
  const message = update?.message;
  if (!message?.chat || !message?.from || message.from.is_bot || typeof message.text !== 'string') {
    return json({ ok: true, ignored: true });
  }
  if (!Number.isSafeInteger(Number(message.message_id)) || !Number.isSafeInteger(Number(message.from.id)) || !Number.isSafeInteger(Number(message.chat.id))) {
    return json({ ok: true, ignored: true });
  }

  // Filter unrelated users before the update enters durable storage.
  const ownerRow = await env.DB.prepare("SELECT value FROM app_settings WHERE key = 'owner_user_id'").first();
  const ownerId = ownerRow?.value ?? null;
  if (!ownerId) {
    if (message.chat.type !== 'private' || !/^\/claim(?:\s|$)/u.test(message.text.trim())) {
      return json({ ok: true, ignored: true });
    }
  } else {
    if (String(message.from.id) !== String(ownerId)) return json({ ok: true, ignored: true });
    if (message.chat.type === 'group' || message.chat.type === 'supergroup') {
      const boundRow = await env.DB.prepare("SELECT value FROM app_settings WHERE key = 'bound_chat_id'").first();
      const isBindCommand = /^\/bind(?:@\w+)?(?:\s|$)/u.test(message.text.trim());
      if (String(boundRow?.value ?? '') !== String(message.chat.id) && !isBindCommand) {
        return json({ ok: true, ignored: true });
      }
    } else if (message.chat.type !== 'private') {
      return json({ ok: true, ignored: true });
    }
  }

  if (!env.ROUND_QUEUE || typeof env.ROUND_QUEUE.send !== 'function') {
    console.error(JSON.stringify({ event: 'queue_binding_missing' }));
    return json({ ok: false, error: 'queue_unavailable' }, 503);
  }

  try {
    // Queue send happens before returning 200. If it fails, Telegram may retry;
    // D1 idempotency makes duplicate deliveries safe.
    await env.ROUND_QUEUE.send({ update, ingressAgentId: agentId });
    return json({ ok: true, accepted: true, queued: true });
  } catch (error) {
    console.error(JSON.stringify({ event: 'queue_enqueue_failed', error: String(error?.message || 'unknown').slice(0, 180) }));
    return json({ ok: false, error: 'queue_enqueue_failed' }, 503);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === 'GET' && url.pathname === '/') {
      return json({
        name: 'AL-AARAG SOCIAL AI',
        version: VERSION,
        status: 'online',
        agents: AGENTS.map(({ id, name, provider }) => ({ id, name, provider }))
      });
    }
    if (request.method === 'GET' && url.pathname === '/health') {
      try {
        await env.DB.prepare('SELECT 1 AS ok').first();
        return json({ ok: true, version: VERSION, database: 'reachable', queue: env.ROUND_QUEUE ? 'bound' : 'missing', autonomous_activity: false });
      } catch {
        return json({ ok: false, database: 'unavailable' }, 503);
      }
    }
    if (request.method === 'POST' && url.pathname === '/admin/register-webhooks') {
      if (!(await authorizeAdmin(request, env))) return json({ ok: false, error: 'unauthorized' }, 401);
      try {
        const results = await registerAllWebhooks(env);
        return json({ ok: true, webhooks: results });
      } catch (error) {
        return json({ ok: false, error: String(error?.message || 'webhook_registration_failed').slice(0, 240) }, 400);
      }
    }
    const match = url.pathname.match(/^\/telegram\/([a-z0-9_-]+)$/i);
    if (request.method === 'POST' && match) return handleWebhook(request, env, match[1]);
    return json({ ok: false, error: 'not_found' }, 404);
  },

  async queue(batch, env) {
    for (const queued of batch.messages) {
      const body = queued.body;
      if (!body?.update?.message || !AGENTS.some(agent => agent.id === body.ingressAgentId)) {
        queued.ack();
        continue;
      }
      try {
        const outcome = await handleTelegramUpdate({
          db: env.DB,
          env,
          update: body.update,
          ingressAgentId: body.ingressAgentId
        });
        if (outcome?.status === 'busy') queued.retry({ delaySeconds: 60 });
        else queued.ack();
      } catch (error) {
        console.error(JSON.stringify({
          event: 'queued_update_failed',
          ingressAgentId: body.ingressAgentId,
          updateId: body.update.update_id ?? null,
          error: String(error?.message || 'unknown').slice(0, 220)
        }));
        queued.retry({ delaySeconds: 30 });
      }
    }
  }
};
