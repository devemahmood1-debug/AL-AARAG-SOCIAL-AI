import { AGENTS, getAgent } from './config.js';
import { buildAgentSystemPrompt, clampText, estimateTokens, humanDelayMs, makeContextPrompt, parseCommand, safeEqual } from './guards.js';
import { addAgentMemory, addMemory, forgetAgentMemory, forgetAllAgentMemories, forgetAllMemories, forgetMemory, getDailyUsage, getSetting, listAgentMemories, listMemories, loadConversationContext, recordDailyUsage, setSetting } from './memory.js';
import { completeRoundIfReady, createOrLoadRound, listRoundAgents, makeRoundOwnerMessageVisible, markRoundAgentGenerating, markRoundAgentSending, persistRoundAgentDelivery, saveGeneratedReply, setRoundAgentState } from './rounds.js';
import { generateReply } from './providers.js';
import { sendText, sendTyping } from './telegram.js';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function abuDiabFallback(ownerText) {
  const text = String(ownerText || '').trim();
  if (/^(مرحبا|مرحباً|هلا|أهلا|اهلا|السلام عليكم|صباح الخير|مسا الخير)[\s!؟.،]*$/u.test(text)) {
    return 'أهلاً، شو الأخبار؟ كيف ماشي يومك؟';
  }
  if (/[؟?]|شو رأيك|ما رأيك|برأيك|بتعتقد|هل /u.test(text)) {
    return 'خليني أفهم النقطة اللي بدك رأيي فيها بدقة؛ شو أهم تفصيل لازم آخده بالحسبان؟';
  }
  return 'أنا معك، بس وضّحلي النقطة شوي حتى أعطيك رأيي بصراحة.';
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
    const text = `أوامر المجموعة:\n/bind — ربط المجموعة الخاصة\n/pause — إيقاف الردود\n/resume — تشغيل الردود\n/remember نص — حفظ معلومة مشتركة\n/remember @abu-ahmad نص — حفظ ذكرى خاصة لأبو أحمد (وكذلك abu-tahseen وabu-janti وabu-diab)\n/memory — عرض الذكريات\n/memory @abu-ahmad — عرض ذاكرة بوت محدد\n/forget رقم أو all — حذف ذكرى أو كل الذكريات\n/forget @abu-ahmad رقم — حذف ذكرى خاصة\n/status — حالة المحرك والاستهلاك\n/wipe confirm — حذف سجل هذه المحادثة وذكرياتها\n\nللبدء: أرسل /claim CODE في المحادثة الخاصة مع أحد البوتات، ثم /bind داخل مجموعتك.`;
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
      await replyWithIngressBot(env, ingressAgentId, chatId, 'للحفظ المشترك: /remember نص\nوللحفظ لبوت واحد: /remember @abu-ahmad نص (أو @abu-tahseen / @abu-janti / @abu-diab).', message.message_id);
      return true;
    }
    const targetMatch = command.args.match(/^@?(abu-ahmad|abu-tahseen|abu-janti|abu-diab)\s+([\s\S]+)$/iu);
    if (targetMatch) {
      const target = AGENTS.find(item => item.id === targetMatch[1].toLowerCase());
      const item = await addAgentMemory(db, memoryChatId, target.id, clampText(targetMatch[2], 600), `${chatId}:${message.message_id}:agent-memory:${target.id}`);
      await replyWithIngressBot(env, ingressAgentId, chatId, `حفظتها بذاكرة ${target.name} الخاصة، رقم #${item.id}.`, message.message_id);
      return true;
    }
    const item = await addMemory(db, memoryChatId, clampText(command.args, 600), `${chatId}:${message.message_id}:remember`);
    await replyWithIngressBot(env, ingressAgentId, chatId, `حفظتها بالذاكرة المشتركة رقم #${item.id}؛ كل البوتات بيشوفوها.`, message.message_id);
    return true;
  }
  if (command.name === 'memory') {
    const targetMatch = command.args.match(/^@?(abu-ahmad|abu-tahseen|abu-janti|abu-diab)$/iu);
    if (targetMatch) {
      const target = AGENTS.find(item => item.id === targetMatch[1].toLowerCase());
      const items = await listAgentMemories(db, memoryChatId, target.id);
      const body = items.length ? items.slice(0, 20).map(item => `#${item.id} — ${item.content}`).join('\n') : 'ذاكرته الخاصة لسا فاضية.';
      await replyWithIngressBot(env, ingressAgentId, chatId, `ذاكرة ${target.name} الخاصة:\n${body}`, message.message_id);
      return true;
    }
    const shared = await listMemories(db, memoryChatId);
    const sections = [];
    if (shared.length) sections.push('مشتركة بين الأربعة:\n' + shared.slice(0, 8).map(item => `#${item.id} — ${item.content}`).join('\n'));
    for (const target of AGENTS) {
      const items = await listAgentMemories(db, memoryChatId, target.id);
      sections.push(`${target.name}:\n` + (items.length ? items.slice(0, 5).map(item => `#${item.id} — ${item.content}`).join('\n') : 'لا توجد ذكريات خاصة.'));
    }
    await replyWithIngressBot(env, ingressAgentId, chatId, sections.join('\n\n') || 'ما في ذكريات محفوظة بعد.', message.message_id);
    return true;
  }
  if (command.name === 'forget') {
    if (command.args.toLowerCase() === 'all') {
      const sharedCount = await forgetAllMemories(db, memoryChatId);
      const privateCount = await forgetAllAgentMemories(db, memoryChatId);
      await replyWithIngressBot(env, ingressAgentId, chatId, `حذفت ${sharedCount} ذكرى مشتركة و${privateCount} ذكرى خاصة. سجل المحادثة نفسه بقي محفوظ.`, message.message_id);
      return true;
    }
    const targetMatch = command.args.match(/^@?(abu-ahmad|abu-tahseen|abu-janti|abu-diab)\s+(\d+)$/iu);
    if (targetMatch) {
      const target = AGENTS.find(item => item.id === targetMatch[1].toLowerCase());
      const id = Number(targetMatch[2]);
      const removed = await forgetAgentMemory(db, memoryChatId, target.id, id);
      await replyWithIngressBot(env, ingressAgentId, chatId, removed ? `حذفت الذكرى #${id} من ذاكرة ${target.name}.` : 'ما لقيت هالذكرى بذاكرته الخاصة.', message.message_id);
      return true;
    }
    const id = Number(command.args);
    const removed = Number.isInteger(id) && id > 0 ? await forgetMemory(db, memoryChatId, id) : false;
    await replyWithIngressBot(env, ingressAgentId, chatId, removed ? `حذفت الذكرى المشتركة #${id}.` : 'ما لقيت هالرقم. استخدم /memory أو /forget all.', message.message_id);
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
      db.prepare('DELETE FROM agent_memory_items WHERE chat_id = ?').bind(memoryChatId),
      db.prepare('DELETE FROM turn_counters WHERE chat_id = ?').bind(memoryChatId)
    ]);
    await replyWithIngressBot(env, ingressAgentId, chatId, 'انمسح سجل هالمحادثة وجولاتها وذكرياتها. احتفظت فقط بعلامات منع تكرار تحديثات Telegram حتى ما ترجع رسائل قديمة بعد المسح.', message.message_id);
    return true;
  }
  return false;
}

