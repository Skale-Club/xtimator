// @vitest-environment node
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, expect, it } from 'vitest'

const company = '10000000-0000-4000-8000-000000000001'
const conversation = '10000000-0000-4000-8000-000000000002'
const user = '10000000-0000-4000-8000-000000000003'
const phone = '+15555550100'
const db = new PGlite()

beforeAll(async () => {
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE TABLE public.companies(id uuid PRIMARY KEY);
    CREATE TABLE public.clients(id uuid PRIMARY KEY);
    CREATE TABLE public.notification_preferences (
      user_id uuid PRIMARY KEY, whatsapp_opt_in_at timestamptz,
      categories jsonb NOT NULL DEFAULT '{}', updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE FUNCTION public.resolve_whatsapp_sender_authority(text)
    RETURNS TABLE(company_id uuid, user_id uuid, authorized boolean) LANGUAGE sql AS $$
      SELECT '${company}'::uuid, '${user}'::uuid, $1 = '${phone}'
    $$;
  `)
  for (const name of ['20260527000001_whatsapp_inbox.sql', '20261203101600_whatsapp_inbox_activity.sql', '20261203101800_whatsapp_inbound_opt_out.sql']) {
    await db.exec(readFileSync(`supabase/migrations/${name}`, 'utf8'))
  }
  await db.query('INSERT INTO public.companies(id) VALUES ($1)', [company])
  await db.query('INSERT INTO public.whatsapp_conversations(id, company_id, contact_phone) VALUES ($1, $2, $3)',
    [conversation, company, phone])
})

afterAll(async () => db.close())

it('keeps the newest signed inbound time and preview when old callbacks arrive late', async () => {
  const insert = `INSERT INTO public.whatsapp_messages(conversation_id, company_id, direction, body, provider_sent_at, wa_message_id)
    VALUES ($1, $2, 'inbound', $3, $4, $5) ON CONFLICT DO NOTHING`
  await db.query(insert, [conversation, company, 'Most recent', '2026-12-03T16:00:00Z', 'wamid.new'])
  await db.query(insert, [conversation, company, 'Older', '2026-12-01T16:00:00Z', 'wamid.old'])
  await db.query(insert, [conversation, company, 'Older duplicate', '2026-12-01T16:00:00Z', 'wamid.old'])
  expect((await db.query(`SELECT last_inbound_at, last_message_preview, unread_count FROM public.whatsapp_conversations`)).rows)
    .toEqual([{ last_inbound_at: new Date('2026-12-03T16:00:00Z'), last_message_preview: 'Most recent', unread_count: 2 }])
})

it('revokes the three WhatsApp flags and preserves newer explicit consent on old STOP replay', async () => {
  await db.query(`INSERT INTO public.notification_preferences(user_id, whatsapp_opt_in_at, categories)
    VALUES ($1, '2026-12-03T14:00:00Z', '{"estimate":{"whatsapp":true,"sms":true}}')`, [user])
  const stop = 'SELECT public.apply_whatsapp_owner_opt_out($1, $2, $3, $4)'
  await db.query(stop, [company, user, phone, '2026-12-03T15:00:00Z'])
  expect((await db.query('SELECT whatsapp_opt_in_at, categories FROM public.notification_preferences')).rows)
    .toEqual([{ whatsapp_opt_in_at: null, categories: { estimate: { whatsapp: false, sms: true }, billing: { whatsapp: false }, system: { whatsapp: false } } }])
  await db.query(`UPDATE public.notification_preferences SET whatsapp_opt_in_at = '2026-12-03T16:00:00Z' WHERE user_id=$1`, [user])
  await db.query(stop, [company, user, phone, '2026-12-03T15:00:00Z'])
  expect((await db.query('SELECT whatsapp_opt_in_at FROM public.notification_preferences')).rows)
    .toEqual([{ whatsapp_opt_in_at: new Date('2026-12-03T16:00:00Z') }])
})
