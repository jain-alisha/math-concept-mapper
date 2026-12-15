import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {PGlite} from '@electric-sql/pglite';
const alice='00000000-0000-0000-0000-000000000001',teacher='00000000-0000-0000-0000-000000000002',other='00000000-0000-0000-0000-000000000003';
const db=new PGlite();
await db.exec(`create role anon; create role authenticated; create role service_role bypassrls; create schema auth;
create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb default '{}',raw_app_meta_data jsonb default '{}');
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
create function auth.jwt() returns jsonb language sql stable as $$ select jsonb_build_object('app_metadata',jsonb_build_object('role',current_setting('request.jwt.claim.role',true))) $$;
grant usage on schema public,auth to anon,authenticated,service_role;
grant select on auth.users to authenticated;
alter default privileges in schema public grant select,insert,update,delete on tables to authenticated,service_role;
`);
await db.exec(fs.readFileSync('supabase-schema.sql','utf8'));
await db.exec(fs.readFileSync('migrations/20261113_independent_student_accounts.sql','utf8'));
// Embedded Postgres cannot load the external scheduler. Test its cleanup SQL
// separately; production migration requires pg_cron instead of hiding failure.
const checkpoints=fs.readFileSync('migrations/20261113_checkpoints_and_retention.sql','utf8').replace(/create extension if not exists pg_cron;\nselect cron.schedule\([^\n]+\);/,'');
await db.exec(checkpoints);
await db.exec(fs.readFileSync('migrations/20261113_simplify_student_accounts.sql','utf8'));
await db.exec(`insert into auth.users(id,email,raw_user_meta_data,raw_app_meta_data) values
('${alice}','fox@students.span.invalid','{"display_name":"map_fox"}','{"account_kind":"username"}'),
('${teacher}','teacher@example.com','{}','{"role":"teacher"}'),('${other}','other@example.com','{}','{"role":"teacher"}');`);
const rows=async(sql,params=[]) => (await db.query(sql,params)).rows;
async function asUser(id,fn){await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub','${id}',false);`);try{return await fn();}finally{await db.exec('reset role');}}

await db.exec(fs.readFileSync('migrations/20261215_learning_surveys.sql','utf8'));
const cls=(await rows('insert into classes(teacher_id,name) values ($1,$2) returning *',[teacher,'Survey class']))[0];
const activity=(await rows('insert into activities(class_id,name) values ($1,$2) returning *',[cls.id,'Fractions']))[0];
const second='00000000-0000-0000-0000-000000000004';
await rows('insert into auth.users(id,email) values ($1,$2)',[second,'second@example.com']);
await asUser(alice,()=>rows('select * from join_class_by_code($1)',[cls.invite_code]));
const submit=(phase='before',score=2,text='')=>rows('select * from submit_learning_survey($1,$2,$3,$3,$3,$4)',[activity.id,phase,score,text]);
test('survey submission requires a student membership and denies direct writes or anonymous RPC access',async()=>{
  await asUser(other,async()=>{await assert.rejects(()=>submit(),/Join this activity/);assert.equal((await rows('select * from learning_survey_responses')).length,0);});
  await db.exec('set role anon');
  try{await assert.rejects(()=>submit(),/permission denied/);}finally{await db.exec('reset role');}
  await asUser(alice,async()=>{
    await assert.rejects(()=>rows('insert into learning_survey_responses(activity_id,student_id,phase,explain,connect,apply) values ($1,$2,$3,2,2,2)',[activity.id,alice,'before']),/permission denied/);
    await assert.rejects(()=>submit('before',0),/check constraint/);
    await assert.rejects(()=>submit('after',5),/check constraint/);
    await assert.rejects(()=>submit('after',2,'x'.repeat(241)),/check constraint/);
    await assert.rejects(()=>submit('other',2),/check constraint/);
    await assert.rejects(()=>submit('before',2,'baseline writing'),/check constraint/);
  });
});
test('survey RPC stamps caller identity, preserves a saved phase on retry and pairs at most one endpoint',async()=>{
  await asUser(alice,async()=>{
    const before=(await submit())[0];assert.equal(before.student_id,alice);assert.ok(before.submitted_at);
    const retry=(await submit('before',4))[0];assert.equal(before.id,retry.id);assert.equal(retry.explain,2);
    await submit('after',3,'I can explain equivalent fractions.');
    assert.equal((await rows('select * from learning_survey_responses')).length,2);
    await assert.rejects(()=>rows('update learning_survey_responses set explain=4'),/permission denied/);
  });
});
test('survey visibility is limited to the owning student and the class teacher, with no teacher edits',async()=>{
  await asUser(second,async()=>{assert.equal((await rows('select * from learning_survey_responses')).length,0);});
  await asUser(teacher,async()=>{
    assert.equal((await rows('select * from learning_survey_responses')).length,2);
    assert.equal((await rows('delete from learning_survey_responses returning id')).length,0);
    await assert.rejects(()=>rows('update learning_survey_responses set reflection=$1',['changed']),/permission denied/);
  });
  await asUser(other,async()=>assert.equal((await rows('select * from learning_survey_responses')).length,0));
});
test('an after-only response is allowed but adding its baseline later is rejected',async()=>{
  await asUser(second,async()=>{
    await rows('select * from join_class_by_code($1)',[cls.invite_code]);
    await submit('after',2);
    await assert.rejects(()=>submit('before',3),/cannot be added afterward/);
  });
});
test('students can delete their responses, leaving removes teacher visibility and account removal cascades',async()=>{
  await asUser(alice,async()=>{
    await rows("delete from learning_survey_responses where phase='before'");
    assert.equal((await rows('select * from learning_survey_responses')).length,1);
    await rows('delete from class_members where class_id=$1',[cls.id]);
    await assert.rejects(()=>submit('before'),/Join this activity/);
  });
  await asUser(teacher,async()=>assert.equal((await rows('select * from learning_survey_responses')).length,1));
  await rows('delete from auth.users where id=$1',[alice]);
  assert.equal((await rows('select * from learning_survey_responses where student_id=$1',[alice])).length,0);
});
test('the existing daily cleanup expires responses, and deleting an activity cascades the rest',async()=>{
  await rows("update learning_survey_responses set submitted_at=now()-interval '13 months'");
  await rows('select expire_span_maps()');assert.equal((await rows('select * from learning_survey_responses')).length,0);
  await asUser(second,()=>submit('before',2));
  await rows('delete from activities where id=$1',[activity.id]);
  assert.equal((await rows('select * from learning_survey_responses')).length,0);
  await db.close();
});
