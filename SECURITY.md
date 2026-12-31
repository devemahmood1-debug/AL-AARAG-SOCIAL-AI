# Security Notes

- The GitHub repository may remain public during the current build phase by the owner's explicit choice. Never commit `.dev.vars`, API keys, Telegram bot tokens, bootstrap codes, admin tokens, or webhook master secrets.
- Use Cloudflare Worker Secrets for production credentials. `.dev.vars.example` contains placeholders only.
- Store no provider prompt or response bodies in application logs; logs contain coarse error metadata.
- The application accepts text-only Telegram messages from one claimed owner and one bound group/private chat.
- The AI providers receive the user's message plus a bounded excerpt of saved group history and explicit memory items. Do not send passwords, API keys, or highly sensitive data through the group.
- D1 transcript text is not application-level encrypted by this project. Protect the Cloudflare account with strong account security and restrict token scopes.
- `/wipe confirm` deletes message and explicit-memory rows for the current chat, but does not erase provider-side request logs or Telegram's own message history.
- No AI model is guaranteed hallucination-free. For sensitive or time-critical facts, verify independently.
- Queue delivery is at-least-once. The engine uses D1 idempotency and persisted agent states, but external provider/Telegram calls cannot participate in a D1 transaction.
