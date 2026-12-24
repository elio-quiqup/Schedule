-- TEST org seeded with the CS Beirut team. The real org is created separately later.
do $$
declare
  org uuid; ws uuid; t_cs uuid; t_em uuid; t_ff uuid; t_cb uuid;
  r_owner uuid; r_admin uuid; r_mgr uuid; r_tl uuid; r_agent uuid;
  p_tl uuid; p_sr uuid; p_ag uuid;
  c_std uuid; c_cb uuid;
  s6 uuid; s7 uuid; s8 uuid; s9 uuid; s10 uuid; cb1 uuid; cb2 uuid;
  k_main uuid; k_back uuid;
  lt_annual uuid; lt_sick uuid;
  pid uuid; i int; d int; code text;
  names text[] := array['Ahmad Maaz','Alaa El Halabi','Ali Hachem','Charbel Ghanimeh','Farah Nader','Hani Kreidieh',
    'Hussein Masri','Jamila Salman','Kareen Al Taki','Maroun Lattouf','Mohammad Ghzayel','Nazareth','Zahraa Nasreddine'];
  displays text[] := array['Ahmad','Alaa','Ali','Charbel','Farah','Hani','Hussein','Jamila','Kareen','Maroun','Mohammad','Nazareth','Zahraa N.'];
  colors text[] := array['#e0a458','#7fb685','#d1786b','#6f9fd8','#c58fd1','#d8b26f','#77c0b8','#e08aa6','#9aa6e0','#b5c46a','#e39b6b','#8cc0e6','#c9a0dc'];
  -- one week (Mon..Sun) per agent: shift code or off
  pat text[][] := array[
    array['7','off','off','7','7','7','8'],
    array['off','8','8','8','8','8','off'],
    array['8','8','8','off','8','8','off'],
    array['6','6','6','6','6','off','off'],
    array['10','10','off','off','10','10','10'],
    array['9','9','9','9','off','6','off'],
    array['8','7','7','8','off','off','6'],
    array['6','6','off','6','6','6','6'],
    array['9','off','9','9','9','9','9'],
    array['10','10','10','10','off','off','10'],
    array['6','6','6','off','6','6','8'],
    array['off','9','10','10','10','10','off'],
    array['8','8','8','8','9','off','off']];
  wk date := date '2026-12-07';
  tpl uuid;
