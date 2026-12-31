import { AGENTS, getAgent } from './config.js';
import { buildAgentSystemPrompt, clampText, estimateTokens, humanDelayMs, makeContextPrompt, parseCommand, safeEqual } from './guards.js';
import { addMemory, forgetAllMemories, forgetMemory, getDailyUsage, getSetting, listMemories, loadConversationContext, reserveDailyUsage, setSetting } from './memory.js';
import { completeRoundIfReady, createOrLoadRound, getPreviousTelegramMessageId, listRoundAgents, makeRoundOwnerMessageVisible, markRoundAgentGenerating, markRoundAgentSending, persistRoundAgentDelivery, saveGeneratedReply, setRoundAgentState } from './rounds.js';
import { generateReply } from './providers.js';
import { sendText, sendTyping } from './telegram.js';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function generateWhileTyping({ env, agent, chatId, systemPrompt, userPrompt, maxOutputTokens }) {
  await sendTyping(env, agent.id, chatId).catch(() => null);
  const pulse = setInterval(() => { sendTyping(env, agent.id, chatId).catch(() => null); }, 4000);
  try {
    return await generateReply({ env, agent, systemPrompt, userPrompt, maxOutputTokens });
  } finally {
    clearInterval(pulse);
  }
}

async function replyWithIngressBot(env, agentId, chatId, text, replyTo) {
  const fallbackAgent = getAgent(agentId) || AGENTS[0];
  return sendText(env, fallbackAgent.id, chatId, text, replyTo);
}

