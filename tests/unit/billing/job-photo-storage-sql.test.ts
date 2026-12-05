import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const company = '00000000-0000-4000-8000-000000000001'
const project = '00000000-0000-4000-8000-000000000002'
const otherProject = '00000000-0000-4000-8000-000000000005'
const photo = '00000000-0000-4000-8000-000000000003'
const otherPhoto = '00000000-0000-4000-8000-000000000004'
let db: PGlite

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA storage;
    CREATE TABLE storage.objects (name text);
    ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
    GRANT USAGE ON SCHEMA storage TO authenticated;
    GRANT INSERT ON storage.objects TO authenticated;
    CREATE POLICY company_photos_insert ON storage.objects FOR INSERT TO authenticated WITH CHECK (true);
    CREATE TABLE companies (
      id uuid PRIMARY KEY, tier text DEFAULT 'free', stripe_subscription_id text,
      stripe_subscription_status text, credit_debt integer NOT NULL DEFAULT 0
    );
    CREATE TABLE projects (
      id uuid PRIMARY KEY, company_id uuid, deleted_at timestamptz, archived_at timestamptz,
      cover_photo_id uuid, status text DEFAULT 'draft', created_at timestamptz DEFAULT now()
    );
    CREATE TABLE photos (id uuid PRIMARY KEY, company_id uuid, project_id uuid, storage_path text, created_at timestamptz DEFAULT now());
    CREATE TABLE estimates (project_id uuid, company_id uuid, is_current boolean);
    CREATE TABLE recordings (project_id uuid);
    CREATE TABLE estimate_photos (photo_id uuid);
    CREATE TABLE credit_lots (company_id uuid, source text, remaining integer, expires_at timestamptz);
  `)
  await db.exec(await readFile(resolve('supabase/migrations/20261204220000_job_photo_storage_allowance.sql'), 'utf8'))
  await db.exec(await readFile(resolve('supabase/migrations/20261204224000_require_server_photo_storage_uploads.sql'), 'utf8'))
}, 20000)

afterAll(async () => { await db?.close() })

beforeEach(async () => {
  await db.exec('TRUNCATE companies, projects, photos, estimates, estimate_photos, recordings, credit_lots CASCADE;')
  await db.query('INSERT INTO companies(id) VALUES ($1)', [company])
  await db.query('INSERT INTO projects(id, company_id) VALUES ($1, $2), ($3, $2)', [project, company, otherProject])
})

async function reserve(id: string, projectId: string, bytes = 400000, trial = true) {
  const { rows } = await db.query<{ result: string }>(
    'SELECT reserve_job_photo_upload($1,$2,$3,$4,$5,$6,$7,$8) AS result',
    [id, company, projectId, id + '.webp', bytes, 600000, 5, trial]
  )
  return rows[0].result
}

async function persistPhoto(id: string, projectId: string) {
  await db.query(
    'INSERT INTO photos(id, company_id, project_id, storage_path, storage_bytes, trial_capture) VALUES ($1,$2,$3,$4,400000,true)',
    [id, company, projectId, id + '.webp']
  )
}

describe('job photo storage migration', () => {
  it('reserves actual encoded bytes and treats an identical retry as one upload', async () => {
    expect(await reserve(photo, project)).toBe('reserved')
    expect(await reserve(photo, project)).toBe('existing')
    expect(await reserve(photo, project, 300000)).toBe('conflict')
    expect(await reserve(otherPhoto, otherProject)).toBe('storage_limit')
    await persistPhoto(photo, project)
    expect(await reserve(otherPhoto, otherProject, 200000)).toBe('reserved')
  })

  it('rejects trial uploads to finished estimates and direct edits to accounting', async () => {
    await db.query('INSERT INTO estimates VALUES ($1,$2,true)', [project, company])
    expect(await reserve(photo, project)).toBe('project_unavailable')
    await expect(persistPhoto(photo, project)).rejects.toThrow(/reservation/)
    expect(await reserve(otherPhoto, otherProject)).toBe('reserved')
    await persistPhoto(otherPhoto, otherProject)
    await expect(db.query('UPDATE photos SET storage_bytes = NULL WHERE id = $1', [otherPhoto])).rejects.toThrow(/cannot be changed/)
  })

  it('requires an authorized server upload for storage writes', async () => {
    await db.exec('SET ROLE authenticated')
    try {
      await expect(db.query("INSERT INTO storage.objects VALUES ('photo.webp')")).rejects.toThrow(/row-level security/)
    } finally {
      await db.exec('RESET ROLE')
    }
  })

  it('finishes an admitted trial attempt after its signup credits are exhausted', async () => {
    await db.query("INSERT INTO credit_lots VALUES ($1, 'signup', 100, NULL)", [company])
    await reserve(photo, project)
    await persistPhoto(photo, project)
    await reserve(otherPhoto, otherProject, 200000)
    // A second project has trial photos from a smaller stored upload.
    await db.query('INSERT INTO photos(id,company_id,project_id,storage_path,storage_bytes,trial_capture) VALUES ($1,$2,$3,$4,200000,true)',
      [otherPhoto, company, otherProject, otherPhoto + '.webp'])
    async function claim(projectId: string, attempt: string) {
      return (await db.query<{ result: string }>(
        'SELECT claim_trial_photo_estimate($1,$2,$3,100) AS result', [company, projectId, attempt],
      )).rows[0].result
    }
    expect(await claim(project, 'original')).toBe('trial')
    expect(await claim(otherProject, 'second')).toBe('busy')
    await db.query('UPDATE credit_lots SET remaining = 0 WHERE company_id = $1', [company])
    await db.query('DELETE FROM photos WHERE id = $1', [photo])
    expect(await claim(project, 'original')).toBe('trial')
    await db.query('DELETE FROM trial_photo_estimate_runs WHERE company_id = $1', [company])
    expect(await claim(otherProject, 'second')).toBe('credits')
  })

  it('preserves attached trial photos when reclaiming old drafts', async () => {
    await reserve(photo, project)
    await persistPhoto(photo, project)
    await reserve(otherPhoto, otherProject, 200000)
    await db.query('INSERT INTO photos(id,company_id,project_id,storage_path,storage_bytes,trial_capture) VALUES ($1,$2,$3,$4,200000,true)',
      [otherPhoto, company, otherProject, otherPhoto + '.webp'])
    await db.query("UPDATE photos SET created_at = now() - interval '8 days'")
    await db.query('INSERT INTO estimate_photos VALUES ($1)', [photo])
    await db.query('SELECT * FROM cleanup_orphan_draft_projects()')
    expect((await db.query('SELECT id FROM photos')).rows).toEqual([{ id: photo }])
  })

  it('keeps existing photo-stage projects while deleting abandoned drafts', async () => {
    await db.query("UPDATE projects SET created_at = now() - interval '8 days'")
    await db.query("UPDATE projects SET status = 'photos_added' WHERE id = $1", [otherProject])

    expect((await db.query('SELECT * FROM cleanup_orphan_draft_projects()')).rows).toEqual([{ deleted_count: 1 }])
    expect((await db.query('SELECT id FROM projects')).rows).toEqual([{ id: otherProject }])
  })
})
