begin;
create table public.learning_survey_responses (
  id uuid primary key default gen_random_uuid(),
  activity_id uuid not null references public.activities(id) on delete cascade,
  student_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  phase text not null check (phase in ('before','after')),
  survey_version integer not null default 1 check (survey_version = 1),
  explain smallint not null check (explain between 1 and 4),
  connect smallint not null check (connect between 1 and 4),
  apply smallint not null check (apply between 1 and 4),
  reflection text not null default '' check (char_length(reflection) <= 240),
  submitted_at timestamptz not null default now(),
  unique (activity_id,student_id,phase),
  check (phase = 'after' or reflection = '')
);
create index on public.learning_survey_responses(student_id);
alter table public.learning_survey_responses enable row level security;
-- Read access follows current class membership. No client INSERT/UPDATE grants:
-- the RPC assigns identity, validates membership and stamps server time.
revoke all on public.learning_survey_responses from anon,authenticated;
grant select,delete on public.learning_survey_responses to authenticated;
create policy "students read own learning surveys" on public.learning_survey_responses
  for select to authenticated using (student_id=auth.uid());
create policy "students delete own learning surveys" on public.learning_survey_responses
  for delete to authenticated using (student_id=auth.uid());
create policy "teachers read their activity learning surveys" on public.learning_survey_responses
  for select to authenticated using (exists (
    select 1 from public.activities a join public.class_members cm
      on cm.class_id=a.class_id and cm.student_id=learning_survey_responses.student_id
    where a.id=learning_survey_responses.activity_id and public.is_class_teacher(a.class_id)
  ));

create function public.submit_learning_survey(
  p_activity uuid,p_phase text,p_explain integer,p_connect integer,p_apply integer,p_reflection text default ''
) returns public.learning_survey_responses
language plpgsql security definer set search_path=public,pg_temp as $$
declare result public.learning_survey_responses;
begin
  if auth.uid() is null or coalesce(auth.jwt()->'app_metadata'->>'role','student') <> 'student' then
    raise exception 'Sign in with a student account to answer.';
  end if;
  if not exists(select 1 from public.activities a join public.class_members cm on cm.class_id=a.class_id
    where a.id=p_activity and cm.student_id=auth.uid()) then
    raise exception 'Join this activity''s class before answering.';
  end if;
  -- Serialize submissions from two tabs so a baseline cannot arrive after an endpoint.
  perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text||p_activity::text,0));
  -- A repeated request is safe after a lost network response.
  select * into result from public.learning_survey_responses
    where activity_id=p_activity and student_id=auth.uid() and phase=p_phase;
  if found then return result; end if;
  if p_phase='before' and exists(select 1 from public.learning_survey_responses
    where activity_id=p_activity and student_id=auth.uid() and phase='after') then
    raise exception 'The after check-in is already saved. A before rating cannot be added afterward.';
  end if;
  insert into public.learning_survey_responses(activity_id,student_id,phase,explain,connect,apply,reflection)
    values(p_activity,auth.uid(),p_phase,p_explain,p_connect,p_apply,btrim(coalesce(p_reflection,'')))
    returning * into result;
  return result;
end;
$$;
revoke all on function public.submit_learning_survey(uuid,text,integer,integer,integer,text) from public;
grant execute on function public.submit_learning_survey(uuid,text,integer,integer,integer,text) to authenticated;

-- Extend the existing daily retention job without requiring a second scheduler.
create or replace function public.expire_span_maps()
returns integer language plpgsql security definer set search_path=public,pg_temp as $$
declare removed integer;
begin
  delete from public.maps where updated_at < now()-interval '12 months';
  get diagnostics removed = row_count;
  delete from public.map_timelines t where t.created_at < now()-interval '12 months'
    and not exists(select 1 from public.maps m where m.timeline_id=t.id);
  delete from public.student_account_attempts where window_start < now()-interval '1 day';
  delete from public.learning_survey_responses where submitted_at < now()-interval '12 months';
  return removed;
end;
$$;
revoke all on function public.expire_span_maps() from public,anon,authenticated;
grant execute on function public.expire_span_maps() to service_role;
notify pgrst,'reload schema';
commit;
