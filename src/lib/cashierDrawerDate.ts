const drawerDateFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Colombo', year: 'numeric', month: '2-digit', day: '2-digit',
});

export function drawerDate(date = new Date()) {
  const parts = Object.fromEntries(drawerDateFormat.formatToParts(date).map(({ type, value }) => [type, value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function drawerBusinessDate(session: {
  daily_drawer_date?: string | null;
  business_date?: string | null;
  opened_at: string;
  closed_at?: string | null;
}) {
  return session.daily_drawer_date ?? session.business_date ?? drawerDate(new Date(session.closed_at ?? session.opened_at));
}