begin
  insert into organizations(name, slug, is_test) values ('Quiqup (Test)', 'quiqup-test', true) returning id into org;
  insert into workspaces(org_id, name, timezone) values (org, 'Beirut', 'Asia/Beirut') returning id into ws;
  insert into teams(workspace_id, name, color, sort) values (ws, 'CS', '#e0a458', 0) returning id into t_cs;
  insert into teams(workspace_id, name, color, sort) values (ws, 'Emails', '#6f9fd8', 1) returning id into t_em;
  insert into teams(workspace_id, name, color, sort) values (ws, 'FF', '#7fb685', 2) returning id into t_ff;
  insert into teams(workspace_id, name, color, sort) values (ws, 'CB', '#c58fd1', 3) returning id into t_cb;

  insert into roles(org_id, name, level, permissions, is_system) values (org, 'Owner', 100, '{*}', true) returning id into r_owner;
  insert into roles(org_id, name, level, permissions) values (org, 'Admin', 90,
    '{org.manage,settings.manage,people.manage,schedule.edit,schedule.publish,schedule.counts,announcements.send,swaps.approve,notes.private,keys.manage,leave.approve,attendance.manage,tasks.manage}') returning id into r_admin;
  insert into roles(org_id, name, level, permissions) values (org, 'Manager', 70,
    '{settings.manage,people.manage,schedule.edit,schedule.publish,schedule.counts,announcements.send,swaps.approve,notes.private,keys.manage,leave.approve,attendance.manage,tasks.manage}') returning id into r_mgr;
  insert into roles(org_id, name, level, permissions) values (org, 'Team lead', 50,
    '{schedule.edit,schedule.publish,schedule.counts,announcements.send,swaps.approve,notes.private,keys.manage,leave.approve,attendance.manage,tasks.manage}') returning id into r_tl;
  insert into roles(org_id, name, level, permissions) values (org, 'Agent', 10, '{}') returning id into r_agent;

  insert into positions(org_id, name, sort) values (org, 'Team lead', 0) returning id into p_tl;
  insert into positions(org_id, name, sort) values (org, 'Senior agent', 1) returning id into p_sr;
  insert into positions(org_id, name, sort) values (org, 'Support agent', 2) returning id into p_ag;

  insert into shift_categories(workspace_id, name, color, sort) values (ws, 'Standard', '#8a8a8a', 0) returning id into c_std;
  insert into shift_categories(workspace_id, name, color, sort) values (ws, 'CB', '#c58fd1', 1) returning id into c_cb;

  insert into office_keys(workspace_id, name, description, color, sort) values
    (ws, 'Main door', 'Opens the office in the morning', '#e0a458', 0) returning id into k_main;
  insert into office_keys(workspace_id, name, description, color, sort) values
    (ws, 'Back office', 'Closes the office at night', '#6f9fd8', 1) returning id into k_back;

  insert into shift_templates(workspace_id, category_id, name, segments, break_minutes, color, requires_key, required_key_ids, sort)
    values (ws, c_std, '6:00 AM–3:00 PM', '[{"start":"06:00","end":"15:00"}]', 30, '#b8863b', true, array[k_main], 0) returning id into s6;
  insert into shift_templates(workspace_id, category_id, name, segments, break_minutes, color, sort)
    values (ws, c_std, '7:00 AM–4:00 PM', '[{"start":"07:00","end":"16:00"}]', 30, '#5f9a62', 1) returning id into s7;
  insert into shift_templates(workspace_id, category_id, name, segments, break_minutes, color, sort)
    values (ws, c_std, '8:00 AM–5:00 PM', '[{"start":"08:00","end":"17:00"}]', 30, '#b35e52', 2) returning id into s8;
  insert into shift_templates(workspace_id, category_id, name, segments, break_minutes, color, sort)
    values (ws, c_std, '9:00 AM–6:00 PM', '[{"start":"09:00","end":"18:00"}]', 30, '#4f7cb3', 3) returning id into s9;
  insert into shift_templates(workspace_id, category_id, name, segments, break_minutes, color, requires_key, required_key_ids, sort)
    values (ws, c_std, '10:00 AM–7:00 PM', '[{"start":"10:00","end":"19:00"}]', 60, '#a7853f', true, array[k_back], 4) returning id into s10;
  insert into shift_templates(workspace_id, category_id, name, code, segments, break_minutes, color, sort)
    values (ws, c_cb, 'CB Early', 'CB1', '[{"start":"07:00","end":"15:00"}]', 30, '#8f5fb0', 5) returning id into cb1;
  insert into shift_templates(workspace_id, category_id, name, code, segments, break_minutes, color, sort)
    values (ws, c_cb, 'CB Late', 'CB2', '[{"start":"14:00","end":"22:00"}]', 30, '#4f6fb0', 6) returning id into cb2;

  insert into tags(workspace_id, name, description, color, sort) values
    (ws, 'CB', null, '#c58fd1', 0), (ws, 'FF', null, '#7fb685', 1), (ws, 'KSA', null, '#6f9fd8', 2),
    (ws, 'RS', null, '#d1786b', 3), (ws, 'Training', 'In training this shift', '#77c0b8', 4);

  insert into team_shifts(team_id, shift_template_id)
    select t_cs, unnest(array[s6,s7,s8,s9,s10]) union all
    select t_em, unnest(array[s6,s7,s8]) union all
    select t_ff, unnest(array[s6,s7,s8]) union all
    select t_cb, unnest(array[s6,s7,s8,s9,s10,cb1,cb2]);

  -- staffing minimums for CS (weekday: 0=Sun..6=Sat), from the current sheet
  insert into staffing_rules(team_id, shift_template_id, weekday, min_people) values
    (t_cs, s6, 1, 3),(t_cs, s6, 2, 3),(t_cs, s6, 3, 3),(t_cs, s6, 4, 3),(t_cs, s6, 5, 3),(t_cs, s6, 6, 2),(t_cs, s6, 0, 2),
    (t_cs, s7, 1, 1),(t_cs, s7, 2, 1),(t_cs, s7, 3, 1),(t_cs, s7, 4, 1),(t_cs, s7, 5, 1),(t_cs, s7, 6, 1),
    (t_cs, s8, null, 2),
    (t_cs, s9, 1, 1),(t_cs, s9, 2, 2),(t_cs, s9, 3, 2),(t_cs, s9, 4, 2),(t_cs, s9, 5, 2),(t_cs, s9, 6, 1),(t_cs, s9, 0, 1),
    (t_cs, s10, 2, 1),(t_cs, s10, 3, 2),(t_cs, s10, 4, 1),(t_cs, s10, 5, 2),(t_cs, s10, 6, 2),(t_cs, s10, 0, 1);
  insert into coverage_rules(team_id, weekday, max_off)
    select t_cs, g, 8 from generate_series(0,6) g union all
    select t_em, g, 2 from generate_series(0,6) g union all
    select t_ff, g, 2 from generate_series(0,6) g union all
    select t_cb, g, case when g = 0 then 1 else 0 end from generate_series(0,6) g;

  insert into leave_types(org_id, name, code, kind, color, paid, yearly_allowance, sort) values
    (org, 'Annual leave', 'AL', 'leave', '#6b8afd', true, 21, 0) returning id into lt_annual;
  insert into leave_types(org_id, name, code, kind, color, paid, requires_approval, sort) values
    (org, 'Sick leave', 'SL', 'sick', '#e5735f', true, false, 1) returning id into lt_sick;
  insert into leave_types(org_id, name, code, kind, color, paid, sort) values
    (org, 'Unpaid leave', 'UL', 'leave', '#9a9a9a', false, 2),
    (org, 'Compensation day', 'CD', 'other', '#77c0b8', true, 3);

  insert into preference_settings(workspace_id) values (ws);

  -- Team lead (test persona owner)
  insert into people(org_id, workspace_id, team_id, position_id, role_id, full_name, display_name, color, sort)
    values (org, ws, t_cs, p_tl, r_owner, 'Elio Nohra', 'Elio', '#e9e9e9', 0);

  for i in 1..array_length(names, 1) loop
    insert into people(org_id, workspace_id, team_id, position_id, role_id, full_name, display_name, color, sort)
      values (org, ws, t_cs, case when names[i] in ('Ali Hachem','Nazareth') then p_sr else p_ag end, r_agent,
              names[i], displays[i], colors[i], i) returning id into pid;
    for d in 0..6 loop
      code := pat[i][d+1];
      if code = 'off' then
        insert into assignments(workspace_id, person_id, date, kind) values (ws, pid, wk + d, 'off');
      else
        tpl := case code when '6' then s6 when '7' then s7 when '8' then s8 when '9' then s9 else s10 end;
        insert into assignments(workspace_id, person_id, date, kind, shift_template_id, location)
          values (ws, pid, wk + d, 'shift', tpl, case when d = 5 and i % 4 = 0 then 'remote' else 'onsite' end);
      end if;
    end loop;
  end loop;
end $$;
