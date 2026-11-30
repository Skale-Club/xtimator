// @vitest-environment node
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'

const company = '00000000-0000-4000-8000-000000000001'
const otherCompany = '00000000-0000-4000-8000-000000000002'
const project = '00000000-0000-4000-8000-000000000003'
const otherProject = '00000000-0000-4000-8000-000000000004'
const owner = '00000000-0000-4000-8000-000000000005'
const otherOwner = '00000000-0000-4000-8000-000000000006'
const photo = '00000000-0000-5000-8000-000000000007'
let db: PGlite

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role;
    CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE
      AS $$ SELECT nullif(current_setting('test.user_id', true), '')::uuid $$;
    GRANT USAGE ON SCHEMA auth TO authenticated;
    CREATE TABLE public.companies (id uuid PRIMARY KEY);
    CREATE TABLE public.projects (id uuid PRIMARY KEY, company_id uuid REFERENCES public.companies(id));
    CREATE TABLE public.company_members (company_id uuid, user_id uuid);
    GRANT SELECT ON public.company_members TO authenticated;
    CREATE TABLE public.photos (
      id uuid PRIMARY KEY, company_id uuid NOT NULL, project_id uuid NOT NULL
    );
    CREATE FUNCTION public.is_demo_user() RETURNS boolean LANGUAGE sql STABLE
      AS $$ SELECT coalesce(current_setting('test.demo_user', true), '') = 'true' $$;
    CREATE FUNCTION public.is_demo_company(candidate uuid) RETURNS boolean LANGUAGE sql STABLE
      AS $$ SELECT candidate::text = coalesce(current_setting('test.demo_company', true), '') $$;
    INSERT INTO public.companies VALUES ('${company}'), ('${otherCompany}');
    INSERT INTO public.company_members VALUES ('${company}', '${owner}'), ('${otherCompany}', '${otherOwner}');
  `)
  await db.exec(readFileSync('supabase/migrations/20261130110000_capture_photo_cancellations.sql', 'utf8'))
})

afterAll(async () => db?.close())

beforeEach(async () => {
  await db.exec(`
    RESET ROLE;
    SELECT set_config('test.demo_user', 'false', false), set_config('test.demo_company', '', false);
    TRUNCATE public.projects CASCADE;
    TRUNCATE public.photos;
    INSERT INTO public.projects VALUES ('${project}', '${company}'), ('${otherProject}', '${otherCompany}');
  `)
})

async function asUser(user = owner) {
  await db.query("SELECT set_config('test.user_id', $1, false)", [user])
  await db.exec('SET ROLE authenticated')
}

const cancel = (companyId = company, projectId = project) =>
  db.query(`
    INSERT INTO public.capture_photo_cancellations (company_id, project_id, photo_id)
    VALUES ($1, $2, $3) ON CONFLICT DO NOTHING
  `, [companyId, projectId, photo])

const insertPhoto = () =>
  db.query('INSERT INTO public.photos VALUES ($1, $2, $3)', [photo, company, project])

it('cancels before a delayed upload has inserted a photo row', async () => {
  await asUser()
  await cancel()
  await cancel()
  await db.exec('RESET ROLE')

  await expect(insertPhoto()).rejects.toThrow('Capture photo upload was canceled')
  expect((await db.query('SELECT id FROM public.photos')).rows).toEqual([])
  expect((await db.query('SELECT photo_id FROM public.capture_photo_cancellations')).rows).toEqual([{ photo_id: photo }])
})

it('fences a replay after an already inserted photo is deleted', async () => {
  await insertPhoto()
  await asUser()
  await cancel()
  await db.exec('RESET ROLE')

  expect((await db.query('SELECT id FROM public.photos')).rows).toEqual([{ id: photo }])
  await db.query('DELETE FROM public.photos WHERE id = $1', [photo])
  await expect(insertPhoto()).rejects.toThrow('Capture photo upload was canceled')
})

it('requires membership and a matching company and project', async () => {
  await asUser()
  await expect(cancel(company, otherProject)).rejects.toThrow('outside the writable project')
  await expect(cancel(otherCompany, otherProject)).rejects.toThrow('outside the writable project')
  await cancel()

  await db.exec('RESET ROLE')
  await asUser(otherOwner)
  expect((await db.query('SELECT photo_id FROM public.capture_photo_cancellations')).rows).toEqual([])
  await expect(cancel()).rejects.toThrow('outside the writable project')
})

it('blocks demo users and demo tenant cancellations', async () => {
  await asUser()
  await db.exec("SET test.demo_user = 'true'")
  await expect(cancel()).rejects.toThrow('outside the writable project')
  await db.exec(`RESET test.demo_user; SET test.demo_company = '${company}'`)
  await expect(cancel()).rejects.toThrow('outside the writable project')
})

it('revokes direct trigger execution and cascades fences on project deletion', async () => {
  await asUser()
  await cancel()
  await db.exec('RESET ROLE')
  const acl = await db.query(`SELECT
    has_function_privilege('authenticated', 'public.lock_capture_photo_cancellation()', 'EXECUTE') AS trigger_access,
    has_table_privilege('service_role', 'public.capture_photo_cancellations', 'INSERT') AS service_write,
    has_table_privilege('anon', 'public.capture_photo_cancellations', 'SELECT') AS anonymous_read
  `)
  expect(acl.rows).toEqual([{ trigger_access: false, service_write: false, anonymous_read: false }])
  await db.query('DELETE FROM public.projects WHERE id = $1', [project])
  expect((await db.query('SELECT photo_id FROM public.capture_photo_cancellations')).rows).toEqual([])
})
