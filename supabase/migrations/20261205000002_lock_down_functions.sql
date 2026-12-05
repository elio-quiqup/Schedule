revoke execute on function public.me(), public.my_org(), public.can(text), public.ws_org(uuid), public.team_org(uuid),
  public.publish_week(uuid, date), public.check_signup_domain(), public.touch_week() from public, anon;
revoke execute on function public.check_signup_domain(), public.touch_week() from authenticated;
grant execute on function public.me(), public.my_org(), public.can(text), public.ws_org(uuid), public.team_org(uuid),
  public.publish_week(uuid, date) to authenticated;