async function processAgentMessage({ db, env, message, ingressAgentId }) {
  const agent = getAgent(ingressAgentId);
  if (!agent) throw new Error('unknown_ingress_agent');

  const chatId = String(message.chat.id);
  const ownerText = clampText(message.text, 3500);
  if (!ownerText || (await getSetting(db, 'paused')) === '1') return { status: 'ignored' };

  const contextBeforeMessage = await loadConversationContext(db, chatId, ownerText, env, agent.id);
  const conversation = await createOrLoadRound(db, {
    message,
    ingressAgentId,
    ownerText,
    inactivityHours: contextBeforeMessage.inactivityHours
  });
  await makeRoundOwnerMessageVisible(db, conversation);

  const runs = await listRoundAgents(db, conversation.id);
  const run = runs.find(item => item.agent_id === agent.id);
  if (!run) throw new Error('agent_message_record_missing');

  if (['sent', 'failed', 'skipped', 'uncertain'].includes(run.status)) {
    await completeRoundIfReady(db, conversation.id);
    return { status: 'duplicate', agentId: agent.id };
  }

  // A stale in-flight record is never regenerated or re-sent automatically.
  if (run.status === 'generating') {
    await setRoundAgentState(db, conversation.id, run.agent_index, 'uncertain', 'worker_interrupted_during_generation');
    await completeRoundIfReady(db, conversation.id);
    return { status: 'uncertain', agentId: agent.id };
  }
  if (run.status === 'sending') {
    if (run.response_text) {
      await persistRoundAgentDelivery(db, {
        roundId: conversation.id,
        chatId,
        agentIndex: run.agent_index,
        agentId: agent.id,
        displayName: agent.name,
        text: run.response_text,
        deliveryState: 'uncertain'
      });
    } else {
      await setRoundAgentState(db, conversation.id, run.agent_index, 'uncertain', 'worker_interrupted_during_telegram_send');
    }
    await completeRoundIfReady(db, conversation.id);
    return { status: 'uncertain', agentId: agent.id };
  }

  let reply = run.response_text;
  if (run.status === 'pending') {
    const context = await loadConversationContext(db, chatId, ownerText, env, agent.id);
    const systemPrompt = buildAgentSystemPrompt(agent);
    const userPrompt = makeContextPrompt({
      ownerText,
      ...context,
      currentTelegramMessageId: message.message_id,
      inactivityHours: conversation.inactivity_hours,
      agentId: agent.id
    });
    const estimated = estimateTokens(systemPrompt) + estimateTokens(userPrompt);

    // Usage is telemetry only. No provider quota or response-length cap is enforced here.
    await recordDailyUsage(db, agent.provider, estimated);
    const claimed = await markRoundAgentGenerating(db, conversation.id, run.agent_index);
    if (!claimed) return { status: 'busy', agentId: agent.id };

    try {
      const generated = await generateReply({ env, agent, systemPrompt, userPrompt });
      reply = String(generated.text || '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();

      // Abu Diab must not silently skip an owner message. If the model still
      // emits NO_REPLY, give it one focused retry, then use a brief safe reply.
      if (agent.id === 'abu-diab' && (!reply || /^\[NO_REPLY\]$/i.test(reply))) {
        try {
          const retry = await generateReply({
            env,
            agent,
            systemPrompt: `${systemPrompt}\nقاعدة إلزامية: لا تصمت عن رسالة محمود الحالية. أجب بجملة شامية طبيعية ومختصرة، ولا تكتب [NO_REPLY].`,
            userPrompt: `${userPrompt}\n\nمطلوب منك الآن رد حواري مباشر على رسالة محمود الحالية. لا تستخدم [NO_REPLY].`
          });
          reply = String(retry.text || '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
        } catch {
          // A retry failure must not turn a deliberate NO_REPLY into silence.
        }
        if (!reply || /^\[NO_REPLY\]$/i.test(reply)) reply = abuDiabFallback(ownerText);
      }

      if (/^\[NO_REPLY\]$/i.test(reply)) {
        await setRoundAgentState(db, conversation.id, run.agent_index, 'skipped');
        await completeRoundIfReady(db, conversation.id);
        return { status: 'skipped', agentId: agent.id };
      }
      if (!reply) throw new Error('Empty generated reply');
      await saveGeneratedReply(db, conversation.id, run.agent_index, reply);
    } catch (error) {
      await setRoundAgentState(db, conversation.id, run.agent_index, 'failed', String(error?.message || 'provider_failed'));
      console.error(JSON.stringify({
        event: 'agent_generation_failed',
        agent: agent.id,
        provider: agent.provider,
        error: String(error?.message || 'unknown').slice(0, 220)
      }));
      await completeRoundIfReady(db, conversation.id);
      return { status: 'failed', agentId: agent.id };
    }
  }

  if (!reply) {
    await setRoundAgentState(db, conversation.id, run.agent_index, 'failed', 'missing_saved_response');
    await completeRoundIfReady(db, conversation.id);
    return { status: 'failed', agentId: agent.id };
  }

  await markRoundAgentSending(db, conversation.id, run.agent_index);
  try {
    // Show typing only after the answer exists, so a slow provider cannot leave
    // Telegram displaying an endless "typing…" indicator.
    await sendTyping(env, agent.id, chatId).catch(() => null);
    await sleep(humanDelayMs(reply, conversation.turn_number, 0));
    const sent = await sendText(env, agent.id, chatId, reply, message.message_id);
    await persistRoundAgentDelivery(db, {
      roundId: conversation.id,
      chatId,
      agentIndex: run.agent_index,
      agentId: agent.id,
      displayName: agent.name,
      text: reply,
      telegramMessageId: sent?.message_id ?? null,
      deliveryState: 'sent'
    });
  } catch (error) {
    // Telegram has no sendMessage idempotency key; an ambiguous failure is not retried.
    await persistRoundAgentDelivery(db, {
      roundId: conversation.id,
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

  await completeRoundIfReady(db, conversation.id);
  return { status: 'processed', agentId: agent.id };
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

export async function claimAgentInboundUpdate(db, { botId, updateId, chatId, messageId }) {
  await db.prepare(`INSERT OR IGNORE INTO agent_inbound_updates(bot_id, update_id, chat_id, message_id, status)
    VALUES(?, ?, ?, ?, 'received')`)
    .bind(botId, Number(updateId), String(chatId), Number(messageId)).run();
  const claimed = await db.prepare(`UPDATE agent_inbound_updates
    SET status = 'processing', attempts = attempts + 1,
        lease_until = strftime('%Y-%m-%dT%H:%M:%fZ','now', '+5 minutes'),
        last_error = NULL
    WHERE bot_id = ? AND chat_id = ? AND message_id = ?
      AND (status = 'received' OR (status = 'processing' AND
        (lease_until IS NULL OR julianday(lease_until) < julianday('now'))))
    RETURNING bot_id`)
    .bind(botId, String(chatId), Number(messageId)).first();
  return Boolean(claimed);
}

async function getAgentInboundUpdateStatus(db, botId, chatId, messageId) {
  return db.prepare(`SELECT status, lease_until FROM agent_inbound_updates
    WHERE bot_id = ? AND chat_id = ? AND message_id = ? LIMIT 1`)
    .bind(botId, String(chatId), Number(messageId)).first();
}

async function finishAgentInboundUpdate(db, botId, chatId, messageId) {
  await db.prepare(`UPDATE agent_inbound_updates SET status = 'processed',
    processed_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
    lease_until = NULL, last_error = NULL
    WHERE bot_id = ? AND chat_id = ? AND message_id = ?`)
    .bind(botId, String(chatId), Number(messageId)).run();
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
  const command = parseCommand(message.text);
  const isGroupMessage = message.chat.type === 'group' || message.chat.type === 'supergroup';
  // Commands and private-chat replies are handled once. Ordinary group messages
  // are independently claimed once per bot, allowing all four listeners to run.
  const independentAgentMessage = isGroupMessage && !command;
  const claim = independentAgentMessage
    ? await claimAgentInboundUpdate(db, {
        botId: ingressAgentId,
        updateId: update.update_id ?? message.message_id,
        chatId,
        messageId: message.message_id
      })
    : await claimInboundUpdate(db, {
        botId: ingressAgentId,
        updateId: update.update_id ?? message.message_id,
        chatId,
        messageId: message.message_id
      });

  if (!claim) {
    const status = independentAgentMessage
      ? await getAgentInboundUpdateStatus(db, ingressAgentId, chatId, message.message_id)
      : await getInboundUpdateStatus(db, chatId, message.message_id);
    return { status: status?.status === 'processing' ? 'busy' : 'duplicate' };
  }

  const finish = () => independentAgentMessage
    ? finishAgentInboundUpdate(db, ingressAgentId, chatId, message.message_id)
    : finishInboundUpdate(db, chatId, message.message_id);
  const release = error => independentAgentMessage
    ? db.prepare(`UPDATE agent_inbound_updates SET status = 'received', lease_until = NULL, last_error = ?
        WHERE bot_id = ? AND chat_id = ? AND message_id = ? AND status = 'processing'`)
        .bind(String(error?.message || 'processing_failed').slice(0, 220), ingressAgentId, chatId, Number(message.message_id)).run()
    : db.prepare(`UPDATE inbound_updates SET status = 'received', lease_until = NULL, last_error = ?
        WHERE chat_id = ? AND message_id = ? AND status = 'processing'`)
        .bind(String(error?.message || 'processing_failed').slice(0, 220), chatId, Number(message.message_id)).run();

  try {
    const ownerId = await getSetting(db, 'owner_user_id');
    if (!ownerId) {
      await handleCommand({ db, env, message, ingressAgentId, ownerId: null });
      await finish();
      return;
    }
    if (ownerId !== String(message.from.id)) {
      await finish();
      return;
    }

    if (command) {
      const handled = await handleCommand({ db, env, message, ingressAgentId, ownerId });
      if (handled) {
        await finish();
        return;
      }
    }

    const boundChatId = await getSetting(db, 'bound_chat_id');
    if (isGroupMessage) {
      if (!boundChatId || boundChatId !== chatId) {
        await finish();
        return;
      }
    } else if (message.chat.type === 'private') {
      await replyWithIngressBot(env, ingressAgentId, chatId,
        'يا هلا 😄 الأوامر والذاكرة بتقدر تستخدمها هون، بس القعدة والحكي بيناتنا بالمجموعة المشتركة. افتح المجموعة واكتب هناك.', message.message_id);
      await finish();
      return;
    } else {
      await finish();
      return;
    }

    const outcome = await processAgentMessage({ db, env, message, ingressAgentId });
    await finish();
    return outcome;
  } catch (error) {
    await release(error).catch(() => null);
    throw error;
  }
}

export async function authorizeAdmin(request, env) {
  const header = request.headers.get('Authorization') || '';
  const match = header.match(/^Bearer\s+(.+)$/i);
  return Boolean(match && typeof env.ADMIN_TOKEN === 'string' && env.ADMIN_TOKEN.length >= 32 && !env.ADMIN_TOKEN.startsWith('replace_') && safeEqual(match[1], env.ADMIN_TOKEN));
}