async function handleCommand({ db, env, message, ingressAgentId, ownerId }) {
  const command = parseCommand(message.text);
  if (!command) return false;
  const chatId = String(message.chat.id);
  const userId = String(message.from.id);
  const chatType = message.chat.type;

  if (command.name === 'claim' && ownerId) return true;

  if (!ownerId && command.name === 'claim') {
    const validBootstrap = typeof env.BOOTSTRAP_CODE === 'string' && env.BOOTSTRAP_CODE.length >= 24 && !env.BOOTSTRAP_CODE.startsWith('replace_');
    const valid = chatType === 'private' && validBootstrap && safeEqual(command.args, env.BOOTSTRAP_CODE);
    if (!valid) return true;
    await setSetting(db, 'owner_user_id', userId);
    await replyWithIngressBot(env, ingressAgentId, chatId,
      'تم تسجيل حسابك كصاحب المجموعة. هلق أضف البوتات الأربعة للمجموعة، وبعدين ابعت /bind من داخلها.', message.message_id);
    return true;
  }

  if (!ownerId || ownerId !== userId) return true;

  if (command.name === 'start' || command.name === 'help') {
    const text = `أوامر المجموعة:\n/bind — ربط المجموعة الخاصة\n/pause — إيقاف الردود\n/resume — تشغيل الردود\n/remember نص — حفظ معلومة ثابتة\n/memory — عرض الذكريات\n/forget رقم أو all — حذف ذكرى أو كل الذكريات\n/status — حالة المحرك والاستهلاك\n/wipe confirm — حذف سجل هذه المحادثة وذكرياتها\n\nللبدء: أرسل /claim CODE في المحادثة الخاصة مع أحد البوتات، ثم /bind داخل مجموعتك.`;
    await replyWithIngressBot(env, ingressAgentId, chatId, text, message.message_id);
    return true;
  }

  if (command.name === 'bind') {
    if (chatType !== 'group' && chatType !== 'supergroup') {
      await replyWithIngressBot(env, ingressAgentId, chatId, 'أمر /bind لازم ينبعت من جوّا مجموعة Telegram، مو بالمحادثة الخاصة.', message.message_id);
      return true;
    }
    await setSetting(db, 'bound_chat_id', chatId);
    await setSetting(db, 'paused', '0');
    await replyWithIngressBot(env, ingressAgentId, chatId, 'تم ربط هالمجموعة. من هلق الردود بتبدأ بس لما تكتب أنت، وما في أي حكي تلقائي بغيابك.', message.message_id);
    return true;
  }

  const boundChatId = await getSetting(db, 'bound_chat_id');
  const memoryChatId = chatType === 'private' && boundChatId ? boundChatId : chatId;
  if (chatType !== 'private' && boundChatId !== chatId) {
    await replyWithIngressBot(env, ingressAgentId, chatId, 'هاي المجموعة مو مربوطة بحساب محمود. ابعت /bind من المجموعة الخاصة بعد تسجيل المالك.', message.message_id);
    return true;
  }

  if (command.name === 'pause') {
    await setSetting(db, 'paused', '1');
    await replyWithIngressBot(env, ingressAgentId, chatId, 'تمام، وقفنا الردود. ما رح نحكي إلا لما تبعت /resume.', message.message_id);
    return true;
  }
  if (command.name === 'resume') {
    await setSetting(db, 'paused', '0');
    await replyWithIngressBot(env, ingressAgentId, chatId, 'رجعنا يا زلمة 😄 ناطرين أول موضوع منك.', message.message_id);
    return true;
  }
  if (command.name === 'remember') {
    if (!command.args) {
      await replyWithIngressBot(env, ingressAgentId, chatId, 'اكتبها هيك: /remember المعلومة اللي بدك نحتفظ فيها', message.message_id);
      return true;
    }
    const item = await addMemory(db, memoryChatId, clampText(command.args, 600), `${chatId}:${message.message_id}:remember`);
    await replyWithIngressBot(env, ingressAgentId, chatId, `حفظتها بالذاكرة رقم #${item.id}.`, message.message_id);
    return true;
  }
  if (command.name === 'memory') {
    const items = await listMemories(db, memoryChatId);
    const text = items.length
      ? items.slice(0, 15).map(item => `#${item.id} — ${item.content}`).join('\n')
      : 'ما في ذكريات ثابتة محفوظة بعد. فيك تستخدم /remember.';
    await replyWithIngressBot(env, ingressAgentId, chatId, text, message.message_id);
    return true;
  }
  if (command.name === 'forget') {
    if (command.args.toLowerCase() === 'all') {
      const count = await forgetAllMemories(db, memoryChatId);
      await replyWithIngressBot(env, ingressAgentId, chatId, `حذفت ${count} ذكرى ثابتة. سجل المحادثة نفسه بقي محفوظ.`, message.message_id);
      return true;
    }
    const id = Number(command.args);
    const removed = Number.isInteger(id) && id > 0 ? await forgetMemory(db, memoryChatId, id) : false;
    await replyWithIngressBot(env, ingressAgentId, chatId, removed ? `حذفت الذكرى #${id}.` : 'ما لقيت هالرقم. استخدم /memory لتشوف الأرقام، أو /forget all لمسحها كلها.', message.message_id);
    return true;
  }
  if (command.name === 'status') {
    const paused = (await getSetting(db, 'paused')) === '1';
    const usage = await getDailyUsage(db);
    const usageText = usage.length ? usage.map(row => `${row.provider}: ${row.requests} طلب / نحو ${row.estimated_tokens} توكن`).join('\n') : 'ما في استهلاك مسجل اليوم.';
    await replyWithIngressBot(env, ingressAgentId, chatId,
      `الحالة: ${paused ? 'متوقف مؤقتاً' : 'شغّال'}\nالوكلاء: ${AGENTS.map(agent => agent.name).join('، ')}\n\nاستهلاك اليوم (تقديري):\n${usageText}\n\nما في نشاط تلقائي عند غيابك.`, message.message_id);
    return true;
  }
  if (command.name === 'wipe') {
    if (command.args !== 'confirm') {
      await replyWithIngressBot(env, ingressAgentId, chatId, 'هذا سيمسح سجل المحادثة والذكريات الثابتة لهذه الدردشة. للتأكيد ابعت /wipe confirm', message.message_id);
      return true;
    }
    await db.batch([
      db.prepare(`DELETE FROM round_agent_runs WHERE round_id IN (SELECT id FROM conversation_rounds WHERE chat_id = ?)`).bind(memoryChatId),
      db.prepare('DELETE FROM conversation_rounds WHERE chat_id = ?').bind(memoryChatId),
      db.prepare('DELETE FROM messages WHERE chat_id = ?').bind(memoryChatId),
      db.prepare('DELETE FROM memory_items WHERE chat_id = ?').bind(memoryChatId),
      db.prepare('DELETE FROM turn_counters WHERE chat_id = ?').bind(memoryChatId)
    ]);
    await replyWithIngressBot(env, ingressAgentId, chatId, 'انمسح سجل هالمحادثة وجولاتها وذكرياتها. احتفظت فقط بعلامات منع تكرار تحديثات Telegram حتى ما ترجع رسائل قديمة بعد المسح.', message.message_id);
    return true;
  }
  return false;
}

