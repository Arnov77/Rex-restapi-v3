import { randomBytes } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';


import { AppError } from '@shared/errors.js';
import { buildSystemPrompt, type SystemPromptConfig } from './heru.presets.js';
import { wibNow } from '@shared/utils/wibNow.js';
import { withHermes } from '@shared/hermesRotator.js';

const HERMES_MODEL = '772f2dkv/zai-org/GLM-5.3-Flash';

const MAX_HISTORY_MESSAGES = 20;
const SESSION_TTL_SECONDS = 24 * 60 * 60;

async function callHermes(messages: any[]): Promise<string> {
  return withHermes(async (client) => {
    const completion = await client.chat.completions.create({
      model: HERMES_MODEL,
      messages,
      temperature: 0.85,
      max_tokens: 512,
    });
    const content = completion.choices[0]?.message?.content;
    if (!content) throw new AppError(502, 'HERU_EMPTY_RESPONSE', 'Hermes returned no response');
    return content.trim();
  });
}

/** Sent per request, not stored in history: "now" only matters for this turn. */
function timeContext(date: Date = new Date()): string {
  return `Waktu sekarang: ${wibNow(date)}. Pakai ini kalau ditanya hari, tanggal, atau jam. Jangan pakai tanggal pelatihan lu.`;
}

export interface HeruResult {
  reply: string;
  session: string;
  expiresAt: string;
  historyLength: number;
}

interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

interface SessionRow {
  id: string;
  history: ChatMessage[];
  expires_at: string;
}

function generateSessionId(): string {
  return randomBytes(12).toString('base64url');
}

async function findSession(db: SupabaseClient, id: string): Promise<SessionRow | null> {
  const { data, error } = await db
    .from('heru_sessions')
    .select('*')
    .eq('id', id)
    .gt('expires_at', new Date().toISOString())
    .maybeSingle<SessionRow>();
  if (error) throw new AppError(500, 'HERU_DB_ERROR', error.message);
  return data ?? null;
}

async function upsertSession(
  db: SupabaseClient,
  id: string,
  history: ChatMessage[],
  ownerKeyId: string | null,
): Promise<SessionRow> {
  const { data, error } = await db.rpc('upsert_heru_session', {
    p_id: id,
    p_history: history,
    p_owner_key: ownerKeyId,
    p_ttl_seconds: SESSION_TTL_SECONDS,
  });
  if (error) throw new AppError(500, 'HERU_DB_ERROR', error.message);
  const row = Array.isArray(data) ? data[0] : data;
  if (!row) throw new AppError(500, 'HERU_DB_ERROR', 'empty upsert result');
  return row as SessionRow;
}

export async function chatWithHeru(
  db: SupabaseClient,
  text: string,
  sessionId: string | undefined,
  config?: SystemPromptConfig,
  ownerKeyId: string | null = null,
): Promise<HeruResult> {
  const id = sessionId ?? generateSessionId();
  const existing = await findSession(db, id);
  const history: ChatMessage[] = existing?.history ?? [];

  const systemPrompt = buildSystemPrompt(config);

  const messages = [
    { role: 'system' as const, content: systemPrompt },
    { role: 'system' as const, content: timeContext() },
    ...history.map((m) => ({ role: m.role, content: m.content })),
    { role: 'user' as const, content: text },
  ];

  const reply = await callHermes(messages);

  const updatedHistory: ChatMessage[] = [
    ...history,
    { role: 'user' as const, content: text },
    { role: 'assistant' as const, content: reply },
  ].slice(-MAX_HISTORY_MESSAGES);

  const saved = await upsertSession(db, id, updatedHistory, ownerKeyId);

  return {
    reply,
    session: id,
    expiresAt: saved.expires_at,
    historyLength: updatedHistory.length,
  };
}