async function processConversation({ db, env, message, ingressAgentId }) {
  const chatId = String(message.chat.id);
  const ownerText = clampText(message.text, 3500);
  if (!ownerText) return;
  if ((await getSetting(db, 'paused')) === '1') return;

  const contextBeforeRound = await loadConversationContext(db, chatId, ownerText, env);
  const round = await createOrLoadRound(db, {
    message,
    ingressAgentId,
    ownerText,
    inactivityHours: contextBeforeRound.inactivityHours
  });
  await makeRoundOwnerMessageVisible(db, round);

  const runs = await listRoundAgents(db, round.id);
  for (const run of runs) {
    if (['sent', 'failed', 'skipped', 'uncertain'].includes(run.status)) continue;

    // If a consumer was interrupted during a provider or Telegram request, its outcome
    // is unknowable. Do not spend tokens or send a duplicate on redelivery.
    if (run.status === 'generating') {
      await setRoundAgentState(db, round.id, run.agent_index, 'uncertain', 'worker_interrupted_during_generation');
      continue;
    }
    if (run.status === 'sending') {
      if (run.response_text) {
        await persistRoundAgentDelivery(db, {
          roundId: round.id,
          chatId,
          agentIndex: run.agent_index,
          agentId: run.agent_id,
          displayName: getAgent(run.agent_id)?.name || run.agent_id,
          text: run.response_text,
          deliveryState: 'uncertain'
        });
      } else {
        await setRoundAgentState(db, round.id, run.agent_index, 'uncertain', 'worker_interrupted_during_telegram_send');
      }
      continue;
    }

    const agent = getAgent(run.agent_id);
    if (!agent) {
      await setRoundAgentState(db, round.id, run.agent_index, 'failed', 'unknown_agent');
      continue;
    }

    let reply = run.response_text;
    if (run.status === 'pending') {
      const context = await loadConversationContext(db, chatId, ownerText, env);
      const systemPrompt = buildAgentSystemPrompt(agent);
      const userPrompt = makeContextPrompt({
        ownerText,
        ...context,
        currentTelegramMessageId: message.message_id,
        inactivityHours: round.inactivity_hours,
        roundIndex: run.agent_index,
        roundSize: runs.length
      });
      const maxOutputTokens = Math.max(65, Math.min(110, Number(env.MAX_OUTPUT_TOKENS) || 90));
      const estimated = estimateTokens(systemPrompt) + estimateTokens(userPrompt) + maxOutputTokens;
      const budget = await reserveDailyUsage(db, agent.provider, estimated, env);
      if (!budget.allowed) {
        await setRoundAgentState(db, round.id, run.agent_index, 'skipped', 'daily_budget_exhausted');
        continue;
      }

      await markRoundAgentGenerating(db, round.id, run.agent_index);
      try {
        const generated = await generateWhileTyping({ env, agent, chatId, systemPrompt, userPrompt, maxOutputTokens });
        reply = clampText(generated.text, 1100);
        if (!reply) throw new Error('Empty generated reply');
        await saveGeneratedReply(db, round.id, run.agent_index, reply);
      } catch (error) {
        await setRoundAgentState(db, round.id, run.agent_index, 'failed', String(error?.message || 'provider_failed'));
        console.error(JSON.stringify({
          event: 'agent_generation_failed',
          agent: agent.id,
          provider: agent.provider,
          error: String(error?.message || 'unknown').slice(0, 220)
        }));
        continue;
      }
    }

    if (!reply) {
      await setRoundAgentState(db, round.id, run.agent_index, 'failed', 'missing_saved_response');
      continue;
    }

    await markRoundAgentSending(db, round.id, run.agent_index);
    const replyToMessageId = await getPreviousTelegramMessageId(db, round.id, run.agent_index, message.message_id);
    try {
      await sendTyping(env, agent.id, chatId).catch(() => null);
      await sleep(humanDelayMs(reply, round.turn_number, run.agent_index));
      const sent = await sendText(env, agent.id, chatId, reply, replyToMessageId);
      await persistRoundAgentDelivery(db, {
        roundId: round.id,
        chatId,
        agentIndex: run.agent_index,
        agentId: agent.id,
        displayName: agent.name,
        text: reply,
        telegramMessageId: sent?.message_id ?? null,
        deliveryState: 'sent'
      });
    } catch (error) {
      // Telegram sendMessage has no idempotency key. A timeout can mean the message
      // reached Telegram even when this Worker did not receive the response.
      // Persist as uncertain and never resend it automatically.
      await persistRoundAgentDelivery(db, {
        roundId: round.id,
        chatId,
        agentIndex: run.agent_index,
        agentId: agent.id,
        displayName: agent.name,
        text: reply,
        deliveryState: 'uncertain'
      });
      console.error(JSON.stringify({
        event: 'agent_delivery_uncertain',
        agent: agent.id,
        error: String(error?.message || 'unknown').slice(0, 220)
      }));
    }
  }

  await completeRoundIfReady(db, round.id);
}

export async function claimInboundUpdate(db, { botId, updateId, chatId, messageId }) {
  await db.prepare(`INSERT OR IGNORE INTO inbound_updates(bot_id, update_id, chat_id, message_id, status)
    VALUES(?, ?, ?, ?, 'received')`)
    .bind(botId, Number(updateId), String(chatId), Number(messageId)).run();
  const claimed = await db.prepare(`UPDATE inbound_updates
    SET status = 'processing', attempts = attempts + 1,
        lease_until = strftime('%Y-%m-%dT%H:%M:%fZ','now', '+5 minutes'),
        last_error = NULL
    WHERE chat_id = ? AND message_id = ?
      AND (status = 'received' OR (status = 'processing' AND
        (lease_until IS NULL OR julianday(lease_until) < julianday('now'))))
    RETURNING id`)
    .bind(String(chatId), Number(messageId)).first();
  return Boolean(claimed);
}

async function getInboundUpdateStatus(db, chatId, messageId) {
  const row = await db.prepare(`SELECT status, lease_until FROM inbound_updates
    WHERE chat_id = ? AND message_id = ? LIMIT 1`)
    .bind(String(chatId), Number(messageId)).first();
  return row;
}
async function finishInboundUpdate(db, chatId, messageId) {
  await db.prepare(`UPDATE inbound_updates SET status = 'processed', processed_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
    lease_until = NULL, last_error = NULL WHERE chat_id = ? AND message_id = ?`)
    .bind(String(chatId), Number(messageId)).run();
}

export async function handleTelegramUpdate({ db, env, update, ingressAgentId }) {
  const message = update?.message;
  if (!message || !message.chat || !message.from || message.from.is_bot || typeof message.text !== 'string') return;

  const chatId = String(message.chat.id);
  const userId = String(message.from.id);
  const claimed = await claimInboundUpdate(db, {
    botId: ingressAgentId,
    updateId: update.update_id ?? message.message_id,
    chatId,
    messageId: message.message_id
  });
  if (!claimed) {
    const status = await getInboundUpdateStatus(db, chatId, message.message_id);
    return { status: status?.status === 'processing' ? 'busy' : 'duplicate' };
  }

  try {
    const ownerId = await getSetting(db, 'owner_user_id');
    if (!ownerId) {
      await handleCommand({ db, env, message, ingressAgentId, ownerId: null });
      await finishInboundUpdate(db, chatId, message.message_id);
      return;
    }
    if (ownerId !== userId) {
      await finishInboundUpdate(db, chatId, message.message_id);
      return;
    }

    const command = parseCommand(message.text);
    if (command) {
      const handled = await handleCommand({ db, env, message, ingressAgentId, ownerId });
      if (handled) {
        await finishInboundUpdate(db, chatId, message.message_id);
        return;
      }
    }

    const boundChatId = await getSetting(db, 'bound_chat_id');
    if (message.chat.type === 'group' || message.chat.type === 'supergroup') {
      if (!boundChatId || boundChatId !== chatId) {
        await finishInboundUpdate(db, chatId, message.message_id);
        return;
      }
    } else if (message.chat.type === 'private') {
      await replyWithIngressBot(env, ingressAgentId, chatId,
        'يا هلا 😄 الأوامر والذاكرة بتقدر تستخدمها هون، بس القعدة والحكي بيناتنا بالمجموعة المشتركة. افتح المجموعة واكتب هناك.', message.message_id);
      await finishInboundUpdate(db, chatId, message.message_id);
      return;
    } else {
      await finishInboundUpdate(db, chatId, message.message_id);
      return;
    }

    await processConversation({ db, env, message, ingressAgentId });
    await finishInboundUpdate(db, chatId, message.message_id);
    return { status: 'processed' };
  } catch (error) {
    await db.prepare(`UPDATE inbound_updates SET status = 'received', lease_until = NULL, last_error = ?
      WHERE chat_id = ? AND message_id = ? AND status = 'processing'`)
      .bind(String(error?.message || 'processing_failed').slice(0, 220), chatId, Number(message.message_id)).run().catch(() => null);
    throw error;
  }
}

export async function authorizeAdmin(request, env) {
  const header = request.headers.get('Authorization') || '';
  const match = header.match(/^Bearer\s+(.+)$/i);
  return Boolean(match && typeof env.ADMIN_TOKEN === 'string' && env.ADMIN_TOKEN.length >= 32 && !env.ADMIN_TOKEN.startsWith('replace_') && safeEqual(match[1], env.ADMIN_TOKEN));
}
